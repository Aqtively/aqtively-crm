-- Media Studio 2.0: cloud providers (ElevenLabs, HeyGen), avatar library and studio drafts.

ALTER TABLE media_jobs ADD COLUMN title TEXT;
ALTER TABLE media_jobs ADD COLUMN provider_job_id TEXT;
ALTER TABLE media_jobs ADD COLUMN output_thumb_url TEXT;

CREATE TABLE media_avatars (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL DEFAULT 'heygen',
  name TEXT NOT NULL,
  avatar_id TEXT NOT NULL,
  preview_url TEXT,
  status TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('pending', 'ready', 'failed')),
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (tenant_id, provider, avatar_id)
);
CREATE INDEX ix_media_avatars_tenant ON media_avatars (tenant_id, created_at DESC);

CREATE TABLE media_projects (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  title TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT 'voiceover' CHECK (format IN ('voiceover', 'avatar_video')),
  script TEXT NOT NULL DEFAULT '',
  voice_id TEXT REFERENCES media_voices(id) ON DELETE SET NULL,
  avatar_id TEXT,
  language TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en', 'es')),
  tone TEXT,
  options_json TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX ix_media_projects_tenant ON media_projects (tenant_id, updated_at DESC);
