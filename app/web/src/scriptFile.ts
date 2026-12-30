// Read a call-script file in the browser. Text files load as they are.
// Word .docx files are unzipped here and the document text is taken from word/document.xml.
// PDF and other formats are not supported; the user can copy the text and paste it.

export const SCRIPT_ACCEPT = '.txt,.md,.markdown,.csv,.docx,text/plain,text/markdown,text/csv';
export const MAX_SCRIPT_FILE_BYTES = 300 * 1024;

const TEXT_EXT = /\.(txt|md|markdown|csv|text|log)$/i;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function readScriptFile(file: File): Promise<string> {
  if (/\.docx$/i.test(file.name) || file.type === DOCX_MIME) {
    return extractDocxText(await file.arrayBuffer());
  }
  if (TEXT_EXT.test(file.name) || file.type.startsWith('text/')) {
    return await file.text();
  }
  throw new Error('unsupported');
}

function u16(dv: DataView, off: number): number {
  return dv.getUint16(off, true);
}

function u32(dv: DataView, off: number): number {
  return dv.getUint32(off, true);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Pull the text out of a Word .docx file. Paragraphs become lines. */
export async function extractDocxText(buf: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buf);
  const dv = new DataView(buf);
  const decoder = new TextDecoder();

  // Find the end of the zip central directory (scan the last 64 KB).
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (u32(dv, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('bad_file');
  const count = u16(dv, eocd + 10);
  let p = u32(dv, eocd + 16);
  let target: { method: number; compSize: number; offset: number } | null = null;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > bytes.length || u32(dv, p) !== 0x02014b50) break;
    const method = u16(dv, p + 10);
    const compSize = u32(dv, p + 20);
    const nameLen = u16(dv, p + 28);
    const extraLen = u16(dv, p + 30);
    const commentLen = u16(dv, p + 32);
    const offset = u32(dv, p + 42);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    if (name === 'word/document.xml') {
      target = { method, compSize, offset };
      break;
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (!target) throw new Error('bad_file');

  const lhNameLen = u16(dv, target.offset + 26);
  const lhExtraLen = u16(dv, target.offset + 28);
  const start = target.offset + 30 + lhNameLen + lhExtraLen;
  const raw = bytes.subarray(start, start + target.compSize);
  let xmlBytes: Uint8Array;
  if (target.method === 0) xmlBytes = raw;
  else if (target.method === 8) xmlBytes = await inflateRaw(raw);
  else throw new Error('bad_file');

  const xml = decoder.decode(xmlBytes);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const paras: string[] = [];
  for (const pEl of Array.from(doc.getElementsByTagName('w:p'))) {
    let line = '';
    const walk = (node: Node) => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        if (el.tagName === 'w:t') line += el.textContent ?? '';
        else if (el.tagName === 'w:tab') line += '\t';
        else if (el.tagName === 'w:br' || el.tagName === 'w:cr') line += '\n';
        else walk(el);
      }
    };
    walk(pEl);
    paras.push(line);
  }
  return paras.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
