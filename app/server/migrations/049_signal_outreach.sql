-- Signal outreach: approved email sequences for signals found in public records.
-- A user reviews and approves every sequence before the first email is queued.
-- Later steps wait for the delay after the prior step is sent.

CREATE TABLE signal_outreach (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  signal_event_id TEXT REFERENCES signal_events(id) ON DELETE SET NULL,
  business_id TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  business_name TEXT NOT NULL,
  recipient_name TEXT,
  recipient_email TEXT NOT NULL,
  city TEXT,
  state TEXT,
  signal_type TEXT,
  mailbox_id TEXT NOT NULL REFERENCES email_mailboxes(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done', 'canceled', 'failed')),
  current_step INTEGER NOT NULL DEFAULT 0,
  next_run_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_signal_outreach_tenant_event ON signal_outreach (tenant_id, signal_event_id);
CREATE INDEX ix_signal_outreach_due ON signal_outreach (tenant_id, status, next_run_at);

CREATE TABLE signal_outreach_steps (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  outreach_id TEXT NOT NULL REFERENCES signal_outreach(id) ON DELETE CASCADE,
  step_no INTEGER NOT NULL,
  delay_days INTEGER NOT NULL DEFAULT 0,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'queued', 'sent', 'failed', 'canceled')),
  email_job_id TEXT REFERENCES email_jobs(id) ON DELETE SET NULL,
  scheduled_for TEXT,
  sent_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (outreach_id, step_no)
);
CREATE INDEX ix_signal_outreach_steps_outreach ON signal_outreach_steps (tenant_id, outreach_id, step_no);
CREATE INDEX ix_signal_outreach_steps_job ON signal_outreach_steps (email_job_id);
