import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { client, db, closeDb } from '../src/db.js';
import { dropAll, runMigrations } from '../src/migrate.js';
import { hashPassword } from '../src/auth.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OWNER_EMAIL = 'owner@test.local';
const AGENT_EMAIL = 'agent@test.local';
const PASSWORD = 'TestPass!123';

let app: FastifyInstance;
let cookie = '';
let agentCookie = '';

const uuid = () => crypto.randomUUID();

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function resetDb() {
  await dropAll(client);
  await runMigrations(client);
  await db.query(`INSERT INTO tenants (id, name) VALUES ($1, 'Test Agency A')`, [TENANT_A]);
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Owner', 'owner')`,
    [uuid(), TENANT_A, OWNER_EMAIL, await hashPassword(PASSWORD)],
  );
  await db.query(
    `INSERT INTO users (id, tenant_id, email, email_normalized, password_hash, full_name, role)
     VALUES ($1, $2, $3, $3, $4, 'Test Agent', 'agent')`,
    [uuid(), TENANT_A, AGENT_EMAIL, await hashPassword(PASSWORD)],
  );
}

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password: PASSWORD } });
  expect(res.statusCode).toBe(200);
  const setCookie = res.headers['set-cookie'];
  const raw = Array.isArray(setCookie) ? setCookie[0] : String(setCookie);
  return raw.split(';')[0];
}

function stubAi(content: string | ((body: any) => string)): any[] {
  const bodies: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: { body?: string }) => {
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const text = typeof content === 'function' ? content(body) : content;
      return jsonResponse({ choices: [{ message: { content: text } }] });
    }),
  );
  return bodies;
}

/** Minimal ZIP with stored (uncompressed) entries, enough for the DOCX/XLSX readers. */
function zipStore(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function upload(name: string, content: string | Buffer, extra: Record<string, unknown> = {}) {
  const base64 = Buffer.isBuffer(content) ? content.toString('base64') : Buffer.from(content, 'utf8').toString('base64');
  return app.inject({
    method: 'POST',
    url: '/api/kb/documents',
    headers: { cookie },
    payload: { file_name: name, file_base64: base64, ...extra },
  });
}

const DOC_TEXT =
  'Final expense coverage helps pay for funeral costs and final bills. The carrier reviews the health answers and makes the decision. ' +
  'Agents must never promise approval or guaranteed rates.';

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await closeDb();
});

beforeEach(async () => {
  process.env.AI_API_KEY = 'test-key';
  await resetDb();
  cookie = await login(OWNER_EMAIL);
  agentCookie = await login(AGENT_EMAIL);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.AI_API_KEY;
});

