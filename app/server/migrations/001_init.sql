-- Aqtively CRM — Phase 1 lead database (Turso / libSQL / SQLite)
-- Every business table carries tenant_id. Queries filter by tenant_id in app code
-- (SQLite has no row-level security).

-- ---------- tenancy and auth ----------
CREATE TABLE tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_locale TEXT NOT NULL DEFAULT 'en' CHECK (default_locale IN ('en', 'es')),
  brand_name TEXT NOT NULL DEFAULT 'Aqtively CRM',
  brand_tagline TEXT,
  logo_url TEXT,
  color_primary TEXT NOT NULL DEFAULT '#0f1e3d' CHECK (color_primary GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
  color_accent TEXT NOT NULL DEFAULT '#f0a020' CHECK (color_accent GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
  color_bg TEXT NOT NULL DEFAULT '#f4f6fb' CHECK (color_bg GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE agencies (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  parent_agency_id TEXT REFERENCES agencies(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_agencies_tenant ON agencies (tenant_id);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  email TEXT NOT NULL,
  email_normalized TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'agent')),
  locale TEXT NOT NULL DEFAULT 'en' CHECK (locale IN ('en', 'es')),
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, email_normalized)
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_sessions_user ON sessions (user_id);
CREATE INDEX ix_sessions_expires ON sessions (expires_at);

-- ---------- lead sources and marketing ----------
CREATE TABLE lead_sources (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  label TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('website', 'meta_lead_ads', 'referral', 'vendor', 'manual', 'other')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, source_key),
  UNIQUE (tenant_id, id)
);

CREATE TABLE websites (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  domain TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, domain)
);

CREATE TABLE landing_pages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  website_id TEXT REFERENCES websites(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  path TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_source_id TEXT REFERENCES lead_sources(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  utm_campaign TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, id)
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_source_id TEXT REFERENCES lead_sources(id) ON DELETE SET NULL,
  label TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_api_keys_tenant ON api_keys (tenant_id);

-- ---------- people ----------
CREATE TABLE households (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL DEFAULT '',
  phone_e164 TEXT,
  email_normalized TEXT,
  address_line1 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE persons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  household_id TEXT REFERENCES households(id) ON DELETE SET NULL,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT,
  email_normalized TEXT,
  phone_e164 TEXT,
  phone_normalized TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  date_of_birth TEXT,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  merged_into_person_id TEXT REFERENCES persons(id) ON DELETE RESTRICT,
  version INTEGER NOT NULL DEFAULT 1,
  deleted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_persons_tenant_owner ON persons (tenant_id, owner_user_id);
CREATE INDEX ix_persons_name ON persons (tenant_id, last_name, first_name);

-- One identity value maps to one person inside a tenant.
CREATE TABLE person_identities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  value_normalized TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, kind, value_normalized)
);
CREATE INDEX ix_person_identities_person ON person_identities (person_id);

-- ---------- leads ----------
CREATE TABLE leads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  lead_source_id TEXT NOT NULL,
  campaign_id TEXT,
  landing_page_id TEXT REFERENCES landing_pages(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN (
    'new', 'contact_attempted', 'contacted', 'appointment_scheduled',
    'appointment_completed', 'needs_analysis', 'presentation',
    'application_submitted', 'underwriting', 'approved', 'issued', 'paid',
    'lost', 'nurture'
  )),
  score INTEGER NOT NULL DEFAULT 0 CHECK (score BETWEEN 0 AND 100),
  score_reasons TEXT NOT NULL DEFAULT '[]',
  product_interest TEXT CHECK (product_interest IS NULL OR product_interest IN (
    'final_expense', 'term_life', 'iul', 'whole_life', 'living_benefits',
    'mortgage_protection', 'business_protection', 'key_person', 'buy_sell', 'annuity', 'other'
  )),
  next_step_label TEXT,
  next_step_at TEXT,
  assigned_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  do_not_contact INTEGER NOT NULL DEFAULT 0,
  source_detail TEXT NOT NULL DEFAULT '{}',
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_contacted_at TEXT,
  converted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (tenant_id, lead_source_id) REFERENCES lead_sources (tenant_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, campaign_id) REFERENCES campaigns (tenant_id, id) ON DELETE SET NULL
);
CREATE INDEX ix_leads_tenant_status ON leads (tenant_id, status);
CREATE INDEX ix_leads_tenant_score ON leads (tenant_id, score DESC);
CREATE INDEX ix_leads_tenant_seen ON leads (tenant_id, first_seen_at DESC);
CREATE INDEX ix_leads_person ON leads (person_id);
CREATE INDEX ix_leads_owner ON leads (tenant_id, assigned_user_id);

