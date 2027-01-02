import zlib from 'node:zlib';

/**
 * Text extraction for knowledge base sources. Uses only Node built-ins:
 * HTML/text/CSV directly, DOCX and XLSX through a small ZIP reader, and a
 * best-effort text reader for PDF content streams. No external service is used.
 */

export type KbFileKind = 'pdf' | 'docx' | 'xlsx' | 'csv' | 'txt' | 'md' | 'html';

export interface ParsedKbFile {
  text: string;
  /** Text per page (PDF) so answers can cite a page. */
  pages?: string[];
  kind: KbFileKind;
}

const MAX_CHARS = 200_000;

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

function tidy(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function stripHtml(html: string): string {
  return tidy(
    decodeEntities(
      html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|table|ul|ol)>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(td|th)>/gi, ' | ')
        .replace(/<[^>]+>/g, ' '),
    ),
  );
}

export function htmlTitle(html: string): string {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? tidy(decodeEntities(m[1].replace(/<[^>]+>/g, ''))).slice(0, 160) : '';
}

// ---------- ZIP (stored + deflate) ----------

export function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 66000); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP file.');
  const count = buf.readUInt16LE(eocd + 10);
  let ptr = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n += 1) {
    if (ptr + 46 > buf.length || buf.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buf.readUInt16LE(ptr + 10);
    const compSize = buf.readUInt32LE(ptr + 20);
    const nameLen = buf.readUInt16LE(ptr + 28);
    const extraLen = buf.readUInt16LE(ptr + 30);
    const commentLen = buf.readUInt16LE(ptr + 32);
    const localOffset = buf.readUInt32LE(ptr + 42);
    const name = buf.subarray(ptr + 46, ptr + 46 + nameLen).toString('utf8');
    ptr += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const raw = buf.subarray(start, start + compSize);
    try {
      files.set(name, method === 0 ? Buffer.from(raw) : zlib.inflateRawSync(raw));
    } catch {
      // Skip a damaged entry; the caller reports if no usable text is left.
    }
  }
  return files;
}

export function docxToText(buf: Buffer): string {
  const files = unzip(buf);
  const doc = files.get('word/document.xml');
  if (!doc) return '';
  const xml = doc.toString('utf8');
  const text = xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return tidy(decodeEntities(text));
}

export function xlsxToText(buf: Buffer): string {
  const files = unzip(buf);
  const shared: string[] = [];
  const ss = files.get('xl/sharedStrings.xml');
  if (ss) {
    for (const si of ss.toString('utf8').match(/<si>[\s\S]*?<\/si>/g) ?? []) {
      const parts = [...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeEntities(m[1]));
      shared.push(parts.join(''));
    }
  }
  const sheets = [...files.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/(\d+)\.xml$/)![1]) - Number(b.match(/(\d+)\.xml$/)![1]));
  const lines: string[] = [];
  for (const sheet of sheets) {
    const xml = files.get(sheet)!.toString('utf8');
    for (const row of xml.match(/<row[\s\S]*?<\/row>/g) ?? []) {
      const cells: string[] = [];
      for (const c of row.match(/<c[\s\S]*?(?:\/>|<\/c>)/g) ?? []) {
        const type = c.match(/\st="([^"]+)"/)?.[1];
        let value = '';
        if (type === 'inlineStr') {
          value = [...c.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decodeEntities(m[1])).join('');
        } else {
          const v = c.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? '';
          if (type === 's') value = shared[Number(v)] ?? '';
          else value = decodeEntities(v);
        }
        cells.push(value.replace(/\s*\n\s*/g, ' ').trim());
      }
      const line = cells.join(' | ').replace(/(\s*\|\s*)+$/, '').trim();
      if (line) lines.push(line);
    }
  }
  return tidy(lines.join('\n'));
}

// ---------- PDF (best effort) ----------

function pdfStringToText(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '';
    else if (next === 't') out += ' ';
    else if (next === 'b' || next === 'f') out += '';
    else if (next === '(' || next === ')' || next === '\\') out += next;
    else if (/[0-7]/.test(next)) {
      let oct = next;
      while (oct.length < 3 && /[0-7]/.test(raw[i + 1 + oct.length] ?? '')) oct += raw[i + 1 + oct.length];
      out += String.fromCharCode(parseInt(oct, 8));
      i += oct.length - 1;
    } else if (next === '\n') out += '';
    else out += next;
    i += 1;
  }
  return out;
}

