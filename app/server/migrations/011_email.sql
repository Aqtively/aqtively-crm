-- Aqtively CRM — Phase 7: self-hosted email warm-up and email blasts.

CREATE TABLE email_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  from_name TEXT,
  physical_address TEXT,
  reply_to TEXT,
  footer_text TEXT,
  unsubscribe_base_url TEXT,
  warmup_enabled INTEGER NOT NULL DEFAULT 0 CHECK (warmup_enabled IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE email_mailboxes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  label TEXT NOT NULL DEFAULT '',
  email_address TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'sender' CHECK (role IN ('sender', 'seed')),
  provider TEXT NOT NULL DEFAULT 'smtp',
  daily_limit INTEGER NOT NULL DEFAULT 40 CHECK (daily_limit >= 1 AND daily_limit <= 500),
  ramp_start INTEGER NOT NULL DEFAULT 10 CHECK (ramp_start >= 1 AND ramp_start <= 500),
  ramp_step INTEGER NOT NULL DEFAULT 1 CHECK (ramp_step >= 0 AND ramp_step <= 50),
  ramp_max INTEGER NOT NULL DEFAULT 40 CHECK (ramp_max >= 1 AND ramp_max <= 500),
  ramp_enabled INTEGER NOT NULL DEFAULT 1 CHECK (ramp_enabled IN (0, 1)),
  warmup_started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, email_address)
);
CREATE INDEX ix_email_mailboxes_tenant ON email_mailboxes (tenant_id, role);

CREATE TABLE email_campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  mailbox_id TEXT REFERENCES email_mailboxes(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sending' CHECK (status IN ('sending', 'sent', 'canceled')),
  total INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_email_campaigns_tenant ON email_campaigns (tenant_id, created_at DESC);

CREATE TABLE email_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('warmup', 'blast')),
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
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_email_jobs_tenant_status ON email_jobs (tenant_id, status, created_at);
CREATE INDEX ix_email_jobs_campaign ON email_jobs (campaign_id);
CREATE INDEX ix_email_jobs_mailbox_day ON email_jobs (tenant_id, mailbox_id, kind, created_at);
