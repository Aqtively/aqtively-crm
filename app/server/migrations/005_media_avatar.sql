-- Aqtively CRM — Phase 3: avatar video (lip sync) jobs.
-- Rebuilds media_jobs to allow the avatar_video kind and to store the avatar image.

CREATE TABLE media_jobs_new (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('voice_clone', 'speech', 'avatar_video')),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'done', 'failed', 'canceled')),
  provider TEXT NOT NULL DEFAULT 'self_hosted',
  voice_id TEXT REFERENCES media_voices(id) ON DELETE SET NULL,
  input_text TEXT,
  input_json TEXT,
  input_image_mime TEXT,
  input_image TEXT,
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

INSERT INTO media_jobs_new (
  id, tenant_id, kind, status, provider, voice_id, input_text, input_json,
  output_mime, output_audio, error, worker_id, attempts, created_by,
  created_at, started_at, finished_at, updated_at
)
SELECT
  id, tenant_id, kind, status, provider, voice_id, input_text, input_json,
  output_mime, output_audio, error, worker_id, attempts, created_by,
  created_at, started_at, finished_at, updated_at
FROM media_jobs;

DROP TABLE media_jobs;
ALTER TABLE media_jobs_new RENAME TO media_jobs;

CREATE INDEX ix_media_jobs_tenant ON media_jobs (tenant_id, created_at DESC);
CREATE INDEX ix_media_jobs_queue ON media_jobs (provider, status, created_at ASC);
