-- Aqtively CRM — Carrier Match step 1: richer carrier guide and chosen carrier on the lead.
-- age_bands: JSON array of { min_age, max_age, max_coverage } lower top coverage for an age range.
-- build_chart: JSON array of { height_in, max_weight } top weight in pounds for one height.
-- source_checked_at: the day the agency last checked the carrier guide (YYYY-MM-DD).
-- eapp_url: link to the carrier e-application page.
-- leads.chosen_carrier_*: the carrier the agent chose for this lead (a snapshot, so it stays if the carrier is deleted).

ALTER TABLE carriers ADD COLUMN age_bands TEXT NOT NULL DEFAULT '[]';
ALTER TABLE carriers ADD COLUMN build_chart TEXT NOT NULL DEFAULT '[]';
ALTER TABLE carriers ADD COLUMN source_checked_at TEXT;
ALTER TABLE carriers ADD COLUMN eapp_url TEXT;

ALTER TABLE leads ADD COLUMN chosen_carrier_id TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_name TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_plan TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_underwriting TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_eapp_url TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_at TEXT;
ALTER TABLE leads ADD COLUMN chosen_carrier_by TEXT;
