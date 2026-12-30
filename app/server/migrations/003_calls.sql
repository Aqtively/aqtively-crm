-- Aqtively CRM — Phase 2: call log (manual call notes from the preview call list).

CREATE TABLE call_logs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  outcome TEXT NOT NULL CHECK (outcome IN (
    'connected', 'callback_requested', 'appointment_set', 'voicemail',
    'no_answer', 'not_interested', 'wrong_number'
  )),
  notes TEXT,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR (duration_seconds >= 0 AND duration_seconds <= 7200)),
  called_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_call_logs_tenant_called ON call_logs (tenant_id, called_at DESC);
CREATE INDEX ix_call_logs_lead ON call_logs (lead_id, called_at DESC);
