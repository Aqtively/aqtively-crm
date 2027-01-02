import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import { parseKbFile } from './kbParsers.js';

/**
 * Knowledge base: uploaded life insurance documents, split into short chunks.
 * Search is keyword based (term matches, title bonus) over the tenant's chunks.
 * No embedding service is needed, and nothing leaves the CRM except the
 * selected chunks sent to the AI model when a question is asked.
 */

const MAX_CHUNKS_PER_DOC = 400;
const MAX_CHUNK_CHARS = 900;

export interface KbChunkHit {
  document_id: string;
  title: string;
  content: string;
  score: number;
  chunk_index: number;
  page: number | null;
  category: string | null;
}

export interface KbSourceInput {
  title: string;
  source: string | null;
  category: string | null;
  expiry_date: string | null;
  text: string;
  pages?: string[];
  source_type: 'text' | 'file' | 'url' | 'crm';
  file_name?: string | null;
  url?: string | null;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'what', 'when', 'how', 'why', 'who', 'are', 'was', 'were',
  'will', 'would', 'could', 'should', 'have', 'has', 'had', 'not', 'you', 'your', 'about', 'from', 'they',
  'them', 'their', 'can', 'does', 'did', 'yes', 'but', 'all', 'any', 'our', 'out', 'its', 'into', 'than',
  'then', 'there', 'here', 'just', 'like', 'more', 'most', 'some', 'such', 'only', 'also', 'very', 'much',
  'many', 'need', 'want', 'know', 'tell', 'please', 'give', 'explain', 'means', 'mean', 'one', 'two',
]);