function pdfStreamText(stream: string): string {
  const parts: string[] = [];
  // Literal strings inside Tj / TJ operators.
  const re = /\((?:\\.|[^\\()])*\)\s*Tj|\[(?:[^\][]|\\.)*\]\s*TJ/g;
  for (const m of stream.match(re) ?? []) {
    const literals = m.match(/\((?:\\.|[^\\()])*\)/g) ?? [];
    const line = literals.map((lit) => pdfStringToText(lit.slice(1, -1))).join('');
    if (line.trim()) parts.push(line);
  }
  return tidy(parts.join('\n'));
}

export function pdfToText(buf: Buffer): { text: string; pages: string[] } {
  const latin = buf.toString('latin1');
  const pages: string[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(latin))) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    const header = latin.slice(Math.max(0, m.index - 400), m.index);
    let raw = buf.subarray(start, end);
    let content: string;
    if (/\/FlateDecode/.test(header)) {
      try {
        content = zlib.inflateSync(raw).toString('latin1');
      } catch {
        try {
          content = zlib.inflateRawSync(raw).toString('latin1');
        } catch {
          re.lastIndex = end;
          continue;
        }
      }
    } else if (/\/DCTDecode|\/JPXDecode|\/CCITTFaxDecode/.test(header)) {
      re.lastIndex = end;
      continue;
    } else {
      content = raw.toString('latin1');
    }
    const text = pdfStreamText(content);
    if (text) pages.push(text);
    re.lastIndex = end;
  }
  return { text: tidy(pages.join('\n\n')), pages };
}

export function fileKind(name: string): KbFileKind | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (['pdf', 'docx', 'xlsx', 'csv', 'txt', 'md', 'html', 'htm'].includes(ext)) {
    return ext === 'htm' ? 'html' : (ext as KbFileKind);
  }
  return null;
}

/** Parse an uploaded file buffer into plain text. */
export function parseKbFile(name: string, buf: Buffer): ParsedKbFile {
  const kind = fileKind(name);
  if (!kind) throw new Error('Unsupported file type. Use PDF, DOCX, XLSX, CSV, TXT, MD or HTML.');
  let text = '';
  let pages: string[] | undefined;
  if (kind === 'pdf') {
    const res = pdfToText(buf);
    text = res.text;
    pages = res.pages;
  } else if (kind === 'docx') {
    text = docxToText(buf);
  } else if (kind === 'xlsx') {
    text = xlsxToText(buf);
  } else if (kind === 'html') {
    text = stripHtml(buf.toString('utf8'));
  } else {
    text = tidy(buf.toString('utf8'));
  }
  if (!text) throw new Error('No readable text was found in this file. Scanned or image-only files are not supported.');
  return { text: text.slice(0, MAX_CHARS), pages: pages?.map((p) => p.slice(0, MAX_CHARS)), kind };
}

// ---------- Web URL fetch ----------

export function isPublicHttpUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return false;
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224) {
      return false;
    }
  }
  if (host.includes(':')) {
    if (host === '::1' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80') || host === '::') return false;
  }
  return true;
}

/** Fetch a public web page and return its readable text. */
export async function fetchUrlText(raw: string): Promise<{ text: string; title: string; finalUrl: string }> {
  if (!isPublicHttpUrl(raw)) throw new Error('Enter a public http or https web address.');
  let current = raw;
  for (let hop = 0; hop < 3; hop += 1) {
    const res = await fetch(current, {
      redirect: 'manual',
      signal: AbortSignal.timeout(9000),
      headers: { 'User-Agent': 'AqtivelyCRM-Knowledge/1.0', Accept: 'text/html,text/plain,application/xhtml+xml' },
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('The web page redirected without a target.');
      const next = new URL(loc, current).href;
      if (!isPublicHttpUrl(next)) throw new Error('The web page redirected to a private address.');
      current = next;
      continue;
    }
    if (!res.ok) throw new Error(`The web page answered with status ${res.status}.`);
    const type = (res.headers.get('content-type') ?? '').toLowerCase();
    if (!/text\/html|application\/xhtml|text\/plain/.test(type) && type !== '') {
      throw new Error('Only web pages (HTML) and plain text pages can be fetched.');
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 1_500_000) throw new Error('The web page is too large (1.5 MB max).');
    const body = buf.toString('utf8');
    const text = /html/.test(type) || /<html|<body/i.test(body) ? stripHtml(body) : tidy(body);
    if (!text) throw new Error('No readable text was found on that page.');
    return { text: text.slice(0, MAX_CHARS), title: htmlTitle(body), finalUrl: current };
  }
  throw new Error('Too many redirects.');
}
