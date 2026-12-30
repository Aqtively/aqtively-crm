-- Aqtively CRM — Phase 4: life insurance knowledge base for the AI Coach.

CREATE TABLE kb_documents (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  source TEXT,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_kb_documents_tenant ON kb_documents (tenant_id, created_at DESC);

CREATE TABLE kb_chunks (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE RESTRICT,
  chunk_index INTEGER NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_kb_chunks_tenant ON kb_chunks (tenant_id);
CREATE INDEX ix_kb_chunks_doc ON kb_chunks (document_id, chunk_index);
