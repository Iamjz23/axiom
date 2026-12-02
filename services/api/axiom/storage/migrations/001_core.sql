-- 001_core.sql — the authority for notebook state.
--
-- One sequence per notebook; every semantic row carries the commit that made
-- it visible so snapshots can be cut at any committed sequence and forks can
-- be materialised at a historical boundary.

CREATE TABLE IF NOT EXISTS users (
    user_id      uuid PRIMARY KEY,
    handle       text NOT NULL UNIQUE,
    display_name text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
    session_id  uuid PRIMARY KEY,
    user_id     uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    csrf_token  text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    expires_at  timestamptz NOT NULL,
    revoked_at  timestamptz
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id, expires_at);

CREATE TABLE IF NOT EXISTS notebooks (
    notebook_id    uuid PRIMARY KEY,
    owner_id       uuid NOT NULL REFERENCES users(user_id),
    title          text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 240),
    head_seq       bigint NOT NULL DEFAULT 0 CHECK (head_seq >= 0),
    deletion_state text NOT NULL DEFAULT 'active'
                   CHECK (deletion_state IN ('active', 'deleting', 'deleted')),
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notebooks_owner_idx ON notebooks (owner_id, updated_at DESC, notebook_id);

CREATE TABLE IF NOT EXISTS notebook_access (
    notebook_id uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    user_id     uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    role        text NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    granted_at  timestamptz NOT NULL DEFAULT now(),
    revoked_at  timestamptz,
    PRIMARY KEY (notebook_id, user_id)
);
CREATE INDEX IF NOT EXISTS notebook_access_user_idx
    ON notebook_access (user_id, revoked_at, notebook_id);

CREATE TABLE IF NOT EXISTS branches (
    notebook_id      uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    branch_id        uuid NOT NULL,
    parent_branch_id uuid,
    fork_seq         bigint,
    name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 160),
    created_seq      bigint NOT NULL CHECK (created_seq >= 1),
    created_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, branch_id),
    FOREIGN KEY (notebook_id, parent_branch_id)
        REFERENCES branches (notebook_id, branch_id),
    CHECK ((parent_branch_id IS NULL) = (fork_seq IS NULL)),
    CHECK (fork_seq IS NULL OR fork_seq >= 0)
);

CREATE TABLE IF NOT EXISTS devices (
    user_id    uuid NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    device_id  uuid NOT NULL,
    label      text NOT NULL DEFAULT 'device',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS object_heads (
    notebook_id   uuid NOT NULL,
    branch_id     uuid NOT NULL,
    object_id     uuid NOT NULL,
    object_kind   text NOT NULL CHECK (object_kind IN ('node', 'edge', 'proposal')),
    head_revision integer NOT NULL CHECK (head_revision >= 1),
    tombstoned    boolean NOT NULL DEFAULT false,
    parent_id     uuid,
    outline_order integer,
    updated_seq   bigint NOT NULL CHECK (updated_seq >= 1),
    PRIMARY KEY (notebook_id, branch_id, object_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS object_heads_outline_idx
    ON object_heads (notebook_id, branch_id, parent_id, outline_order);

CREATE TABLE IF NOT EXISTS object_versions (
    notebook_id      uuid NOT NULL,
    branch_id        uuid NOT NULL,
    object_id        uuid NOT NULL,
    revision         integer NOT NULL CHECK (revision >= 1),
    object_kind      text NOT NULL CHECK (object_kind IN ('node', 'edge', 'proposal')),
    data             jsonb NOT NULL,
    epistemic_status text,
    actor_id         uuid NOT NULL,
    actor_kind       text NOT NULL CHECK (actor_kind IN ('owner', 'worker', 'system')),
    origin           text NOT NULL DEFAULT 'human',
    reason           text,
    command_id       uuid NOT NULL,
    run_id           uuid,
    committed_seq    bigint NOT NULL CHECK (committed_seq >= 1),
    recorded_at      timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, branch_id, object_id, revision)
);
CREATE INDEX IF NOT EXISTS object_versions_seq_idx
    ON object_versions (notebook_id, branch_id, committed_seq);

CREATE TABLE IF NOT EXISTS layouts (
    notebook_id uuid NOT NULL,
    branch_id   uuid NOT NULL,
    user_id     uuid NOT NULL,
    device_id   uuid NOT NULL,
    view_id     uuid NOT NULL,
    node_id     uuid NOT NULL,
    x           double precision NOT NULL,
    y           double precision NOT NULL,
    pinned      boolean NOT NULL DEFAULT false,
    revision    integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
    updated_seq bigint NOT NULL CHECK (updated_seq >= 1),
    PRIMARY KEY (notebook_id, branch_id, user_id, device_id, view_id, node_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE,
    FOREIGN KEY (notebook_id, branch_id, node_id)
        REFERENCES object_heads (notebook_id, branch_id, object_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS commands (
    notebook_id  uuid NOT NULL,
    actor_id     uuid NOT NULL,
    command_id   uuid NOT NULL,
    branch_id    uuid NOT NULL,
    payload_hash text NOT NULL,
    receipt      jsonb NOT NULL,
    affected     jsonb NOT NULL,
    inverse      jsonb,
    undone_by    uuid,
    committed_seq bigint NOT NULL CHECK (committed_seq >= 1),
    created_at   timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, actor_id, command_id),
    FOREIGN KEY (notebook_id, branch_id)
        REFERENCES branches (notebook_id, branch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notebook_events (
    notebook_id    uuid NOT NULL REFERENCES notebooks(notebook_id) ON DELETE CASCADE,
    seq            bigint NOT NULL CHECK (seq >= 1),
    branch_id      uuid NOT NULL,
    actor_id       uuid NOT NULL,
    actor_kind     text NOT NULL CHECK (actor_kind IN ('owner', 'worker', 'system')),
    command_id     uuid,
    run_id         uuid,
    event_kind     text NOT NULL
                   CHECK (event_kind IN ('notebook_created', 'command_committed', 'run_updated')),
    schema_version integer NOT NULL DEFAULT 1,
    changes        jsonb NOT NULL,
    recorded_at    timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (notebook_id, seq)
);

CREATE TABLE IF NOT EXISTS outbox (
    outbox_id    uuid PRIMARY KEY,
    notebook_id  uuid NOT NULL,
    seq          bigint NOT NULL,
    published_at timestamptz,
    attempts     integer NOT NULL DEFAULT 0,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (notebook_id, seq),
    FOREIGN KEY (notebook_id, seq)
        REFERENCES notebook_events (notebook_id, seq) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS outbox_pending_idx ON outbox (created_at) WHERE published_at IS NULL;
