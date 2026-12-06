"""Route smoke tests: health, a built static root, and an API-only root."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom import __version__
from axiom.config import Settings
from axiom.main import create_app


def make_client(root: Path) -> TestClient:
    return TestClient(create_app(Settings.for_test(root)))


def test_health_reports_schema_and_engine_and_creates_the_database(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body == {
        "ok": True,
        "version": __version__,
        "schema_version": 1,
        "engine_version": "serial-week/1",
        "mode": "fixture",
    }
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            )
            if not row[0].startswith("sqlite_")
        }
    assert {"blueprints", "branches", "sources", "field_logs", "drill_attempts", "ai_runs"} <= tables


def test_root_explains_a_missing_build_instead_of_returning_html(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = client.get("/")
    assert response.status_code == 200
    assert response.json()["app"] == "axiom"


def test_built_client_is_mounted_at_root_after_the_api(tmp_path: Path) -> None:
    dist = tmp_path / "dist"
    dist.mkdir()
    (dist / "index.html").write_text("<!doctype html><title>built</title>", encoding="utf-8")
    settings = Settings(
        root=tmp_path,
        data_dir=tmp_path / "data",
        db_path=tmp_path / "data" / "axiom.db",
        web_dist=dist,
    )
    client = TestClient(create_app(settings))
    health = client.get("/api/health")
    assert health.status_code == 200
    page = client.get("/")
    assert page.status_code == 200
    assert "built" in page.text
