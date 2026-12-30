-- Aqtively CRM — Phase 5: AI voice agents (inbound and outbound calls).

CREATE TABLE voice_calls (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'dograh',
  external_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound')),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN (
    'ringing', 'in_progress', 'completed', 'failed', 'no_answer', 'voicemail'
  )),
  outcome TEXT CHECK (outcome IS NULL OR outcome IN (
    'connected', 'callback_requested', 'appointment_set', 'voicemail',
    'no_answer', 'not_interested', 'wrong_number'
  )),
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  person_id TEXT REFERENCES persons(id) ON DELETE SET NULL,
  from_number TEXT,
  to_number TEXT,
  started_at TEXT,
  ended_at TEXT,
  duration_seconds INTEGER CHECK (duration_seconds IS NULL OR (duration_seconds >= 0 AND duration_seconds <= 7200)),
  transcript TEXT,
  summary TEXT,
  recording_url TEXT,
  booking_id TEXT REFERENCES calendar_bookings(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX ux_voice_calls_ext ON voice_calls (tenant_id, provider, external_id);
CREATE INDEX ix_voice_calls_tenant_started ON voice_calls (tenant_id, started_at DESC);
CREATE INDEX ix_voice_calls_lead ON voice_calls (lead_id, started_at DESC);