describe('knowledge base management', () => {
  it('adds a document with category and expiry, edits details, replaces content with a version bump, and limits edit to admins', async () => {
    const added = await app.inject({
      method: 'POST',
      url: '/api/kb/documents',
      headers: { cookie },
      payload: { title: 'Carrier X Final Expense Guide', source: 'Carrier PDF', text: DOC_TEXT, category: 'carrier', expiry_date: '2099-12-31' },
    });
    expect(added.statusCode).toBe(201);
    const doc = added.json().document;
    expect(doc.category).toBe('carrier');
    expect(doc.expiry_date).toBe('2099-12-31');
    expect(doc.version).toBe(1);
    expect(doc.outdated).toBe(false);
    expect(doc.source_type).toBe('text');
    expect(doc.index_status).toBe('indexed');

    // Agents cannot edit or delete.
    const denied = await app.inject({
      method: 'PUT',
      url: `/api/kb/documents/${doc.id}`,
      headers: { cookie: agentCookie },
      payload: { title: 'Hacked' },
    });
    expect(denied.statusCode).toBe(403);
    const deniedDel = await app.inject({ method: 'DELETE', url: `/api/kb/documents/${doc.id}`, headers: { cookie: agentCookie } });
    expect(deniedDel.statusCode).toBe(403);

    // Detail edit only: version stays.
    const edited = await app.inject({
      method: 'PUT',
      url: `/api/kb/documents/${doc.id}`,
      headers: { cookie },
      payload: { title: 'Carrier X Final Expense Guide 2026', category: 'product' },
    });
    expect(edited.statusCode).toBe(200);
    expect(edited.json().document.title).toBe('Carrier X Final Expense Guide 2026');
    expect(edited.json().document.category).toBe('product');
    expect(edited.json().document.version).toBe(1);

    // Content replacement: version goes up.
    const replaced = await app.inject({
      method: 'PUT',
      url: `/api/kb/documents/${doc.id}`,
      headers: { cookie },
      payload: { text: DOC_TEXT + ' Updated wording for the new year with extra detail.' },
    });
    expect(replaced.statusCode).toBe(200);
    expect(replaced.json().document.version).toBe(2);

    const audit = await db.query("select action from audit_events where action like 'kb.%' order by action");
    expect(audit.rows.map((r: any) => r.action)).toEqual(['kb.document_added', 'kb.document_updated', 'kb.document_updated']);
  });

  it('flags possible duplicate or conflicting sources in the same category', async () => {
    const a = await app.inject({
      method: 'POST',
      url: '/api/kb/documents',
      headers: { cookie },
      payload: { title: 'Carrier X Final Expense Guide', text: DOC_TEXT, category: 'carrier' },
    });
    const b = await app.inject({
      method: 'POST',
      url: '/api/kb/documents',
      headers: { cookie },
      payload: { title: 'Carrier Y Final Expense Guide', text: DOC_TEXT, category: 'carrier' },
    });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    const list = await app.inject({ method: 'GET', url: '/api/kb/documents', headers: { cookie: agentCookie } });
    expect(list.statusCode).toBe(200);
    const conflicts = list.json().conflicts as { category: string; documents: { title: string }[] }[];
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].category).toBe('carrier');
    expect(conflicts[0].documents).toHaveLength(2);
  });

  it('uploads DOCX, XLSX, HTML, CSV and PDF files and extracts their text', async () => {
    const docx = zipStore({
      'word/document.xml':
        '<w:document><w:body><w:p><w:r><w:t>Docx guide: final expense plans pay funeral costs for the family.</w:t></w:r></w:p></w:body></w:document>',
    });
    const docxRes = await upload('docx-guide.docx', docx, { category: 'product' });
    expect(docxRes.statusCode).toBe(201);
    expect(docxRes.json().document.source_type).toBe('file');
    expect(docxRes.json().document.file_name).toBe('docx-guide.docx');
    expect(docxRes.json().document.title).toBe('docx-guide');

    const xlsx = zipStore({
      'xl/sharedStrings.xml': '<sst><si><t>Term life pays a benefit for a set number of years</t></si></sst>',
      'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42</v></c></row></sheetData></worksheet>',
    });
    const xlsxRes = await upload('rates.xlsx', xlsx, { title: 'Term guide sheet' });
    expect(xlsxRes.statusCode).toBe(201);
    expect(xlsxRes.json().document.chunk_count).toBeGreaterThanOrEqual(1);

    const htmlRes = await upload(
      'page.html',
      '<html><head><title>Ignored</title><script>alert(1)</script></head><body><h1>Underwriting notes</h1><p>High blood pressure may still be insurable; the carrier decides approval.</p></body></html>',
    );
    expect(htmlRes.statusCode).toBe(201);

    const csvRes = await upload('leads.csv', 'name,product,note\nMaria,final_expense,Prefers a callback in the evening\n');
    expect(csvRes.statusCode).toBe(201);

    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n4 0 obj << /Length 80 >>\nstream\nBT /F1 12 Tf (Final expense coverage for seniors is described in this guide.) Tj ET\nendstream\nendobj\n%%EOF\n',
      'latin1',
    );
    const pdfRes = await upload('guide.pdf', pdf);
    expect(pdfRes.statusCode).toBe(201);
    expect(pdfRes.json().document.chunk_count).toBe(1);

    // Unsupported type and empty content are rejected with a clear 422.
    const badType = await upload('notes.exe', 'some content that is long enough to pass');
    expect(badType.statusCode).toBe(422);
    const badPdf = await upload('scan.pdf', Buffer.from('%PDF-1.4\nnot a readable text file at all\n', 'latin1'));
    expect(badPdf.statusCode).toBe(422);
  });

  it('fetches a public web page as admin and rejects private addresses and agents', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === 'https://example.com/guide') {
        return new Response(
          '<html><head><title>Carrier Guide</title></head><body><h1>Coverage</h1><p>Final expense policies cover funeral and burial costs.</p></body></html>',
          { status: 200, headers: { 'content-type': 'text/html' } },
        );
      }
      return new Response('blocked', { status: 500 });
    });
    vi.stubGlobal('fetch', fetchMock);

    const denied = await app.inject({
      method: 'POST',
      url: '/api/kb/fetch-url',
      headers: { cookie: agentCookie },
      payload: { url: 'https://example.com/guide' },
    });
    expect(denied.statusCode).toBe(403);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/kb/fetch-url',
      headers: { cookie },
      payload: { url: 'https://example.com/guide', category: 'carrier' },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().document.source_type).toBe('url');
    expect(ok.json().document.title).toBe('Carrier Guide');
    expect(ok.json().document.url).toBe('https://example.com/guide');
    expect(ok.json().document.category).toBe('carrier');

    const privateAddr = await app.inject({
      method: 'POST',
      url: '/api/kb/fetch-url',
      headers: { cookie },
      payload: { url: 'http://169.254.169.254/latest/meta-data' },
    });
    expect(privateAddr.statusCode).toBe(422);
  });
});

