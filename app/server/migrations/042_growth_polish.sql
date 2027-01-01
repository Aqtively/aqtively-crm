-- Aqtively CRM — Growth polish: snapshot workflow steps per lead and allowlist
-- which websites may call the receptionist endpoints.

ALTER TABLE workflow_enrollments ADD COLUMN steps_json TEXT;
ALTER TABLE growth_settings ADD COLUMN receptionist_allowed_origins TEXT NOT NULL DEFAULT '';
