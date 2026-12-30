-- Aqtively CRM — Phase 3: Media Studio (voice clone, speech jobs, worker queue).

CREATE TABLE media_voices (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'self_hosted',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  consent_confirmed INTEGER NOT NULL DEFAULT 0,
  sample_mime TEXT,
  sample_audio TEXT,
  model_voice_id TEXT,
  error TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_media_voices_tenant ON media_voices (tenant_id, created_at DESC);

CREATE TABLE media_jobs (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('voice_clone', 'speech')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled')),
  provider TEXT NOT NULL DEFAULT 'self_hosted',
  voice_id TEXT REFERENCES media_voices(id) ON DELETE SET NULL,
  input_text TEXT,
  input_json TEXT,
  output_mime TEXT,
  output_audio TEXT,
  error TEXT,
  worker_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  started_at TEXT,
  finished_at TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_media_jobs_tenant ON media_jobs (tenant_id, created_at DESC);
CREATE INDEX ix_media_jobs_queue ON media_jobs (provider, status, created_at ASC);
