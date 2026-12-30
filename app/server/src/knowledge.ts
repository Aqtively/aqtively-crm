import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { KbDocumentInput } from './schemas.js';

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

/** Top matching chunks for a query, limited to 2 chunks per document. */
export async function searchKnowledge(client: Db, tenantId: string, query: string, limit = 5): Promise<KbChunkHit[]> {
  const terms = tokenize(query).slice(0, 12);
  if (terms.length === 0) return [];
  const res = await client.query(
    `select c.id, c.document_id, c.content, d.title
       from kb_chunks c join kb_documents d on d.id = c.document_id
      where c.tenant_id = $1 and d.tenant_id = $1
      order by c.created_at asc limit 5000`,
    [tenantId],
  );
  const scored: KbChunkHit[] = [];
  for (const row of res.rows) {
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
    if (score > 0) scored.push({ document_id: String(row.document_id), title, content, score });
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

/** Unique source list for an answer. */
export function formatSources(hits: { document_id: string; title: string }[]): { document_id: string; title: string }[] {
  const seen = new Set<string>();
  const out: { document_id: string; title: string }[] = [];
  for (const h of hits) {
    if (seen.has(h.document_id)) continue;
    seen.add(h.document_id);
    out.push({ document_id: h.document_id, title: h.title });
  }
  return out;
}

function publicDoc(row: Record<string, any>) {
  return {
    id: row.id,
    title: row.title,
    source: row.source ?? null,
    chunk_count: Number(row.chunk_count ?? 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function listDocuments(client: Db, tenantId: string) {
  const docs = await client.query(
    'select id, title, source, chunk_count, created_at, updated_at from kb_documents where tenant_id = $1 order by created_at desc limit 200',
    [tenantId],
  );
  const count = await client.query('select count(*) as n from kb_chunks where tenant_id = $1', [tenantId]);
  return { documents: docs.rows.map(publicDoc), chunks: Number(count.rows[0]?.n ?? 0) };
}

export async function addDocument(
  client: Db,
  tenantId: string,
  input: KbDocumentInput,
  userId: string | null,
  ip?: string | null,
) {
  const chunks = chunkText(input.text);
  if (chunks.length === 0) throw new DomainError('validation_error', 422, 'The document has no usable text.');
  const now = new Date().toISOString();
  const docId = crypto.randomUUID();
  await client.query(
    `insert into kb_documents (id, tenant_id, title, source, chunk_count, created_by, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $7)`,
    [docId, tenantId, input.title, input.source?.trim() || null, chunks.length, userId, now],
  );
  for (let i = 0; i < chunks.length; i += 1) {
    await client.query(
      `insert into kb_chunks (id, tenant_id, document_id, chunk_index, content, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), tenantId, docId, i, chunks[i], now],
    );
  }
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, 'kb.document_added', 'kb_document', $3, $4, $5)`,
    [tenantId, userId, docId, JSON.stringify({ title: input.title, chunks: chunks.length }), ip ?? null],
  );
  const res = await client.query(
    'select id, title, source, chunk_count, created_at, updated_at from kb_documents where id = $1 and tenant_id = $2 limit 1',
    [docId, tenantId],
  );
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
