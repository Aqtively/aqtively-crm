-- Aqtively CRM — simple one-key social publishing through Ayrshare.
-- The key is stored per agency and never returned to the browser.
ALTER TABLE growth_settings ADD COLUMN ayrshare_api_key TEXT;
