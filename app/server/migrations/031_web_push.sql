-- Aqtively CRM — web push notifications (new leads and new inbox messages).
-- Preferences start OFF for every user. Alerts go out only after a user turns them on.

-- VAPID keys for the server. One global row; VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY env vars win.
CREATE TABLE push_vapid (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  private_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- One row per browser or installed app (iPhone home-screen app counts as one).
CREATE TABLE push_subscriptions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT,
  UNIQUE (user_id, endpoint)
);
CREATE INDEX ix_push_subscriptions_user ON push_subscriptions (tenant_id, user_id);

-- Per-user switch and alert types. enabled = 0 until the user confirms.
CREATE TABLE push_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  new_leads INTEGER NOT NULL DEFAULT 1 CHECK (new_leads IN (0, 1)),
  new_messages INTEGER NOT NULL DEFAULT 1 CHECK (new_messages IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Events waiting to be sent. Written in the same transaction as the lead or message,
-- then delivered in the background so a slow push service never blocks the CRM.
CREATE TABLE push_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('new_lead', 'new_message')),
  payload TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'skipped', 'failed')),
  sent_count INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  processed_at TEXT
);
CREATE INDEX ix_push_outbox_pending ON push_outbox (status, created_at);
