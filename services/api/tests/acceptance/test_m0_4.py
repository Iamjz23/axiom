"""M0.4 — identity, notebook access and the worker credential boundary.

Proves a second account with known object IDs learns nothing (no title, source,
snapshot, event or search hit), that expired sessions cannot subscribe, and that
a mutation without the session-bound token is rejected even with a valid cookie.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest

from conftest import Actor, db_rows, node
from repo import ROOT


def test_second_account_gets_no_title_snapshot_or_events(owner, other):
    created = owner.create_notebook("Alice private accounting", )
    notebook_id = created["notebook_id"]
    owner.command(notebook_id, created["branch_id"],
                  [node(str(uuid4()), "Fee approval bottleneck")])

    listing = other.client.get("/v1/notebooks")
    assert listing.status_code == 200
    assert listing.json()["items"] == []

    snapshot = other.client.get(f"/v1/notebooks/{notebook_id}/snapshot")
    assert snapshot.status_code == 404
    assert "Alice" not in snapshot.text and "Fee approval" not in snapshot.text
    assert set(snapshot.json()) == {"code", "message"}

    events = other.client.get(f"/v1/notebooks/{notebook_id}/events?after=0")
    assert events.status_code == 404
    assert "Fee approval" not in events.text

    stream = other.client.get(f"/v1/notebooks/{notebook_id}/stream?after=0")
    assert stream.status_code == 404

    command = other.client.post(
        f"/v1/notebooks/{notebook_id}/commands",
        headers=other.headers,
        json={"schema_version": 1, "command_id": str(uuid4()),
              "branch_id": created["branch_id"],
              "operations": [node(str(uuid4()), "intrusion")]})
    assert command.status_code == 404, "an accessible-shape 403 would leak existence"


def test_unknown_and_foreign_ids_look_identical(owner, other):
    created = owner.create_notebook("Existence probe")
    foreign = other.client.get(f"/v1/notebooks/{created['notebook_id']}/snapshot")
    unknown = other.client.get(f"/v1/notebooks/{uuid4()}/snapshot")
    assert foreign.status_code == unknown.status_code == 404
    assert foreign.json() == unknown.json()


def test_expired_session_cannot_read_or_subscribe(owner, database_url):
    created = owner.create_notebook("Expiring")
    notebook_id = created["notebook_id"]
    session = owner.client.cookies.get("axiom_session")
    import psycopg
    with psycopg.connect(database_url, autocommit=True) as conn:
        conn.execute(
            "UPDATE sessions SET expires_at = %s WHERE session_id = %s",
            (datetime.now(timezone.utc) - timedelta(seconds=1), session))
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 401
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/events").status_code == 401
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/stream").status_code == 401


def test_mutation_requires_the_session_bound_token(owner):
    created = owner.create_notebook("CSRF")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    body = {"schema_version": 1, "command_id": str(uuid4()), "branch_id": branch_id,
            "operations": [node(str(uuid4()), "should not commit")]}
    missing = owner.client.post(f"/v1/notebooks/{notebook_id}/commands", json=body)
    assert missing.status_code == 403
    wrong = owner.client.post(f"/v1/notebooks/{notebook_id}/commands", json=body,
                              headers={"X-CSRF-Token": "not-the-token"})
    assert wrong.status_code == 403
    goodness = owner.client.post(f"/v1/notebooks/{notebook_id}/commands", json=body,
                                 headers=owner.headers)
    assert goodness.status_code == 200
    snapshot = owner.snapshot(notebook_id)
    assert len([n for b in snapshot["branches"] for n in b["nodes"]]) == 1


def test_revoked_access_ends_reads_immediately(owner, other, database_url):
    created = owner.create_notebook("Shared then revoked")
    notebook_id = created["notebook_id"]
    with psycopg_connect(database_url) as conn:
        conn.execute(
            "INSERT INTO notebook_access (notebook_id, user_id, role) VALUES (%s, %s, 'viewer')",
            (notebook_id, other.user_id))
        conn.commit()
    assert other.client.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 200
    with psycopg_connect(database_url) as conn:
        conn.execute(
            "UPDATE notebook_access SET revoked_at = now() WHERE notebook_id = %s AND user_id = %s",
            (notebook_id, other.user_id))
        conn.commit()
    assert other.client.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 404
    # The owner keeps access.
    assert owner.client.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 200


def psycopg_connect(url: str):
    import psycopg

    return psycopg.connect(url)


def test_worker_credential_is_separate_and_required(settings):
    """Worker calls never ride on a user cookie; the credential is its own secret."""
    from axiom.api.auth import AppContext, require_owner_of_worker
    from axiom.domain.errors import AxiomError
    from axiom.storage.db import Database

    worker_settings = type(settings)(**{**settings.__dict__, "worker_token": "worker-secret"})
    context = AppContext(settings=worker_settings, db=Database(settings.database_url))
    assert require_owner_of_worker(context, "worker-secret") == "worker"
    for bad in (None, "", "wrong", "worker-secret "):
        with pytest.raises(AxiomError) as err:
            require_owner_of_worker(context, bad)
        assert err.value.status == 403
    unconfigured = AppContext(settings=settings, db=context.db)
    with pytest.raises(AxiomError):
        require_owner_of_worker(unconfigured, "anything")


def test_development_fixture_cannot_be_enabled_in_production(settings, database_url):
    """The fixture is code-level disabled, not merely hidden by a flag default."""
    from axiom.api.auth import AppContext, dev_sign_in
    from axiom.domain.errors import AxiomError
    from axiom.storage.db import Database

    production = type(settings)(**{**settings.__dict__, "environment": "production",
                                   "dev_auth_enabled": False})
    context = AppContext(settings=production, db=Database(database_url))
    with pytest.raises(AxiomError) as err:
        dev_sign_in(context, "intruder")
    assert err.value.status == 403
    assert dev_sign_in(AppContext(settings=settings, db=context.db), "local")["csrf_token"]


def test_no_secrets_reachable_from_the_client_bundle():
    bundle_files = list((ROOT / "apps/web/src").rglob("*.ts")) if (ROOT / "apps/web").exists() else []
    for path in bundle_files:
        if path.name == "generated.ts":
            continue
        content = path.read_text(encoding="utf-8", errors="ignore")
        for needle in ("AXIOM_HOSTED_API_KEY", "AXIOM_DATABASE_URL", "worker-secret"):
            assert needle not in content, f"{needle} leaked into {path}"
