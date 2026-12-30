-- Appointment alerts (popup, email reminder, text reminder), missed appointments
-- and the Not interested flag.

ALTER TABLE leads ADD COLUMN not_interested INTEGER NOT NULL DEFAULT 0 CHECK (not_interested IN (0, 1));
CREATE INDEX ix_leads_tenant_not_interested ON leads (tenant_id, not_interested, updated_at DESC);

-- Add the internal 'alert' kind to the email queue. SQLite cannot change a CHECK
-- constraint in place, so the table is rebuilt with the same columns and indexes.
CREATE TABLE email_jobs_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('warmup', 'blast', 'alert')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'claimed', 'sent', 'failed', 'canceled')),
  mailbox_id TEXT NOT NULL REFERENCES email_mailboxes(id) ON DELETE RESTRICT,
  seed_mailbox_id TEXT REFERENCES email_mailboxes(id) ON DELETE SET NULL,
  campaign_id TEXT REFERENCES email_campaigns(id) ON DELETE SET NULL,
  recipient_email TEXT NOT NULL,
  recipient_name TEXT,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  token TEXT UNIQUE,
  claimed_by TEXT,
  claimed_at TEXT,
  sent_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  person_id TEXT REFERENCES persons(id) ON DELETE SET NULL
);

INSERT INTO email_jobs_new (
  id, tenant_id, kind, status, mailbox_id, seed_mailbox_id, campaign_id, recipient_email, recipient_name,
  subject, body, token, claimed_by, claimed_at, sent_at, attempts, error, created_at, updated_at, lead_id, person_id
)
SELECT
  id, tenant_id, kind, status, mailbox_id, seed_mailbox_id, campaign_id, recipient_email, recipient_name,
  subject, body, token, claimed_by, claimed_at, sent_at, attempts, error, created_at, updated_at, lead_id, person_id
FROM email_jobs;

DROP TABLE email_jobs;
ALTER TABLE email_jobs_new RENAME TO email_jobs;

CREATE INDEX ix_email_jobs_tenant_status ON email_jobs (tenant_id, status, created_at);
CREATE INDEX ix_email_jobs_campaign ON email_jobs (campaign_id);
CREATE INDEX ix_email_jobs_mailbox_day ON email_jobs (tenant_id, mailbox_id, kind, created_at);
CREATE INDEX ix_email_jobs_tenant_lead ON email_jobs (tenant_id, lead_id, created_at DESC);

CREATE TABLE appointment_alerts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  event_id TEXT REFERENCES lead_events(id) ON DELETE SET NULL,
  booking_id TEXT REFERENCES calendar_bookings(id) ON DELETE SET NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  channel TEXT NOT NULL CHECK (channel IN ('popup', 'email', 'sms')),
  kind TEXT NOT NULL CHECK (kind IN ('scheduled', 'reminder24h', 'reminder1h')),
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'sent', 'failed', 'acknowledged', 'canceled')),
  recipient TEXT,
  error TEXT,
  sent_at TEXT,
  ack_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_appointment_alerts_due ON appointment_alerts (tenant_id, status, due_at);
CREATE INDEX ix_appointment_alerts_event ON appointment_alerts (tenant_id, event_id);
CREATE INDEX ix_appointment_alerts_lead ON appointment_alerts (tenant_id, lead_id, created_at DESC);
