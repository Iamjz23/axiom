-- Run by db.initialize inside one transaction together with its user_version
-- bump; this file carries no BEGIN, COMMIT or PRAGMA user_version of its own.
-- Forward migration from schema 8 to schema 9: claim dependencies.
--
-- Handbook section 4: "claim_dependencies | Project, claim or calculation ID,
-- typed parent reference, field path, reviewed scope, permission | At acceptance
-- or explicit human attachment." Handbook section 5: "A practical first
-- implementation can represent a calculation as a derived fact with parent IDs
-- ... For outward use, traverse the dependency graph; permission withdrawal must
-- affect derived outputs and cached selections. An unknown parent blocks outward
-- release of that fact."
--
-- The row is (child fact) <- (parent record). Scope and permission are copied at
-- attachment time because the review that made the claim is itself evidence:
-- re-deciding sharing later is a new row, not an edit of an old one.

CREATE TABLE claim_dependencies (
  id TEXT PRIMARY KEY,
  blueprint_id TEXT NOT NULL REFERENCES blueprints(id) ON DELETE CASCADE,
  branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
  -- The dependent fact: a card field or a derived calculation.
  child_kind TEXT NOT NULL CHECK (child_kind IN ('field','calculation','document','selection')),
  child_id TEXT NOT NULL,
  -- '' means the whole child; otherwise the exact field path inside it.
  child_path TEXT NOT NULL DEFAULT '',
  -- The typed parent: an observation, a source span, another field, a calculation.
  parent_kind TEXT NOT NULL CHECK (parent_kind IN ('field_log','source','source_span','field','calculation')),
  parent_id TEXT NOT NULL,
  parent_field TEXT,
  -- The review that accepted this link, beside the permission it was made under.
  reviewed_scope TEXT NOT NULL CHECK (reviewed_scope IN ('private','shareable','unknown')),
  permission TEXT NOT NULL CHECK (permission IN ('private','shareable','unknown')),
  reviewer TEXT,
  reviewed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  note TEXT NOT NULL DEFAULT ''
) STRICT;

CREATE INDEX claim_dependencies_by_child ON claim_dependencies(blueprint_id, child_kind, child_id);
CREATE INDEX claim_dependencies_by_parent ON claim_dependencies(parent_kind, parent_id);

-- A dependency can be attached once per (child, path, parent) and not twice.
CREATE UNIQUE INDEX claim_dependencies_unique
  ON claim_dependencies(child_kind, child_id, child_path, parent_kind, parent_id);
