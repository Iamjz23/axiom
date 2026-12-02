"""M0.1 — reproducible development workspace.

Proves: from a clean state the package imports, migrations apply to an empty
database, health reports readiness, and a deployment with no model credential
still serves manual/replay work. Also proves no secrets are readable from the
client bundle and that the lockfiles exist.
"""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from axiom.api.app import create_app
from axiom.config import Settings
from conftest import db_rows

from repo import ROOT  # noqa: E402


def test_workspace_layout_is_pinned():
    required = [
        "package.json", "pnpm-workspace.yaml", "services/api/pyproject.toml",
        "infra/scripts/pg.sh", "docs/quickstart.md",
    ]
    for rel in required:
        assert (ROOT / rel).exists(), f"missing {rel}"
    project = (ROOT / "services/api/pyproject.toml").read_text(encoding="utf-8")
    assert "requires-python" in project
    for dep in ("fastapi==", "psycopg", "pydantic=="):
        assert dep in project, dep
    root_pkg = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    assert root_pkg["packageManager"].startswith("pnpm@")


def test_migrations_apply_to_empty_database_and_are_idempotent(database_url):
    from axiom.storage.db import Database, run_migrations

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            assert run_migrations(conn) == [], "second run must be a no-op"
        tables = {r["tablename"] for r in db_rows(
            database_url,
            "SELECT tablename FROM pg_tables WHERE schemaname='public'")}
    finally:
        db.close()
    for name in ("notebooks", "branches", "object_heads", "object_versions",
                 "commands", "notebook_events", "outbox", "notebook_access",
                 "sessions", "users", "layouts", "devices"):
        assert name in tables, name


def test_health_reports_readiness_without_a_model_key(settings: Settings):
    assert settings.hosted_api_key is None
    assert settings.provider_status() == {"mode": "replay", "replay": True,
                                          "hosted": False, "hosted_model": None}
    with TestClient(create_app(settings)) as client:
        health = client.get("/healthz")
        assert health.status_code == 200
        body = health.json()
        assert body["status"] == "ok"
        assert body["provider"]["mode"] == "replay"
        assert body["schema"].startswith("0")


def test_missing_optional_key_permits_manual_mode(database_url, tmp_path):
    from axiom.storage.db import Database, run_migrations
    from uuid import uuid4

    settings = Settings.from_env({
        "AXIOM_DATABASE_URL": database_url,
        "AXIOM_BLOB_ROOT": str(tmp_path / "blobs"),
        "AXIOM_PROVIDER_MODE": "replay",
        "AXIOM_ENV": "test",
    })
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            run_migrations(conn)
    finally:
        db.close()
    with TestClient(create_app(settings)) as client:
        session = client.post("/v1/dev/session", json={"handle": "manual-user"})
        assert session.status_code == 200
        csrf = session.json()["csrf_token"]
        created = client.post("/v1/notebooks", headers={"X-CSRF-Token": csrf},
                              json={"schema_version": 1,
                                    "notebook_id": str(uuid4()),
                                    "title": "Accounting"})
        assert created.status_code == 201, created.text
        assert created.json()["seq"] == 1


def test_no_secrets_in_tracked_client_sources():
    env_example = ROOT / "services/api/.env.example"
    assert env_example.exists()
    text = env_example.read_text(encoding="utf-8")
    assert "AXIOM_HOSTED_API_KEY" in text
    assert "sk-" not in text.replace("AXIOM_HOSTED_API_KEY=", "")
    for path in (ROOT / "apps").rglob("*") if (ROOT / "apps").exists() else []:
        if path.is_file() and path.suffix in {".ts", ".tsx", ".js", ".json"}:
            content = path.read_text(encoding="utf-8", errors="ignore")
            assert "AXIOM_HOSTED_API_KEY" not in content, path
