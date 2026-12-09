-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 9 to schema 10: the trial's control fields.
--
-- Handbook section 8: "If the operator chooses a live trial, agree on who can
-- approve it, who can stop it, the period, exception handling, success measure
-- and rollback." The trial record carried the question and the prediction but
-- not one of those six, so a live trial could not say who was allowed to end it.
--
-- Every column is nullable: an existing trial keeps its rows and simply has no
-- recorded control, which the panel reports as missing rather than inventing.

ALTER TABLE trials ADD COLUMN approver TEXT;
ALTER TABLE trials ADD COLUMN stopper TEXT;
ALTER TABLE trials ADD COLUMN period TEXT;
ALTER TABLE trials ADD COLUMN exception_handling TEXT;
ALTER TABLE trials ADD COLUMN rollback TEXT;
