-- Aqtively CRM — Phase 2: unified inbox (conversations and messages) and website chat widget.

CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('web_chat', 'sms', 'email', 'whatsapp')),
  subject TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  visitor_token_hash TEXT UNIQUE,
  page_url TEXT,
  last_message_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_conversations_tenant_last ON conversations (tenant_id, last_message_at DESC);
CREATE INDEX ix_conversations_person ON conversations (person_id);
CREATE INDEX ix_conversations_lead ON conversations (lead_id);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  sender_name TEXT,
  body TEXT NOT NULL,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  read_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_messages_conversation ON messages (conversation_id, created_at ASC);
CREATE INDEX ix_messages_tenant ON messages (tenant_id);

CREATE TRIGGER trg_conversations_updated AFTER UPDATE ON conversations
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE conversations SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

-- Allow the 'web_chat' activity type in the lead timeline. SQLite cannot change a CHECK
-- constraint in place, so the table is rebuilt with the same columns and index.
CREATE TABLE lead_activities_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('lead_created', 'note', 'call', 'email', 'sms', 'web_chat', 'appointment', 'stage_change', 'system')),
  body TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO lead_activities_new (id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id, created_at)
  SELECT id, tenant_id, lead_id, person_id, type, body, metadata, occurred_at, actor_user_id, created_at FROM lead_activities;
DROP TABLE lead_activities;
ALTER TABLE lead_activities_new RENAME TO lead_activities;
CREATE INDEX ix_activities_lead ON lead_activities (lead_id, occurred_at DESC);
