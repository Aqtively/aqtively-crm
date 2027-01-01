-- Aqtively CRM — free social publishing through a self-hosted Postiz server.
-- The API key is stored per agency and never returned to the browser.
ALTER TABLE growth_settings ADD COLUMN postiz_api_key TEXT;
ALTER TABLE growth_settings ADD COLUMN postiz_url TEXT;
