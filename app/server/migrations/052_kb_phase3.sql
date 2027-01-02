-- AI Coach Phase 3: knowledge base management (files, URLs, categories, expiry, versions) and compliance rule fields.

ALTER TABLE kb_documents ADD COLUMN category TEXT;
ALTER TABLE kb_documents ADD COLUMN expiry_date TEXT;
ALTER TABLE kb_documents ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE kb_documents ADD COLUMN source_type TEXT NOT NULL DEFAULT 'text';
ALTER TABLE kb_documents ADD COLUMN file_name TEXT;
ALTER TABLE kb_documents ADD COLUMN url TEXT;
ALTER TABLE kb_documents ADD COLUMN index_status TEXT NOT NULL DEFAULT 'indexed';
ALTER TABLE kb_documents ADD COLUMN index_error TEXT;
ALTER TABLE kb_documents ADD COLUMN updated_by TEXT REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE kb_chunks ADD COLUMN page INTEGER;

CREATE INDEX ix_kb_documents_category ON kb_documents (tenant_id, category);
