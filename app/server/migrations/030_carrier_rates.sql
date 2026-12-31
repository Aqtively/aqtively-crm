-- Aqtively CRM — Carrier Match step 2: rate tables in the carrier guide.
-- rates: JSON array of { product, age_min, age_max, gender, tobacco, face_amount, monthly_premium }.
-- Each row is one contracted monthly premium for a product, age range, gender, tobacco class and face amount.

ALTER TABLE carriers ADD COLUMN rates TEXT NOT NULL DEFAULT '[]';
