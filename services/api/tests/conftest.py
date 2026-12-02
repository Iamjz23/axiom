"""Shared test harness: one fresh database per suite, real PostgreSQL.

`tests/acceptance/conftest.py` re-exports these fixtures. A substitute store is
never used for locking, permission or replay certification.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from axiom.api.app import create_app
from axiom.config import Settings
from axiom.storage.db import Database, run_migrations

ADMIN_URL = os.environ.get("AXIOM_ADMIN_URL", "postgresql://postgres@127.0.0.1:55432/postgres")
from repo import ROOT  # noqa: E402


def _ensure_server() -> None:
    try:
        with psycopg.connect(ADMIN_URL, connect_timeout=3):
            return
    except Exception:
        pass
    # Start the pinned local cluster the same way the CLI does.
    script = ROOT / "infra" / "scripts" / "pg.sh"
    if script.exists():
        subprocess.run(["bash", str(script), "start"], check=False)
        for _ in range(20):
            try:
                with psycopg.connect(ADMIN_URL, connect_timeout=2):
                    return
            except Exception:
                time.sleep(0.5)
    raise RuntimeError(
        "PostgreSQL is not reachable at " + ADMIN_URL +
        " — start it with `bash infra/scripts/pg.sh start`"
    )


@pytest.fixture(scope="session")
def admin_url() -> str:
    _ensure_server()
    return ADMIN_URL


@pytest.fixture()
def database_url(admin_url: str) -> str:
    name = f"axiom_test_{uuid4().hex[:12]}"
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    prefix = admin_url.rpartition("/")[0]
    url = f"{prefix}/{name}"
    db = Database(url, min_size=1, max_size=4)
    db.open()
    with db.transaction() as conn:
        run_migrations(conn)
    db.close()
    yield url
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
        conn.execute(f'DROP DATABASE IF EXISTS "{name}"')


@pytest.fixture()
def settings(database_url: str, tmp_path: Path) -> Settings:
    return Settings.from_env({
        "AXIOM_DATABASE_URL": database_url,
        "AXIOM_BLOB_ROOT": str(tmp_path / "blobs"),
        "AXIOM_PROVIDER_MODE": "replay",
        "AXIOM_ENV": "test",
        "AXIOM_SESSION_TTL_SECONDS": "3600",
        "AXIOM_DEV_AUTH": "1",
        "AXIOM_REPLAY_SPEED": "0",
    })


@pytest.fixture()
def app(settings: Settings):
    application = create_app(settings)
    application.state.context.db.open()
    yield application
    application.state.context.db.close()


class Actor:
    """A signed-in owner with its own cookie jar and CSRF token."""

    def __init__(self, app, handle: str):
        self.client = TestClient(app)
        self.handle = handle
        response = self.client.post("/v1/dev/session", json={"handle": handle})
        assert response.status_code == 200, response.text
        payload = response.json()
        self.user_id = payload["user"]["user_id"]
        self.csrf = payload["csrf_token"]
        self.headers = {"X-CSRF-Token": self.csrf}

    def create_notebook(self, title: str, notebook_id: str | None = None) -> dict:
        body = {"schema_version": 1, "notebook_id": notebook_id or str(uuid4()),
                "title": title}
        response = self.client.post("/v1/notebooks", json=body, headers=self.headers)
        assert response.status_code in (200, 201), response.text
        return response.json()

    def snapshot(self, notebook_id: str) -> dict:
        response = self.client.get(f"/v1/notebooks/{notebook_id}/snapshot")
        assert response.status_code == 200, response.text
        return response.json()

    def command(self, notebook_id: str, branch_id: str, operations: list[dict],
                command_id: str | None = None) -> tuple[int, dict]:
        body = {"schema_version": 1, "command_id": command_id or str(uuid4()),
                "branch_id": branch_id, "operations": operations}
        response = self.client.post(f"/v1/notebooks/{notebook_id}/commands",
                                    json=body, headers=self.headers)
        return response.status_code, response.json()


@pytest.fixture()
def owner(app) -> Actor:
    return Actor(app, "alice")


@pytest.fixture()
def other(app) -> Actor:
    return Actor(app, "bob")


@pytest.fixture()
def client(app):
    return TestClient(app)


def node(node_id: str, title: str, *, node_type: str = "concept",
         status: str = "unknown", body: str = "") -> dict:
    return {"kind": "create_node", "node_id": node_id, "node_type": node_type,
            "title": title, "body": body, "epistemic_status": status}


def db_rows(url: str, sql: str, params: tuple = ()) -> list[dict]:
    with psycopg.connect(url, row_factory=dict_row) as conn:
        return conn.execute(sql, params).fetchall()
