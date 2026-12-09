-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- DATA-1: an event records the disposition of the row it came from, and what
-- its amounts may be used for. A row quarantined for a bad amount can still be
-- an admissible observation (purpose 'trace_only', amounts_usable 0).

ALTER TABLE case_events ADD COLUMN disposition TEXT NOT NULL DEFAULT 'eligible'
  CHECK (disposition IN ('eligible', 'cancellation', 'quarantined', 'excluded'));
ALTER TABLE case_events ADD COLUMN purpose TEXT NOT NULL DEFAULT 'trace'
  CHECK (purpose IN ('trace', 'trace_only'));
ALTER TABLE case_events ADD COLUMN amounts_usable INTEGER NOT NULL DEFAULT 1
  CHECK (amounts_usable IN (0, 1));
