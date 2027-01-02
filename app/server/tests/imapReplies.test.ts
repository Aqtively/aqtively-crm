import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface ImapModule {
  parseImapAccounts: (raw: string | Record<string, any>) => Record<string, any>[];
  parseHeaderBlock: (text: string) => Record<string, string>;
  extractEmail: (value: string) => string | null;
  replyTargetFromHeaders: (headers: string, ownEmail: string) => { email: string; subject: string } | null;
  parseUidSearch: (raw: string) => number[];
  extractFetchHeaders: (raw: string) => { uid: number; headers: string }[];
  pollImapAccount: (
    account: Record<string, any>,
    options: { crmUrl: string; token: string; fetchImpl: typeof fetch; log?: any; maxMessages?: number },
  ) => Promise<{ checked: number; replies: number }>;
}

let imap: ImapModule;
let server: net.Server | null = null;

async function loadImap(): Promise<ImapModule> {
  imap = (await import(new URL('../../worker/imapReplies.mjs', import.meta.url).href)) as ImapModule;
  return imap;
}

async function startMockImapServer(): Promise<{ port: number; seen: Set<number> }> {
  const seen = new Set<number>();
  server = net.createServer((socket) => {
    socket.write('* OK mock IMAP ready\r\n');
    let buffer = '';
    const send = (text: string) => socket.write(text);
    const headersFor = (uid: number) => uid === 42
      ? 'From: Buyer Name <buyer@example.com>\r\nSubject: Re: Quick question about your business\r\nIn-Reply-To: <abc123@agency.test>\r\nMessage-ID: <reply42@example.com>\r\n\r\n'
      : 'From: News Desk <news@example.com>\r\nSubject: Weekly newsletter\r\nMessage-ID: <news43@example.com>\r\n\r\n';
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const idx = buffer.indexOf('\r\n');
        if (idx < 0) break;
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (!line.trim()) continue;
        const [tag, ...rest] = line.split(' ');
        const command = rest.join(' ').toUpperCase();
        if (command.startsWith('LOGIN')) {
          send(`${tag} OK LOGIN completed\r\n`);
        } else if (command.startsWith('SELECT')) {
          send(`* 2 EXISTS\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (command.startsWith('UID SEARCH UNSEEN')) {
          send(`* SEARCH 42 43\r\n${tag} OK SEARCH completed\r\n`);
        } else if (command.startsWith('UID FETCH')) {
          const uid = Number((command.match(/UID FETCH (\d+)/) ?? [])[1]);
          const headers = headersFor(uid);
          const len = Buffer.byteLength(headers, 'utf8');
          send(`* 1 FETCH (UID ${uid} BODY[HEADER.FIELDS (FROM SUBJECT IN-REPLY-TO REFERENCES)] {${len}}\r\n${headers})\r\n${tag} OK FETCH completed\r\n`);
        } else if (command.startsWith('UID STORE')) {
          const uid = Number((command.match(/UID STORE (\d+)/) ?? [])[1]);
          if (/\+FLAGS.*\\SEEN/i.test(command)) seen.add(uid);
          send(`* 1 FETCH (UID ${uid} FLAGS (\\Seen))\r\n${tag} OK STORE completed\r\n`);
        } else if (command.startsWith('LOGOUT')) {
          send(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          send(`${tag} OK completed\r\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as net.AddressInfo;
  return { port: address.port, seen };
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = null;
  }
});

describe('IMAP reply detection helpers', () => {
  it('parses IMAP account settings and skips incomplete entries', async () => {
    await loadImap();
    const accounts = imap.parseImapAccounts({
      'Sender@Agency.test': { imap_host: 'imap.example.com', imap_user: 'sender@agency.test', imap_pass: 'secret' },
      'bad@agency.test': { imap_host: 'imap.example.com', imap_user: 'bad@agency.test' },
    });
    expect(accounts).toHaveLength(1);
    expect(accounts[0]).toMatchObject({
      email: 'sender@agency.test',
      host: 'imap.example.com',
      port: 993,
      secure: true,
      user: 'sender@agency.test',
    });
  });

  it('parses folded headers, email addresses and unread UIDs', async () => {
    await loadImap();
    const headers = imap.parseHeaderBlock('From: "Buyer"\r\n <buyer@example.com>\r\nSubject: Re: Hello\r\n there\r\nIn-Reply-To: <x@y>\r\n\r\n');
    expect(headers.from).toBe('"Buyer" <buyer@example.com>');
    expect(headers.subject).toBe('Re: Hello there');
    expect(imap.extractEmail('Buyer <Buyer@Example.com>')).toBe('buyer@example.com');
    expect(imap.extractEmail('not-an-email')).toBeNull();
    expect(imap.parseUidSearch('* SEARCH 42 43 44\r\n')).toEqual([42, 43, 44]);
  });

  it('accepts real replies and skips auto-replies, own mail and newsletters', async () => {
    await loadImap();
    const reply = 'From: Buyer <buyer@example.com>\r\nSubject: Re: Hello\r\nIn-Reply-To: <abc@agency.test>\r\n\r\n';
    expect(imap.replyTargetFromHeaders(reply, 'sender@agency.test')).toEqual({
      email: 'buyer@example.com',
      subject: 'Re: Hello',
    });
    const auto = 'From: Buyer <buyer@example.com>\r\nSubject: Out of office\r\nIn-Reply-To: <abc@agency.test>\r\nAuto-Submitted: auto-replied\r\n\r\n';
    expect(imap.replyTargetFromHeaders(auto, 'sender@agency.test')).toBeNull();
    const autoReply = 'From: Buyer <buyer@example.com>\r\nSubject: Re: Hello\r\nReferences: <abc@agency.test>\r\nX-Autoreply: yes\r\n\r\n';
    expect(imap.replyTargetFromHeaders(autoReply, 'sender@agency.test')).toBeNull();
    const own = 'From: Sender <sender@agency.test>\r\nSubject: Re: Hello\r\nIn-Reply-To: <abc@agency.test>\r\n\r\n';
    expect(imap.replyTargetFromHeaders(own, 'sender@agency.test')).toBeNull();
    const newsletter = 'From: News <news@example.com>\r\nSubject: Weekly update\r\n\r\n';
    expect(imap.replyTargetFromHeaders(newsletter, 'sender@agency.test')).toBeNull();
    const subjectOnly = 'From: Buyer <buyer@example.com>\r\nSubject: RE: Following up\r\n\r\n';
    expect(imap.replyTargetFromHeaders(subjectOnly, 'sender@agency.test')?.email).toBe('buyer@example.com');
  });

  it('extracts headers from IMAP FETCH literals', async () => {
    await loadImap();
    const header = 'From: Buyer <buyer@example.com>\r\nSubject: Re: Hello\r\n\r\n';
    const raw = `* 1 FETCH (UID 42 BODY[HEADER.FIELDS (FROM SUBJECT)] {${Buffer.byteLength(header)}}\r\n${header})\r\na4 OK FETCH completed\r\n`;
    const entries = imap.extractFetchHeaders(raw);
    expect(entries).toHaveLength(1);
    expect(entries[0].uid).toBe(42);
    expect(entries[0].headers).toContain('From: Buyer <buyer@example.com>');
  });
});

describe('IMAP automatic reply polling', () => {
  it('polls unread mail, posts a reply event to the CRM, and marks the reply seen', async () => {
    await loadImap();
    const { port, seen } = await startMockImapServer();
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchMock = vi.fn(async (url: string | URL, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const result = await imap.pollImapAccount(
      {
        email: 'sender@agency.test',
        host: '127.0.0.1',
        port,
        secure: false,
        starttls: false,
        user: 'sender@agency.test',
        pass: 'secret',
        rejectUnauthorized: false,
      },
      {
        crmUrl: 'https://crm.test/',
        token: 'email-token',
        fetchImpl: fetchMock as unknown as typeof fetch,
        log: { error: vi.fn() },
      },
    );
    expect(result).toEqual({ checked: 2, replies: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://crm.test/api/email/events');
    expect((calls[0].init.headers as Record<string, string>)['x-email-token']).toBe('email-token');
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      email: 'buyer@example.com',
      type: 'reply',
      detail: 'Re: Quick question about your business',
    });
    expect(seen.has(42)).toBe(true);
    expect(seen.has(43)).toBe(false);
  });
});
