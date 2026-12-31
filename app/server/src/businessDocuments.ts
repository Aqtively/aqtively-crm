import crypto from 'node:crypto';
import type { Db } from './db.js';
import { DomainError } from './errors.js';
import type { BusinessDocumentInput } from './schemas.js';

/**
 * Business Protection step 5: the per-business document vault.
 * The agent uploads a file (base64) with a title and category. The business detail
 * lists metadata only. The file content is sent only on download. Every change
 * writes an audit event without the file content.
 */

export interface BusinessDocumentMeta {
  id: string;
  business_id: string;
  title: string;
  category: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  notes: string | null;
  uploaded_by: string | null;
  uploader_name: string | null;
  created_at: string;
}

export interface BusinessDocumentData extends BusinessDocumentMeta {
  data_base64: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 5 * 1024 * 1024;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const META_COLS = `d.id, d.business_id, d.title, d.category, d.file_name, d.mime_type, d.size_bytes, d.notes,
  d.uploaded_by, u.full_name as uploader_name, d.created_at`;

function text(v: string | null | undefined): string | null {
  const s = (v ?? '').trim();
  return s || null;
}

function publicMeta(row: Record<string, any>): BusinessDocumentMeta {
  return {
    id: String(row.id),
    business_id: String(row.business_id),
    title: String(row.title),
    category: String(row.category ?? 'other'),
    file_name: String(row.file_name),
    mime_type: String(row.mime_type),
    size_bytes: Number(row.size_bytes ?? 0),
    notes: (row.notes as string | null) ?? null,
    uploaded_by: (row.uploaded_by as string | null) ?? null,
    uploader_name: text(row.uploader_name as string | null),
    created_at: String(row.created_at),
  };
}

async function ensureBusiness(client: Db, tenantId: string, businessId: string): Promise<void> {
  if (!UUID_RE.test(businessId)) throw new DomainError('not_found', 404, 'Business not found.');
  const res = await client.query('select id from businesses where id = $1 and tenant_id = $2 limit 1', [businessId, tenantId]);
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Business not found.');
}

async function ensureDocument(client: Db, tenantId: string, businessId: string, docId: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(docId)) throw new DomainError('not_found', 404, 'Document not found.');
  const res = await client.query(
    `select ${META_COLS} from business_documents d
       left join users u on u.id = d.uploaded_by and u.tenant_id = d.tenant_id
      where d.id = $1 and d.business_id = $2 and d.tenant_id = $3 limit 1`,
    [docId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Document not found.');
  return res.rows[0];
}

async function audit(
  client: Db,
  tenantId: string,
  userId: string | null,
  action: string,
  businessId: string,
  after: Record<string, unknown>,
  ip?: string | null,
): Promise<void> {
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
     values ($1, 'user', $2, $3, 'business', $4, $5, $6)`,
    [tenantId, userId, action, businessId, JSON.stringify(after), ip ?? null],
  );
}

export async function listBusinessDocuments(client: Db, tenantId: string, businessId: string): Promise<BusinessDocumentMeta[]> {
  const res = await client.query(
    `select ${META_COLS} from business_documents d
       left join users u on u.id = d.uploaded_by and u.tenant_id = d.tenant_id
      where d.business_id = $1 and d.tenant_id = $2
      order by d.created_at desc, d.id desc`,
    [businessId, tenantId],
  );
  return res.rows.map(publicMeta);
}

export async function addBusinessDocument(
  client: Db,
  tenantId: string,
  businessId: string,
  input: BusinessDocumentInput,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDocumentMeta> {
  await ensureBusiness(client, tenantId, businessId);
  const raw = input.data_base64.replace(/\s+/g, '');
  if (!raw || raw.length % 4 !== 0 || !BASE64_RE.test(raw)) {
    throw new DomainError('validation_error', 422, 'The file data could not be read.');
  }
  const buffer = Buffer.from(raw, 'base64');
  if (buffer.length === 0) throw new DomainError('validation_error', 422, 'The file is empty.');
  if (buffer.length > MAX_BYTES) throw new DomainError('validation_error', 422, 'The file is too large. Use a file up to 5 MB.');
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await client.query(
    `insert into business_documents (id, tenant_id, business_id, title, category, file_name, mime_type, size_bytes, data_base64, notes, uploaded_by, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id, tenantId, businessId, input.title.trim(), input.category ?? 'other', input.file_name.trim(), input.mime_type.trim(),
      buffer.length, raw, text(input.notes), userId, now,
    ],
  );
  await audit(client, tenantId, userId, 'business.document_added', businessId, {
    document_id: id, title: input.title.trim(), category: input.category ?? 'other', size_bytes: buffer.length,
  }, ip);
  const row = await ensureDocument(client, tenantId, businessId, id);
  return publicMeta(row);
}

export async function getBusinessDocumentData(
  client: Db,
  tenantId: string,
  businessId: string,
  docId: string,
  userId: string | null,
  ip?: string | null,
): Promise<BusinessDocumentData> {
  const meta = await ensureDocument(client, tenantId, businessId, docId);
  const res = await client.query(
    'select data_base64 from business_documents where id = $1 and business_id = $2 and tenant_id = $3 limit 1',
    [docId, businessId, tenantId],
  );
  if (!res.rows[0]) throw new DomainError('not_found', 404, 'Document not found.');
  await audit(client, tenantId, userId, 'business.document_downloaded', businessId, {
    document_id: docId, title: meta.title,
  }, ip);
  return { ...publicMeta(meta), data_base64: String(res.rows[0].data_base64) };
}

export async function deleteBusinessDocument(
  client: Db,
  tenantId: string,
  businessId: string,
  docId: string,
  userId: string | null,
  ip?: string | null,
): Promise<{ ok: true }> {
  const meta = await ensureDocument(client, tenantId, businessId, docId);
  await client.query('delete from business_documents where id = $1 and business_id = $2 and tenant_id = $3', [docId, businessId, tenantId]);
  await audit(client, tenantId, userId, 'business.document_deleted', businessId, {
    document_id: docId, title: meta.title,
  }, ip);
  return { ok: true };
}
