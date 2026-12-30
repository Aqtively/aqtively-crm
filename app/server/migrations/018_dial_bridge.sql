-- Click-to-call from the CRM through Twilio (rings the user's iPhone first,
-- then connects the lead). Each user can save their own iPhone number.
ALTER TABLE users ADD COLUMN dial_phone TEXT;
