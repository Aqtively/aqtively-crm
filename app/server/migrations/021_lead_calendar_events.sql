-- Calendar events created in the CRM (appointments, schedules, follow-ups, call backs).
-- Creating an event also sets the lead next step so the lead appears on the calendar and in tasks.
CREATE TABLE lead_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL DEFAULT 'follow_up' CHECK (event_type IN ('appointment', 'schedule', 'follow_up', 'call_back', 'other')),
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  duration_minutes INTEGER NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 5 AND 720),
  notes TEXT,
  created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_lead_events_tenant_start ON lead_events (tenant_id, starts_at);
CREATE INDEX ix_lead_events_lead ON lead_events (lead_id);
