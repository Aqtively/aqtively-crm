-- Aqtively CRM — SMS texts and voice drops (bulk and single).

CREATE TABLE message_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'voice_drop')),
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'done', 'canceled')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_message_campaigns_tenant ON message_campaigns (tenant_id, created_at DESC);

CREATE TABLE message_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  campaign_id TEXT REFERENCES message_campaigns(id) ON DELETE SET NULL,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('sms', 'voice_drop')),
  to_phone TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'sent', 'failed', 'canceled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_by TEXT,
  claimed_at TEXT,
  provider_id TEXT,
  error TEXT,
  sent_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_message_jobs_tenant_status ON message_jobs (tenant_id, status, created_at);
CREATE INDEX ix_message_jobs_lead ON message_jobs (lead_id, created_at DESC);
CREATE INDEX ix_message_jobs_campaign ON message_jobs (campaign_id);

CREATE TRIGGER trg_message_campaigns_updated AFTER UPDATE ON message_campaigns
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE message_campaigns SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_message_jobs_updated AFTER UPDATE ON message_jobs
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE message_jobs SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;
