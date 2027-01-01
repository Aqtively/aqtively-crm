-- Aqtively CRM — Growth Suite for multiple agencies: per-agency provider keys,
-- signup subscriptions and CSRF tokens for cookie sessions.

-- One CSRF token per session. The browser sends it in x-csrf-token on Growth writes.
ALTER TABLE sessions ADD COLUMN csrf_token TEXT;
-- Give existing sessions a CSRF token so current users do not have to log out.
UPDATE sessions SET csrf_token = lower(hex(randomblob(32))) WHERE csrf_token IS NULL;

-- Per-agency provider settings. Secrets stay on the server and are never sent to the browser.
ALTER TABLE growth_settings ADD COLUMN stripe_secret_key TEXT;
ALTER TABLE growth_settings ADD COLUMN social_publish_url TEXT;
ALTER TABLE growth_settings ADD COLUMN social_publish_token TEXT;
ALTER TABLE growth_settings ADD COLUMN social_worker_token TEXT;
ALTER TABLE growth_settings ADD COLUMN ai_api_key TEXT;
ALTER TABLE growth_settings ADD COLUMN ai_model TEXT NOT NULL DEFAULT '';
ALTER TABLE growth_settings ADD COLUMN ai_base_url TEXT NOT NULL DEFAULT '';

-- Subscription state per agency. Billing gates read this row.
CREATE TABLE tenant_subscriptions (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  plan TEXT NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter', 'growth', 'agency')),
  status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('trialing', 'active', 'past_due', 'canceled')),
  trial_ends_at TEXT,
  current_period_end TEXT,
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_tenant_subscriptions_status ON tenant_subscriptions (status, trial_ends_at);

-- Existing agencies keep full access. New agencies start a 14-day trial from signup.
INSERT OR IGNORE INTO tenant_subscriptions (tenant_id, plan, status)
SELECT id, 'agency', 'active' FROM tenants;
