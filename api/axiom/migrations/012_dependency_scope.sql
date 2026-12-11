-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 11 to schema 12: scope the dependency index.
--
-- The unique index omitted blueprint_id, so two projects that each attached
-- their own "demand" card to their own source collided: the second answered 409
-- "already attached to this fact" for a row it had never seen. Handbook 4:
-- "Use composite foreign keys or equivalent scoped checks for every
-- project-owned link."
--
-- The table is rebuilt rather than re-indexed because SQLite cannot drop a
-- named index inside the same transaction as the ALTER in every version; a
-- straight DROP/CREATE of the index is enough here, since no column changes.

DROP INDEX IF EXISTS claim_dependencies_unique;

CREATE UNIQUE INDEX claim_dependencies_unique
  ON claim_dependencies(blueprint_id, child_kind, child_id, child_path, parent_kind, parent_id);
