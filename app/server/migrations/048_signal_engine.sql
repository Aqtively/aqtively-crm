-- Aqtively CRM — Signals & Outbound (Business Protection, phase 0).
-- The engine reads public records. Every source is off until the owner turns it on.
-- Every signal keeps a proof link and the evidence text. No message is sent from here.

-- One row per tenant and source key: switch, settings, schedule state.
CREATE TABLE signal_sources (
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  config TEXT NOT NULL DEFAULT '{}',
  next_run_at TEXT,
  run_requested_at TEXT,
  last_run_at TEXT,
  last_status TEXT,
  last_error TEXT,
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (tenant_id, key)
);

-- One row per fetch by the signal worker.
CREATE TABLE signal_runs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  worker_id TEXT,
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at TEXT,
  rows_scanned INTEGER NOT NULL DEFAULT 0,
  rows_matched INTEGER NOT NULL DEFAULT 0,
  signals_new INTEGER NOT NULL DEFAULT 0,
  businesses_created INTEGER NOT NULL DEFAULT 0,
  error TEXT
);
CREATE INDEX ix_signal_runs_tenant ON signal_runs (tenant_id, started_at DESC);
CREATE INDEX ix_signal_runs_source ON signal_runs (tenant_id, source_key, started_at DESC);

-- Raw public-record rows seen by the worker. Used to remove repeats and to compare
-- the same record across runs later.
CREATE TABLE signal_raw (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  external_id TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  payload_hash TEXT NOT NULL,
  first_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, source_key, external_id)
);
CREATE INDEX ix_signal_raw_tenant ON signal_raw (tenant_id, source_key, last_seen_at DESC);

-- Clean signals shown in the Business Protection portal.
CREATE TABLE signal_events (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  source_key TEXT NOT NULL,
  type TEXT NOT NULL,
  business_id TEXT REFERENCES businesses(id) ON DELETE SET NULL,
  business_name TEXT NOT NULL,
  dba TEXT,
  person_name TEXT,
  address_line1 TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  event_date TEXT,
  found_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  source_url TEXT NOT NULL,
  evidence_text TEXT NOT NULL DEFAULT '',
  details TEXT NOT NULL DEFAULT '{}',
  scores TEXT NOT NULL DEFAULT '{}',
  score INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'routed', 'held', 'dismissed')),
  dedupe_key TEXT NOT NULL,
  dismissed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, dedupe_key)
);
CREATE INDEX ix_signal_events_found ON signal_events (tenant_id, found_at DESC);
CREATE INDEX ix_signal_events_business ON signal_events (tenant_id, business_id);
CREATE INDEX ix_signal_events_status ON signal_events (tenant_id, status);
