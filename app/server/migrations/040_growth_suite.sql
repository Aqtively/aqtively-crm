-- Aqtively CRM — Growth suite: reviews, social planner, landing pages, payments,
-- AI receptionist, scheduled reports and AI workflows. All off until the owner turns them on.

-- One settings row per tenant.
CREATE TABLE growth_settings (
  tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  reviews_enabled INTEGER NOT NULL DEFAULT 0 CHECK (reviews_enabled IN (0, 1)),
  review_delay_days INTEGER NOT NULL DEFAULT 3 CHECK (review_delay_days >= 0 AND review_delay_days <= 365),
  review_subject_en TEXT NOT NULL DEFAULT 'How did we do?',
  review_body_en TEXT NOT NULL DEFAULT 'Hi {{first_name}},

Thank you for choosing {{agency}}. Would you share a quick review? It helps other families find us.

{{link}}

Thank you.',
  review_subject_es TEXT NOT NULL DEFAULT '¿Cómo nos fue?',
  review_body_es TEXT NOT NULL DEFAULT 'Hola {{first_name}},

Gracias por elegir a {{agency}}. ¿Nos deja una reseña corta? Ayuda a otras familias a encontrarnos.

{{link}}

Gracias.',
  google_review_url TEXT,
  facebook_review_url TEXT,
  receptionist_enabled INTEGER NOT NULL DEFAULT 0 CHECK (receptionist_enabled IN (0, 1)),
  receptionist_ai_enabled INTEGER NOT NULL DEFAULT 0 CHECK (receptionist_ai_enabled IN (0, 1)),
  receptionist_greeting TEXT NOT NULL DEFAULT 'Hi, thanks for contacting us. How can I help you today?',
  receptionist_after_hours TEXT NOT NULL DEFAULT 'Thanks for your message. We are away right now and will get back to you on the next business day.',
  receptionist_forward_phone TEXT,
  receptionist_sms_reply TEXT NOT NULL DEFAULT 'Hi, sorry we missed your call. Reply here with a good time and we will call you back.',
  payments_enabled INTEGER NOT NULL DEFAULT 0 CHECK (payments_enabled IN (0, 1)),
  payment_instructions TEXT NOT NULL DEFAULT 'Pay securely online with the button below, or contact our office.',
  social_auto_publish INTEGER NOT NULL DEFAULT 0 CHECK (social_auto_publish IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Review requests and the reviews customers leave.
CREATE TABLE review_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT,
  token TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'reviewed', 'declined')),
  rating INTEGER CHECK (rating IS NULL OR (rating >= 1 AND rating <= 5)),
  feedback TEXT,
  reply TEXT,
  ai_reply TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  sent_at TEXT,
  responded_at TEXT
);
CREATE INDEX ix_review_requests_tenant ON review_requests (tenant_id, created_at DESC);
CREATE INDEX ix_review_requests_lead ON review_requests (tenant_id, lead_id);

-- Social planner posts.
CREATE TABLE social_posts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  channel TEXT NOT NULL CHECK (channel IN ('facebook', 'instagram', 'linkedin', 'google_business', 'x', 'tiktok', 'youtube')),
  body TEXT NOT NULL,
  link_url TEXT,
  media_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'queued', 'claimed', 'published', 'failed')),
  scheduled_at TEXT,
  published_at TEXT,
  external_id TEXT,
  error TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_social_posts_tenant ON social_posts (tenant_id, created_at DESC);
CREATE INDEX ix_social_posts_due ON social_posts (status, scheduled_at);

-- Extend the existing landing_pages table (001_init) into a public page builder.
ALTER TABLE landing_pages ADD COLUMN slug TEXT;
ALTER TABLE landing_pages ADD COLUMN title TEXT NOT NULL DEFAULT '';
ALTER TABLE landing_pages ADD COLUMN headline TEXT NOT NULL DEFAULT '';
ALTER TABLE landing_pages ADD COLUMN subheadline TEXT NOT NULL DEFAULT '';
ALTER TABLE landing_pages ADD COLUMN body TEXT NOT NULL DEFAULT '';
ALTER TABLE landing_pages ADD COLUMN cta_label TEXT NOT NULL DEFAULT 'Get my free quote';
ALTER TABLE landing_pages ADD COLUMN fields_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE landing_pages ADD COLUMN thank_you TEXT NOT NULL DEFAULT 'Thank you! We will contact you soon.';
ALTER TABLE landing_pages ADD COLUMN accent_color TEXT NOT NULL DEFAULT '#1f4fd1';
ALTER TABLE landing_pages ADD COLUMN published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1));
ALTER TABLE landing_pages ADD COLUMN views INTEGER NOT NULL DEFAULT 0;
ALTER TABLE landing_pages ADD COLUMN submissions INTEGER NOT NULL DEFAULT 0;
ALTER TABLE landing_pages ADD COLUMN updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
CREATE UNIQUE INDEX ix_landing_pages_slug ON landing_pages (tenant_id, slug) WHERE slug IS NOT NULL;

-- Payment requests (Stripe Checkout when configured, manual mark-paid otherwise).
CREATE TABLE payment_requests (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  customer_name TEXT NOT NULL,
  customer_email TEXT,
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 50 AND amount_cents <= 10000000),
  currency TEXT NOT NULL DEFAULT 'usd',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'cancelled')),
  token TEXT NOT NULL UNIQUE,
  stripe_session_id TEXT,
  stripe_checkout_url TEXT,
  paid_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_payment_requests_tenant ON payment_requests (tenant_id, created_at DESC);

-- Inbound receptionist chats and missed-call callbacks.
CREATE TABLE receptionist_inquiries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('chat', 'missed_call')),
  name TEXT,
  phone TEXT,
  email TEXT,
  question TEXT,
  answer TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_receptionist_inquiries_tenant ON receptionist_inquiries (tenant_id, created_at DESC);

-- Scheduled reports.
CREATE TABLE report_schedules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  frequency TEXT NOT NULL DEFAULT 'weekly' CHECK (frequency IN ('daily', 'weekly', 'monthly')),
  recipients TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  last_sent_at TEXT,
  last_status TEXT,
  next_run_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_report_schedules_due ON report_schedules (enabled, next_run_at);

-- AI-built multi-step workflows.
CREATE TABLE workflows (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('new_lead', 'appointment_booked', 'policy_issued', 'no_contact')),
  prompt TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  last_run_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_workflows_tenant ON workflows (tenant_id, created_at DESC);

CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('done', 'skipped', 'failed')),
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_workflow_runs_workflow ON workflow_runs (tenant_id, workflow_id, created_at DESC);
