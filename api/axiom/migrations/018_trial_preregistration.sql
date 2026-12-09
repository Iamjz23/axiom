-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- M6.1: a live trial freezes what it compares and what would stop it before it
-- starts. These fields are required for a live trial and optional for a
-- rehearsal, so a synthetic example can still be opened and amended.
ALTER TABLE trials ADD COLUMN threshold TEXT;
ALTER TABLE trials ADD COLUMN baseline TEXT;
ALTER TABLE trials ADD COLUMN comparison_method TEXT;
ALTER TABLE trials ADD COLUMN schedule TEXT;
ALTER TABLE trials ADD COLUMN data_custodian TEXT;
ALTER TABLE trials ADD COLUMN shifted_burden TEXT;