-- First source record. Insert-only: corrections are new rows with supersedes_id.
CREATE TABLE lead_attributions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  campaign_key TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_term TEXT,
  utm_content TEXT,
  referrer TEXT,
  landing_page_url TEXT,
  gclid TEXT,
  fbclid TEXT,
  fb_form_id TEXT,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  supersedes_id TEXT REFERENCES lead_attributions(id) ON DELETE RESTRICT,
  raw_payload TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX ix_attributions_lead ON lead_attributions (lead_id, occurred_at);

-- Consent proof. Insert-only: a revocation is a new row with status = 'revoked'.
CREATE TABLE consent_records (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  lead_id TEXT REFERENCES leads(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('call', 'sms', 'email', 'whatsapp')),
  purpose TEXT NOT NULL CHECK (purpose IN ('service', 'marketing')),
  status TEXT NOT NULL CHECK (status IN ('granted', 'revoked')),
  consent_text TEXT NOT NULL,
  evidence TEXT NOT NULL DEFAULT '{}',
  granted_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  revoked_at TEXT,
  source TEXT NOT NULL DEFAULT 'form'
);
CREATE INDEX ix_consent_person ON consent_records (person_id, channel, purpose, granted_at DESC);

-- Latest consent state per person, channel and purpose.
CREATE VIEW person_contact_permissions AS
SELECT tenant_id, person_id, channel, purpose, status, consent_text, granted_at, revoked_at
FROM (
  SELECT
    cr.*,
    ROW_NUMBER() OVER (
      PARTITION BY tenant_id, person_id, channel, purpose
      ORDER BY granted_at DESC, revoked_at DESC
    ) AS rn
  FROM consent_records cr
)
WHERE rn = 1;

CREATE TABLE suppression_list (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('email', 'phone')),
  value_normalized TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT 'opt_out',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, kind, value_normalized)
);

-- ---------- timeline, idempotency, audit ----------
CREATE TABLE lead_activities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN ('lead_created', 'note', 'call', 'email', 'sms', 'appointment', 'stage_change', 'system')),
  body TEXT,
  metadata TEXT NOT NULL DEFAULT '{}',
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_activities_lead ON lead_activities (lead_id, occurred_at DESC);

CREATE TABLE ingest_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, idempotency_key)
);

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  before TEXT,
  after TEXT,
  ip TEXT,
  request_id TEXT,
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_audit_tenant_time ON audit_events (tenant_id, occurred_at DESC);

-- ---------- calendar bookings (any calendar tool) ----------
CREATE TABLE calendar_bookings (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  person_id TEXT NOT NULL REFERENCES persons(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'generic',
  external_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled', 'completed', 'rescheduled')),
  event_title TEXT,
  calendar_name TEXT,
  start_time TEXT NOT NULL,
  end_time TEXT,
  timezone TEXT,
  meeting_url TEXT,
  location TEXT,
  raw_payload TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, provider, external_id)
);
CREATE INDEX ix_calendar_bookings_tenant_start ON calendar_bookings (tenant_id, start_time DESC);
CREATE INDEX ix_calendar_bookings_lead ON calendar_bookings (lead_id);

-- ---------- updated_at triggers ----------
CREATE TRIGGER trg_users_updated AFTER UPDATE ON users
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE users SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_persons_updated AFTER UPDATE ON persons
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE persons SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_leads_updated AFTER UPDATE ON leads
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE leads SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER trg_calendar_bookings_updated AFTER UPDATE ON calendar_bookings
FOR EACH ROW WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE calendar_bookings SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

-- ---------- append-only triggers ----------
CREATE TRIGGER trg_attributions_no_update BEFORE UPDATE ON lead_attributions
BEGIN
  SELECT RAISE(ABORT, 'table lead_attributions is append-only (UPDATE blocked)');
END;
CREATE TRIGGER trg_attributions_no_delete BEFORE DELETE ON lead_attributions
BEGIN
  SELECT RAISE(ABORT, 'table lead_attributions is append-only (DELETE blocked)');
END;

CREATE TRIGGER trg_consent_no_update BEFORE UPDATE ON consent_records
BEGIN
  SELECT RAISE(ABORT, 'table consent_records is append-only (UPDATE blocked)');
END;
CREATE TRIGGER trg_consent_no_delete BEFORE DELETE ON consent_records
BEGIN
  SELECT RAISE(ABORT, 'table consent_records is append-only (DELETE blocked)');
END;

CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'table audit_events is append-only (UPDATE blocked)');
END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_events
BEGIN
  SELECT RAISE(ABORT, 'table audit_events is append-only (DELETE blocked)');
END;
