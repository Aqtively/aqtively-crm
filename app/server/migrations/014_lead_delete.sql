-- Aqtively CRM — admin-only lead delete (soft delete).
-- Deleted leads are hidden from lists, reports and messages. Proof rows in append-only
-- tables (attributions, consent records, audit events) stay in the database.

ALTER TABLE leads ADD COLUMN deleted_at TEXT;
ALTER TABLE leads ADD COLUMN deleted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX ix_leads_tenant_deleted ON leads (tenant_id, deleted_at);
