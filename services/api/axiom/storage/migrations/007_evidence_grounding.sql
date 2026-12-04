-- 007_evidence_grounding.sql — grounding a claim: mirrors, epistemic kind, protection.
--
-- Three facts M4.3 needs and 003/006 could not express.
--
-- 1. LINEAGE. `UNIQUE (notebook_id, digest)` collapses *identical bytes* onto one
--    revision, so two outlets that republish one wire story usually arrive as two
--    different revisions with two different bodies (a reflowed line, a different
--    byline wrapper) and therefore as two citations that look independent. They are
--    not: they are one piece of evidence. Two durable facts are recorded here, both
--    written once at ingest and compared as stored values later — never re-guessed
--    by string similarity at read time:
--
--      * `story_fingerprint` — sha256 over the body with whitespace collapsed and
--        case folded. Two captures of the same sentence reflowed by a different CMS
--        share it while their byte digests differ, which is exactly the case the
--        digest cannot see.
--      * `origin_key` — host + path of the origin URL, lowercased, with a leading
--        `www.` and any query/fragment dropped. `https://example.com/a` and
--        `http://www.example.com/a?utm_source=x` are one address, not two.
--
--    A harvester that *knows* it followed a syndication link can say so outright:
--    `mirror_of_source_id` + `mirror_of_revision`. That is a declaration, not an
--    inference, and it is checked for existence and ordering like any other fact.
--
-- 2. EPISTEMIC KIND. `claim_evidence` recorded which passage a claim leans on but
--    not *what kind of statement* that passage is. "A source reports X" and "we
--    checked X ourselves" are different claims about the world, and rendering the
--    first as the second is the exact dishonesty this ticket exists to prevent.
--    `observation_kind` records which one a link is, and `local_check` is the
--    record of the local check: a `verified_local` link without one is refused by
--    the database, so a caller cannot promote a reported assertion by typing a word.
--
-- 3. PROTECTION. Nothing in the schema could say "this note is local-only". A
--    `protected_notes` row is that fact: the note stays in the graph and in the
--    local notebook, but its body never leaves the deployment by export.
--
-- Forward-only and idempotent. The backfill is ASCII-equivalent to the Python
-- definition in `research/sources.py` (`story_fingerprint`); Python is authoritative
-- from here on, because PostgreSQL's `lower()` follows the database collation while
-- Python's follows Unicode. Every existing capture is ASCII, so the two agree today,
-- and a row written after this migration is never recomputed by SQL at all.

ALTER TABLE source_versions
    ADD COLUMN IF NOT EXISTS story_fingerprint text,
    ADD COLUMN IF NOT EXISTS origin_key text,
    ADD COLUMN IF NOT EXISTS mirror_of_source_id uuid,
    ADD COLUMN IF NOT EXISTS mirror_of_revision integer;

UPDATE source_versions
   SET story_fingerprint = encode(
           sha256(convert_to(lower(btrim(regexp_replace(body, '\s+', ' ', 'g'))), 'UTF8')),
           'hex')
 WHERE story_fingerprint IS NULL AND body IS NOT NULL;

-- Host + path only: a scheme, a `www.` prefix, a tracking query and a trailing
-- slash all address the same page.
UPDATE source_versions
   SET origin_key = rtrim(
           lower(
             regexp_replace(
               regexp_replace(
                 regexp_replace(origin, '^[A-Za-z][A-Za-z0-9+.-]*://', ''),
                 '[?#].*$', ''),
               '^www\.', '')),
           '/')
 WHERE origin_key IS NULL
   AND origin ~* '^https?://';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'source_versions_fingerprint_shape') THEN
        ALTER TABLE source_versions
            ADD CONSTRAINT source_versions_fingerprint_shape
                CHECK (story_fingerprint IS NULL
                       OR story_fingerprint ~ '^[0-9a-f]{64}$'),
            -- A mirror names a *specific* revision of another source, and it is a
            -- later fact about that revision: a mirror never precedes its origin.
            ADD CONSTRAINT source_versions_mirror_pair
                CHECK ((mirror_of_source_id IS NULL) = (mirror_of_revision IS NULL)),
            ADD CONSTRAINT source_versions_mirror_not_self
                CHECK (mirror_of_source_id IS NULL OR mirror_of_source_id <> source_id),
            ADD CONSTRAINT source_versions_mirror_fkey
                FOREIGN KEY (notebook_id, mirror_of_source_id, mirror_of_revision)
                REFERENCES source_versions (notebook_id, source_id, source_revision)
                DEFERRABLE INITIALLY DEFERRED;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS source_versions_story_idx
    ON source_versions (notebook_id, story_fingerprint);
CREATE INDEX IF NOT EXISTS source_versions_origin_idx
    ON source_versions (notebook_id, origin_key, source_id);

ALTER TABLE claim_evidence
    ADD COLUMN IF NOT EXISTS observation_kind text NOT NULL DEFAULT 'reported',
    ADD COLUMN IF NOT EXISTS local_check jsonb;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conname = 'claim_evidence_observation_kind_allowed') THEN
        ALTER TABLE claim_evidence
            ADD CONSTRAINT claim_evidence_observation_kind_allowed
                CHECK (observation_kind IN ('reported', 'verified_local')),
            -- The epistemic core, as a constraint: a local observation is not a
            -- thing you assert, it is a thing you did. Without the record of the
            -- check there is nothing to distinguish it from a report.
            ADD CONSTRAINT claim_evidence_verified_local_has_check
                CHECK (observation_kind <> 'verified_local'
                       OR (local_check IS NOT NULL
                           AND local_check ? 'method'
                           AND local_check ? 'checked_at'
                           AND local_check ? 'result')),
            -- A reported link carries no local check: keeping one there would let a
            -- reader mistake a report's provenance for our own inspection.
            ADD CONSTRAINT claim_evidence_reported_has_no_check
                CHECK (observation_kind <> 'reported' OR local_check IS NULL);
    END IF;
END
$$;

-- A protected note is local-only: it stays readable here and is withheld from
-- every export. Protection is its own table because it is a fact about a note,
-- not a field a client may set on any patch (the frozen node contract has no such
-- field, and inventing one would change the wire shape for everyone).
CREATE TABLE IF NOT EXISTS protected_notes (
    notebook_id uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    node_id     uuid NOT NULL,
    reason      text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, node_id)
);
