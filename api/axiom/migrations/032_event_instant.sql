-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- R6-2: `case_events.recorded_at` is the raw timestamp cell, so ordering by it as
-- text put `10/02/2026` before `9/03/2026`, while the `ordering` flag was decided
-- from the PARSED instants. The normalized UTC instant (whole microseconds since
-- the epoch) is stored beside it, and every ordering reads that. Events written
-- before this column stay NULL: SQL cannot re-parse a strptime format, so the
-- reader recomputes their instant from the raw cell and the mapping stored on the
-- import (`imports.mapping_json`), exactly as the importer did.
ALTER TABLE case_events ADD COLUMN recorded_instant INTEGER;