/** Split a long document into short chunks on paragraph and sentence boundaries. */
export function chunkText(raw: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const text = raw.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
  if (!text) return [];
  const paras = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const blocks = paras.length > 1 ? paras : text.split(/\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let cur = '';
  const push = () => {
    if (cur.trim()) chunks.push(cur.trim());
    cur = '';
  };
  for (const block of blocks) {
    if (block.length > maxChars) {
      push();
      let rest = block;
      while (rest.length > maxChars) {
        let cut = rest.lastIndexOf('. ', maxChars);
        if (cut < maxChars * 0.4) cut = rest.lastIndexOf(' ', maxChars);
        if (cut < 0) cut = maxChars;
        else cut += 1;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trim();
      }
      if (rest) chunks.push(rest);
      continue;
    }
    if (cur && `${cur}\n\n${block}`.length > maxChars) {
      push();
      cur = block;
    } else {
      cur = cur ? `${cur}\n\n${block}` : block;
    }
  }
  push();
  return chunks.slice(0, MAX_CHUNKS_PER_DOC);
}

/** Chunks with a page number when the source has pages (PDF). */
export function chunkPages(text: string, pages?: string[]): { content: string; page: number | null }[] {
  if (!pages || pages.length === 0) return chunkText(text).map((content) => ({ content, page: null }));
  const out: { content: string; page: number | null }[] = [];
  for (let i = 0; i < pages.length && out.length < MAX_CHUNKS_PER_DOC; i += 1) {
    for (const content of chunkText(pages[i], MAX_CHUNK_CHARS)) {
      out.push({ content, page: i + 1 });
      if (out.length >= MAX_CHUNKS_PER_DOC) break;
    }
  }
  if (out.length === 0) return chunkText(text).map((content) => ({ content, page: null }));
  return out;
}

function tokenize(input: string): string[] {
  const words = input.toLowerCase().match(/[a-z0-9áéíóúñü]+/g) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const w of words) {
    if (w.length < 3 || STOPWORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = haystack.indexOf(needle);
  while (pos >= 0 && count < 6) {
    count += 1;
    pos = haystack.indexOf(needle, pos + needle.length);
  }
  return count;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function isExpired(doc: { expiry_date?: string | null }): boolean {
  return Boolean(doc.expiry_date && String(doc.expiry_date).slice(0, 10) < todayIso());
}

/**
 * Top matching chunks for a query, limited to 2 chunks per document.
 * Expired documents are skipped so the coach never answers from old material.
 */
export async function searchKnowledge(client: Db, tenantId: string, query: string, limit = 5, category?: string | null): Promise<KbChunkHit[]> {
  const terms = tokenize(query).slice(0, 12);
  if (terms.length === 0) return [];
  const res = await client.query(
    `select c.id, c.document_id, c.content, c.chunk_index, c.page, d.title, d.category, d.expiry_date
       from kb_chunks c join kb_documents d on d.id = c.document_id
      where c.tenant_id = $1 and d.tenant_id = $1
      order by c.created_at asc limit 5000`,
    [tenantId],
  );
  const scored: KbChunkHit[] = [];
  for (const row of res.rows) {
    const doc = row as { expiry_date?: string | null; category?: string | null };
    if (isExpired(doc)) continue;
    if (category && doc.category !== category) continue;
    const content = String(row.content ?? '');
    const title = String(row.title ?? '');
    const hay = content.toLowerCase();
    const titleHay = title.toLowerCase();
    let score = 0;
    for (const term of terms) {
      const matches = countOccurrences(hay, term);
      if (matches > 0) score += matches * (term.length >= 6 ? 2 : 1);
      if (titleHay.includes(term)) score += 3;
    }
    if (score > 0) {
      scored.push({
        document_id: String(row.document_id),
        title,
        content,
        score,
        chunk_index: Number(row.chunk_index ?? 0),
        page: row.page === null || row.page === undefined ? null : Number(row.page),
        category: doc.category ? String(doc.category) : null,
      });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const out: KbChunkHit[] = [];
  const perDoc = new Map<string, number>();
  for (const hit of scored) {
    const n = perDoc.get(hit.document_id) ?? 0;
    if (n >= 2) continue;
    perDoc.set(hit.document_id, n + 1);
    out.push(hit);
    if (out.length >= limit) break;
  }
  return out;
}

/** Human-friendly citation label for a chunk, e.g. "Guide (page 3)" or "Guide (section 4)". */
export function citeLabel(hit: { title: string; page?: number | null; chunk_index?: number }): string {
  if (hit.page != null) return `${hit.title} (page ${hit.page})`;
  return hit.title;
}

/** Unique source list for an answer, keeping the page when the document has pages. */
export function formatSources(hits: { document_id: string; title: string; page?: number | null }[]): { document_id: string; title: string; page?: number | null }[] {
  const seen = new Set<string>();
  const out: { document_id: string; title: string; page?: number | null }[] = [];
  for (const h of hits) {
    const key = `${h.document_id}:${h.page ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const src: { document_id: string; title: string; page?: number | null } = { document_id: h.document_id, title: h.title };
    if (h.page != null) src.page = h.page;
    out.push(src);
  }
  return out;
}

export interface KbDocumentPublic {
  id: string;
  title: string;
  source: string | null;
  category: string | null;
  expiry_date: string | null;
  outdated: boolean;
  version: number;
  source_type: string;
  file_name: string | null;
  url: string | null;
  index_status: string;
  index_error: string | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}

function publicDoc(row: Record<string, any>): KbDocumentPublic {
  return {
    id: row.id,
    title: row.title,
    source: row.source ?? null,
    category: row.category ?? null,
    expiry_date: row.expiry_date ?? null,
    outdated: isExpired({ expiry_date: row.expiry_date ?? null }),
    version: Number(row.version ?? 1),
    source_type: row.source_type ?? 'text',
    file_name: row.file_name ?? null,
    url: row.url ?? null,
    index_status: row.index_status ?? 'indexed',
    index_error: row.index_error ?? null,
    chunk_count: Number(row.chunk_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

const DOC_COLS =
  'id, title, source, category, expiry_date, version, source_type, file_name, url, index_status, index_error, chunk_count, created_at, updated_at';

/** Documents in the same category with very similar titles are possible duplicates or conflicts. */
function findConflicts(docs: KbDocumentPublic[]): { category: string; documents: { id: string; title: string; version: number }[] }[] {
  const out: { category: string; documents: { id: string; title: string; version: number }[] }[] = [];
  const active = docs.filter((d) => !d.outdated && d.category);
  const tokens = new Map<string, Set<string>>();
  for (const d of active) tokens.set(d.id, new Set(tokenize(d.title)));
  const used = new Set<string>();
  for (let i = 0; i < active.length; i += 1) {
    const a = active[i];
    if (used.has(a.id)) continue;
    const group = [a];
    const ta = tokens.get(a.id)!;
    for (let j = i + 1; j < active.length; j += 1) {
      const b = active[j];
      if (b.category !== a.category) continue;
      const tb = tokens.get(b.id)!;
      if (ta.size === 0 || tb.size === 0) continue;
      let shared = 0;
      for (const t of ta) if (tb.has(t)) shared += 1;
      const union = ta.size + tb.size - shared;
      if (shared > 0 && shared / union >= 0.5) {
        group.push(b);
        used.add(b.id);
      }
    }
    if (group.length > 1) {
      out.push({ category: a.category as string, documents: group.map((d) => ({ id: d.id, title: d.title, version: d.version })) });
    }
  }
  return out;
}

export async function listDocuments(client: Db, tenantId: string) {
  const docs = await client.query(
    `select ${DOC_COLS} from kb_documents where tenant_id = $1 order by created_at desc limit 200`,
    [tenantId],
  );
  const documents = docs.rows.map(publicDoc);
  const count = await client.query('select count(*) as n from kb_chunks where tenant_id = $1', [tenantId]);
  return { documents, chunks: Number(count.rows[0]?.n ?? 0), conflicts: findConflicts(documents) };
}

/** Turn an uploaded file (base64) into text using the built-in parsers. */
export function parseUploadedBase64(fileName: string, fileBase64: string): { text: string; pages?: string[]; kind: string } {
  const clean = fileBase64.replace(/^data:[^,]*,/, '');
  let buf: Buffer;
  try {
    buf = Buffer.from(clean, 'base64');
  } catch {
    throw new DomainError('validation_error', 422, 'The file could not be read.');
  }
  if (buf.length === 0) throw new DomainError('validation_error', 422, 'The file is empty.');
  if (buf.length > 6_000_000) throw new DomainError('validation_error', 422, 'The file is too large. Use 6 MB or less.');
  try {
    const parsed = parseKbFile(fileName, buf);
    return { text: parsed.text, pages: parsed.pages, kind: parsed.kind };
  } catch (e) {
    throw new DomainError('validation_error', 422, e instanceof Error ? e.message : 'The file could not be read.');
  }
}

function checkText(text: string): string {
  const t = text.trim();
  if (t.length < 20) throw new DomainError('validation_error', 422, 'Add at least a few lines of text.');
  if (t.length > 200000) throw new DomainError('validation_error', 422, 'The document text is too long (200,000 characters max).');
  return t;
}

function normDate(v: string | null | undefined): string | null {
  return v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null;
}

function normCategory(v: string | null | undefined): string | null {
  const c = (v ?? '').trim().toLowerCase().slice(0, 60);
  return c || null;
}

async function insertChunks(client: Db, tenantId: string, docId: string, chunks: { content: string; page: number | null }[], now: string): Promise<void> {
  for (let i = 0; i < chunks.length; i += 1) {
    await client.query(
      `insert into kb_chunks (id, tenant_id, document_id, chunk_index, content, page, created_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [crypto.randomUUID(), tenantId, docId, i, chunks[i].content, chunks[i].page, now],
    );
  }
}

export async function addDocument(
  client: Db,
  tenantId: string,
  input: KbSourceInput,
  userId: string | null,
  ip?: string | null,
) {
  const text = checkText(input.text);
  const chunks = chunkPages(text, input.pages);
  if (chunks.length === 0) throw new DomainError('validation_error', 422, 'The document has no usable text.');
  const now = new Date().toISOString();
  const docId = crypto.randomUUID();
  await client.query(
    `insert into kb_documents
       (id, tenant_id, title, source, category, expiry_date, version, source_type, file_name, url, index_status, chunk_count, created_by, updated_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, 'indexed', $10, $11, $11, $12, $12)`,
    [
      docId, tenantId, input.title.trim().slice(0, 160), input.source?.trim() || null, normCategory(input.category), normDate(input.expiry_date),
      input.source_type, input.file_name ?? null, input.url ?? null, chunks.length, userId, now,
    ],
  );
  await insertChunks(client, tenantId, docId, chunks, now);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'kb.document_added', 'kb_document', $3, $4, $5)`,
    [tenantId, userId, docId, JSON.stringify({ title: input.title, chunks: chunks.length, category: normCategory(input.category), source_type: input.source_type }), ip ?? null],
  );
  const res = await client.query(`select ${DOC_COLS} from kb_documents where id = $1 and tenant_id = $2 limit 1`, [docId, tenantId]);
  return publicDoc(res.rows[0]);
}

/** Replace or edit a document. New text re-chunks the document and bumps its version. */
export async function updateDocument(
  client: Db,
  tenantId: string,
  id: string,
  input: {
    title?: string | null;
    source?: string | null;
    category?: string | null;
    expiry_date?: string | null;
    text?: string | null;
    pages?: string[];
    source_type?: 'text' | 'file' | 'crm' | null;
    file_name?: string | null;
  },
  userId: string | null,
  ip?: string | null,
) {
  const cur = await client.query(
    `select ${DOC_COLS} from kb_documents where id = $1 and tenant_id = $2 limit 1`,
    [id, tenantId],
  );
  const row = cur.rows[0] as Record<string, any> | undefined;
  if (!row) throw new DomainError('not_found', 404, 'Document not found.');
  const now = new Date().toISOString();
  const title = (input.title?.trim() || row.title).slice(0, 160);
  const source = input.source !== undefined ? (input.source?.trim() || null) : (row.source ?? null);
  const category = input.category !== undefined ? normCategory(input.category) : (row.category ?? null);
  const expiry = input.expiry_date !== undefined ? normDate(input.expiry_date) : (row.expiry_date ?? null);
  const replacing = input.text !== undefined && input.text !== null && input.text.trim().length > 0;
  let version = Number(row.version ?? 1);
  let chunkCount = Number(row.chunk_count ?? 0);
  if (replacing) {
    const text = checkText(input.text ?? '');
    const chunks = chunkPages(text, input.pages);
    if (chunks.length === 0) throw new DomainError('validation_error', 422, 'The document has no usable text.');
    await client.query('delete from kb_chunks where document_id = $1 and tenant_id = $2', [id, tenantId]);
    await insertChunks(client, tenantId, id, chunks, now);
    version += 1;
    chunkCount = chunks.length;
  }
  const sourceType = input.source_type ?? (replacing && row.source_type === 'text' ? 'text' : row.source_type);
  const fileName = input.file_name !== undefined ? input.file_name : (row.file_name ?? null);
  await client.query(
    `update kb_documents
        set title = $1, source = $2, category = $3, expiry_date = $4, version = $5, source_type = $6,
            file_name = $7, chunk_count = $8, index_status = 'indexed', index_error = null,
            updated_by = $9, updated_at = $10
      where id = $11 and tenant_id = $12`,
    [title, source, category, expiry, version, sourceType, fileName, chunkCount, userId, now, id, tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'kb.document_updated', 'kb_document', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ title, version, replaced: replacing, chunks: chunkCount }), ip ?? null],
  );
  const res = await client.query(`select ${DOC_COLS} from kb_documents where id = $1 and tenant_id = $2 limit 1`, [id, tenantId]);
  return publicDoc(res.rows[0]);
}

export async function deleteDocument(client: Db, tenantId: string, id: string, userId: string | null, ip?: string | null) {
  const doc = await client.query('select id, title from kb_documents where id = $1 and tenant_id = $2 limit 1', [id, tenantId]);
  if (!doc.rows[0]) throw new DomainError('not_found', 404, 'Document not found.');
  await client.query('delete from kb_chunks where document_id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query('delete from kb_documents where id = $1 and tenant_id = $2', [id, tenantId]);
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'kb.document_deleted', 'kb_document', $3, $4, $5)`,
    [tenantId, userId, id, JSON.stringify({ title: doc.rows[0].title }), ip ?? null],
  );
  return { ok: true };
}
