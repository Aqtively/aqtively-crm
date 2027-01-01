-- Aqtively CRM — Growth Suite: forms and surveys with public pages, submissions,
-- lead capture and workflow triggers. Forms stay private until published.

CREATE TABLE growth_forms (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'form' CHECK (kind IN ('form', 'survey')),
  slug TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  submit_label TEXT NOT NULL DEFAULT 'Submit',
  success_message TEXT NOT NULL DEFAULT 'Thank you! We received your answer.',
  redirect_url TEXT,
  fields_json TEXT NOT NULL DEFAULT '[]',
  consent_text TEXT NOT NULL DEFAULT 'I agree to be contacted about my request.',
  require_consent INTEGER NOT NULL DEFAULT 1 CHECK (require_consent IN (0, 1)),
  published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
  views INTEGER NOT NULL DEFAULT 0,
  submissions INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX ix_growth_forms_slug ON growth_forms (slug);
CREATE INDEX ix_growth_forms_tenant ON growth_forms (tenant_id, created_at DESC);

CREATE TABLE growth_form_submissions (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  form_id TEXT NOT NULL REFERENCES growth_forms(id) ON DELETE CASCADE,
  lead_id TEXT REFERENCES leads(id) ON DELETE SET NULL,
  answers_json TEXT NOT NULL DEFAULT '{}',
  submitter_name TEXT,
  submitter_email TEXT,
  submitter_phone TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_growth_form_submissions_tenant ON growth_form_submissions (tenant_id, created_at DESC);
CREATE INDEX ix_growth_form_submissions_form ON growth_form_submissions (tenant_id, form_id, created_at DESC);

-- Widen workflow triggers to include form submissions. Rebuild the table to update the CHECK.
CREATE TABLE workflows_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('new_lead', 'form_submitted', 'appointment_booked', 'policy_issued', 'payment_paid', 'review_received', 'no_contact')),
  prompt TEXT NOT NULL DEFAULT '',
  steps_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  last_run_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
INSERT INTO workflows_new (id, tenant_id, name, trigger_type, prompt, steps_json, enabled, last_run_at, created_by, created_at, updated_at)
  SELECT id, tenant_id, name, trigger_type, prompt, steps_json, enabled, last_run_at, created_by, created_at, updated_at FROM workflows;
DROP TABLE workflows;
ALTER TABLE workflows_new RENAME TO workflows;
CREATE INDEX ix_workflows_tenant ON workflows (tenant_id, created_at DESC);
