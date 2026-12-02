-- 003_sources.sql — versioned sources, exact passage anchors, evidence links.
--
-- A source identity is separate from its immutable versions. A passage is a
-- locator inside one version, and a claim links to an exact passage with a
-- stance. Deletion and rights changes apply to originals, passages, exports and
-- derived search data (§"Organize material without losing its meaning").

CREATE TABLE IF NOT EXISTS sources (
    notebook_id uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    source_id   uuid NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz,
    PRIMARY KEY (notebook_id, source_id)
);

CREATE TABLE IF NOT EXISTS source_versions (
    notebook_id    uuid NOT NULL,
    source_id      uuid NOT NULL,
    source_revision integer NOT NULL CHECK (source_revision >= 1),
    title          text NOT NULL,
    origin         text NOT NULL,
    author         text,
    digest         text NOT NULL,
    rights         text NOT NULL
                   CHECK (rights IN ('permitted_synthetic', 'permitted_original',
                                     'permitted_reference', 'restricted')),
    jurisdiction   text,
    scope          jsonb NOT NULL DEFAULT '{}'::jsonb,
    blob_key       text,
    body           text,
    synthetic      boolean NOT NULL DEFAULT false,
    published_at   timestamptz,
    captured_at    timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz,
    PRIMARY KEY (notebook_id, source_id, source_revision),
    FOREIGN KEY (notebook_id, source_id) REFERENCES sources(notebook_id, source_id)
        ON DELETE CASCADE,
    UNIQUE (notebook_id, digest)
);

CREATE TABLE IF NOT EXISTS passages (
    notebook_id    uuid NOT NULL,
    passage_id     uuid NOT NULL,
    source_id      uuid NOT NULL,
    source_revision integer NOT NULL,
    locator        jsonb NOT NULL,
    char_start     integer NOT NULL CHECK (char_start >= 0),
    char_end       integer NOT NULL CHECK (char_end > char_start),
    body           text NOT NULL,
    search_text    text NOT NULL,
    search_vector  tsvector,
    deleted_at     timestamptz,
    PRIMARY KEY (notebook_id, passage_id),
    FOREIGN KEY (notebook_id, source_id, source_revision)
        REFERENCES source_versions (notebook_id, source_id, source_revision)
        ON DELETE CASCADE,
    UNIQUE (notebook_id, source_id, source_revision, char_start, char_end)
);
CREATE INDEX IF NOT EXISTS passages_source_idx
    ON passages (notebook_id, source_id, source_revision);
CREATE INDEX IF NOT EXISTS passages_search_idx
    ON passages USING gin (search_vector);

CREATE TABLE IF NOT EXISTS claim_evidence (
    notebook_id    uuid NOT NULL,
    branch_id      uuid NOT NULL,
    claim_id       uuid NOT NULL,
    claim_revision integer NOT NULL CHECK (claim_revision >= 1),
    passage_id     uuid NOT NULL,
    stance         text NOT NULL CHECK (stance IN ('supports', 'contradicts', 'context')),
    rationale      text,
    verified_by    uuid,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, branch_id, claim_id, claim_revision, passage_id, stance),
    FOREIGN KEY (notebook_id, passage_id)
        REFERENCES passages (notebook_id, passage_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS source_aliases (
    notebook_id uuid NOT NULL,
    source_id   uuid NOT NULL,
    alias_key   text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, alias_key),
    FOREIGN KEY (notebook_id, source_id) REFERENCES sources(notebook_id, source_id)
        ON DELETE CASCADE
);

-- Never search a synthetic fixture's text as if it were an observation of a
-- target customer; the workspace scope lives on every passage.
CREATE OR REPLACE FUNCTION passages_search_text() RETURNS trigger AS $$
BEGIN
    NEW.search_vector := to_tsvector('english', coalesce(NEW.search_text, ''));
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS passages_search_update ON passages;
CREATE TRIGGER passages_search_update
    BEFORE INSERT OR UPDATE OF search_text ON passages
    FOR EACH ROW EXECUTE FUNCTION passages_search_text();