describe('knowledge search, citations and outdated documents', () => {
  it('skips expired documents and cites the page of a PDF in study answers', async () => {
    // Expired final expense document must not be used.
    const expired = await app.inject({
      method: 'POST',
      url: '/api/kb/documents',
      headers: { cookie },
      payload: { title: 'Old final expense guide', text: DOC_TEXT + ' obsoleteword', category: 'carrier', expiry_date: '2020-01-01' },
    });
    expect(expired.statusCode).toBe(201);
    expect(expired.json().document.outdated).toBe(true);
    const list = await app.inject({ method: 'GET', url: '/api/kb/documents', headers: { cookie } });
    expect((list.json().documents as any[]).find((d) => d.id === expired.json().document.id).outdated).toBe(true);

    const pdf = Buffer.from(
      '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n4 0 obj << /Length 80 >>\nstream\nBT /F1 12 Tf (Final expense plans pay a death benefit to named beneficiaries.) Tj ET\nendstream\nendobj\n%%EOF\n',
      'latin1',
    );
    const pdfRes = await upload('final-expense.pdf', pdf, { title: 'Final Expense Guide', category: 'carrier' });
    expect(pdfRes.statusCode).toBe(201);

    const bodies = stubAi('Final expense plans pay a death benefit to named beneficiaries [1].');
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/study',
      headers: { cookie: agentCookie },
      payload: { question: 'What does final expense pay and who gets the death benefit?' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.answer).toContain('[1]');
    expect(body.sources.some((s: any) => s.title === 'Final Expense Guide' && s.page === 1)).toBe(true);
    expect(body.sources.some((s: any) => s.title === 'Old final expense guide')).toBe(false);
    const system = bodies[0].messages[0].content as string;
    expect(system).toContain('Final Expense Guide (page 1)');
    expect(system).not.toContain('Old final expense guide');

    // A question that only the expired document answers must not be answered.
    const none = await app.inject({
      method: 'POST',
      url: '/api/ai/study',
      headers: { cookie: agentCookie },
      payload: { question: 'Tell me about obsoleteword coverage' },
    });
    expect(none.statusCode).toBe(200);
    expect(none.json().sources).toEqual([]);
  });
});

describe('compliance engine rules', () => {
  it('supports AI rules and human review flags in the control center and the scoring prompt', async () => {
    const aiRule = {
      title: 'No implied guarantee of approval',
      body: 'Flag any sentence that hints the client is sure to be approved.',
      meta: {
        rule_type: 'ai',
        issue: 'Implies the client is sure to be approved.',
        fix: 'Say the carrier decides after it reviews the application.',
        severity: 'high',
        source: 'Agency compliance manual 2026',
        human_review: true,
      },
    };
    const saved = await app.inject({
      method: 'PUT',
      url: '/api/coach/control/items/compliance_rule/implied_approval',
      headers: { cookie },
      payload: aiRule,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().draft.meta.rule_type).toBe('ai');
    expect(saved.json().draft.meta.human_review).toBe(true);
    const pub = await app.inject({
      method: 'POST',
      url: '/api/coach/control/items/compliance_rule/implied_approval/publish',
      headers: { cookie },
    });
    expect(pub.statusCode).toBe(200);

    // Mark an existing pattern rule for human review.
    const edited = await app.inject({
      method: 'PUT',
      url: '/api/coach/control/items/compliance_rule/guarantee_approval',
      headers: { cookie },
      payload: {
        title: 'Guaranteed approval or returns',
        body: '\\bguarantee[sd]?\\s+(approval|approve\\w*|acceptance|issue\\w*|coverage|returns?|income|payout)\\b',
        meta: {
          issue: 'Promises or guarantees approval or returns.',
          fix: 'Say the carrier makes the decision. Never promise approval or returns.',
          severity: 'high',
          rule_type: 'pattern',
          source: 'State DOI guidance',
          human_review: true,
        },
      },
    });
    expect(edited.statusCode).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/api/coach/control/items/compliance_rule/guarantee_approval/publish', headers: { cookie } })).statusCode,
    ).toBe(200);

    // A pattern rule still needs a valid regular expression.
    const badPattern = await app.inject({
      method: 'PUT',
      url: '/api/coach/control/items/compliance_rule/bad_one',
      headers: { cookie },
      payload: { title: 'Bad', body: '([', meta: { issue: 'Bad pattern', rule_type: 'pattern' } },
    });
    expect(badPattern.statusCode).toBe(422);

    const bodies = stubAi(
      JSON.stringify({
        score: 70,
        summary: 'Okay.',
        strengths: [],
        improvements: [],
        rubric: [],
        compliance_flags: [{ severity: 'high', issue: 'Implies the client is sure to be approved.', fix: 'Say the carrier decides.' }],
        missed_opportunities: [],
        better_response: '',
      }),
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/ai/score',
      headers: { cookie: agentCookie },
      payload: {
        source: 'transcript',
        transcript: 'Agent: You are guaranteed approval today, no doubt about it. Prospect: Great.',
      },
    });
    expect(res.statusCode).toBe(200);
    const system = bodies[0].messages[0].content as string;
    expect(system).toContain('Mandatory compliance rules');
    expect(system).toContain('No implied guarantee of approval');
    expect(system).toContain('[requires human review]');
    expect(system).toContain('Agency compliance manual 2026');
    expect(system).toContain('State DOI guidance');

    const flags = res.json().compliance_flags as any[];
    const guaranteed = flags.find((f) => f.rule_key === 'guarantee_approval');
    expect(guaranteed).toBeTruthy();
    expect(guaranteed.human_review).toBe(true);
    expect(guaranteed.source).toBe('State DOI guidance');
    expect(guaranteed.fix).toContain('carrier makes the decision');
  });
});
