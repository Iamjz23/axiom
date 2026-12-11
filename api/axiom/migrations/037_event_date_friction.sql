-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Schema 37 (W8f1), part 1 of 2. UX-12: a commercial artifact states the day its event happened
-- (`occurred_on`), apart from the moment the record was entered. An invoice, a
-- payment or a refund must state it; any other record may. Rows written before
-- this migration keep NULL: the cash report lists them as "event date unknown"
-- and never assigns them the month they were entered.
ALTER TABLE commercial_artifacts ADD COLUMN occurred_on TEXT
  CHECK (occurred_on IS NULL
    OR (length(occurred_on) = 10
        AND occurred_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'));

CREATE TRIGGER commercial_artifacts_event_date BEFORE INSERT ON commercial_artifacts
WHEN NEW.kind IN ('invoice', 'cash_receipt', 'refund') AND NEW.occurred_on IS NULL
BEGIN
  SELECT RAISE(ABORT, 'an invoice, payment or refund states the date its event happened');
END;

-- D-72 friction step 1 (W8f1): where the cost lands, an observed denominator, and the buyer or
-- incident repeated mentions link to so they are not counted as independent demand. All are
-- optional: a record written before schema 37 keeps NULL and the packet lists what it lacks.
ALTER TABLE friction_records ADD COLUMN cost_category TEXT CHECK ( cost_category IS NULL OR cost_category IN (
    'avoidable_rework', 'waiting', 'unserved_demand', 'compliance_hold',
    'discretionary_preference'));
ALTER TABLE friction_records ADD COLUMN observed_numerator INTEGER CHECK (observed_numerator IS NULL OR observed_numerator >= 0);
ALTER TABLE friction_records ADD COLUMN observed_denominator INTEGER CHECK (observed_denominator IS NULL OR observed_denominator >= 1);
ALTER TABLE friction_records ADD COLUMN observed_period TEXT CHECK (observed_period IS NULL OR length(trim(observed_period)) > 0);
ALTER TABLE friction_records ADD COLUMN incident_ref TEXT CHECK (incident_ref IS NULL OR length(trim(incident_ref)) > 0);
ALTER TABLE friction_records ADD COLUMN incident_kind TEXT CHECK (incident_kind IS NULL OR incident_kind IN ('buyer', 'incident'));

CREATE TRIGGER friction_records_denominator BEFORE INSERT ON friction_records
WHEN (NEW.observed_numerator IS NULL) <> (NEW.observed_denominator IS NULL)
  OR (NEW.observed_numerator IS NULL) <> (NEW.observed_period IS NULL)
  OR (NEW.observed_numerator > NEW.observed_denominator)
BEGIN
  SELECT RAISE(ABORT, 'an observed denominator names numerator, denominator and period together, and the numerator cannot exceed it');
END;
