"""Route smoke tests: health, a built static root, and an API-only root."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom import __version__
from axiom.db import SCHEMA_VERSION
from axiom.config import Settings
from axiom.main import create_app


def make_client(root: Path) -> TestClient:
    return TestClient(create_app(Settings.for_test(root)))


def test_health_reports_schema_and_engine_and_creates_the_database(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert {key: body[key] for key in (
        "ok", "version", "release_version", "schema_version", "engine_version", "mode", "provider"
    )} == {
        "ok": True,
        "version": __version__,
        "release_version": "4.1.0",
        "schema_version": SCHEMA_VERSION,
        "engine_version": "serial-week/1",
        "mode": "fixture",
        "provider": "fixture",
    }
    # D-13: the independent dimensions travel beside the legacy keys.
    assert body["versions"]["engines"] == {
        "serial": "serial-week/1", "routed": "routed-week/1", "plan": "routed-week/2",
        "vector": "routed-week/3",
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


def test_a_blueprint_can_be_renamed_and_deleted(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints", json={"title": "Old name", "mode": "business"}
    )
    assert created.status_code == 201, created.text
    blueprint_id = created.json()["blueprint"]["id"]
    branch_id = created.json()["branch_id"]
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Note", "text": "A local source for cascade proof."},
    )
    assert source.status_code == 201, source.text
    renamed = client.patch(
        f"/api/blueprints/{blueprint_id}", json={"title": "New name"}
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["title"] == "New name"
    assert client.get(f"/api/blueprints/{blueprint_id}").json()["blueprint"]["title"] == "New name"
    deleted = client.delete(f"/api/blueprints/{blueprint_id}")
    assert deleted.status_code == 200, deleted.text
    assert client.get(f"/api/blueprints/{blueprint_id}").status_code == 404
    assert client.get(f"/api/branches/{branch_id}").status_code == 404
    assert client.get("/api/blueprints").json()["items"] == []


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


EMPTY_GRAPH = {"schema_version": 1, "nodes": [], "edges": []}


def _create(client: TestClient, headers: dict[str, str]):
    return client.post(
        "/api/blueprints",
        headers=headers,
        json={"title": "Loopback check", "mode": "business", "graph": EMPTY_GRAPH},
    )


def test_the_release_origin_can_mutate_on_any_port(tmp_path: Path) -> None:
    """A packaged release sends Origin == Host; that must pass on any chosen port."""
    client = make_client(tmp_path)
    response = _create(
        client, {"origin": "http://127.0.0.1:8099", "host": "127.0.0.1:8099"}
    )
    assert response.status_code == 201, response.text
    assert client.get("/api/state").json()["blueprint"]["title"] == "Loopback check"


def test_the_documented_dev_origin_can_mutate(tmp_path: Path) -> None:
    """The Vite proxy origin from handbook 205 stays allowed."""
    client = make_client(tmp_path)
    response = _create(
        client, {"origin": "http://127.0.0.1:5173", "host": "127.0.0.1:8000"}
    )
    assert response.status_code == 201, response.text


def test_another_loopback_port_is_refused(tmp_path: Path) -> None:
    """A different local page is a different origin and cannot write."""
    client = make_client(tmp_path)
    response = _create(
        client, {"origin": "http://127.0.0.1:9000", "host": "127.0.0.1:8099"}
    )
    assert response.status_code == 403
    assert response.json()["code"] == "forbidden_origin"
    assert client.get("/api/state").json()["blueprint"] is None


def test_a_foreign_origin_is_refused_before_a_write(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = _create(client, {"origin": "http://evil.example"})
    assert response.status_code == 403
    assert response.json()["code"] == "forbidden_origin"
    assert client.get("/api/state").json()["blueprint"] is None


def test_a_loopback_host_with_a_foreign_scheme_is_refused(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = _create(client, {"origin": "file://127.0.0.1"})
    assert response.status_code == 403


def test_a_foreign_host_is_refused(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    response = _create(client, {"host": "evil.example"})
    assert response.status_code == 403
    assert response.json()["code"] == "forbidden_host"

def test_a_large_import_is_streamed_to_staging_and_cancelled(tmp_path: Path) -> None:
    """Handbook section 4: stream through the service, track a bounded temporary
    file and an import id, and let a cancellation remove the staging."""
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints", json={"title": "Import", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}}
    ).json()
    blueprint_id = created["blueprint"]["id"]
    body = ("case_key,activity,seconds\n" + "\n".join(f"c{i},match,60" for i in range(2000))).encode()

    staged = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=body,
        headers={"content-type": "text/csv"},
    )
    assert staged.status_code == 201, staged.text
    receipt = staged.json()
    assert receipt["bytes"] == len(body)
    assert len(receipt["sha256"]) == 64
    assert receipt["state"] == "staged"

    # The file exists under the notebook's staging folder, and a cancel removes it.
    staging_file = tmp_path / "data" / "staging" / f"{receipt['id']}.csv"
    assert staging_file.exists()
    cancelled = client.delete(f"/api/blueprints/{created['blueprint']['id']}/imports/staged/{receipt['id']}")
    assert cancelled.status_code == 200
    assert cancelled.json()["state"] == "cancelled"
    assert not staging_file.exists()
    # The branch was never touched.
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    assert branch["rev"] == 0


def test_an_empty_or_unknown_staged_import_is_refused(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints", json={"title": "Import", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}}
    ).json()
    blueprint_id = created["blueprint"]["id"]
    empty = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=b"",
        headers={"content-type": "text/csv"},
    )
    assert empty.status_code == 422
    assert client.get(f"/api/blueprints/{blueprint_id}/imports/staged/imp_missing").status_code == 404
    assert client.delete(f"/api/blueprints/{blueprint_id}/imports/staged/imp_missing").status_code == 404

def test_a_staged_file_previews_commits_and_leaves_a_trace(tmp_path: Path) -> None:
    """The whole staged path: stream, preview, commit, and one event per row."""
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints", json={"title": "Trace", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}}
    ).json()
    blueprint_id = created["blueprint"]["id"]
    csv_text = (
        "case_key,activity,timestamp,quantity,unit_price\n"
        "CASE-1,start,2026-12-01T09:00:00,1,10\n"
        "CASE-1,complete,2026-12-01T11:00:00,1,10\n"
        "CASE-2,start,2026-12-01T09:30:00,1,10\n"
        "CASE-2,complete,2026-12-01T09:30:00,1,10\n"
    ).encode()
    staged = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=csv_text,
        headers={"content-type": "text/csv"},
    ).json()
    mapping = {
        "case_key": "case_key",
        "currency": "CAD",
        "quantity": "quantity",
        "unit_price": "unit_price",
        "activity": "activity",
        "timestamp": "timestamp",
        "time_format": "%Y-%m-%dT%H:%M:%S",
        "time_zone": "UTC",
    }
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/staged/{staged['id']}/preview",
        json={"mapping": mapping},
    )
    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert body["cohorts"]["distinct_cases"] == 2
    assert body["cohorts"]["imported"] == 4
    fingerprint = body["preview_fingerprint"]

    committed = client.post(
        f"/api/blueprints/{blueprint_id}/imports/staged/{staged['id']}/commit",
        json={"mapping": mapping, "preview_fingerprint": fingerprint},
    )
    assert committed.status_code == 201, committed.text
    receipt = committed.json()
    assert receipt["status"] == "committed"
    # The staging file is gone once the import is committed.
    assert not (tmp_path / "data" / "staging" / f"{staged['id']}.csv").exists()

    trace = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/CASE-1").json()
    assert [event["activity"] for event in trace["events"]] == ["start", "complete"]
    assert trace["complete"] is True
    assert trace["ordering"] == "known"
    assert trace["events"][0]["row_locator"] == "line 2"

    # Equal timestamps are a tie, stated rather than resolved by row order.
    tie = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/CASE-2").json()
    assert tie["ordering"] == "tie"
    assert len(tie["events"]) == 2

def test_a_trial_keeps_every_amendment_as_a_dated_record(tmp_path: Path) -> None:
    """Section 4: "Preserve withdrawals/corrections as dated records"."""
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints", json={"title": "Trial", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}}
    ).json()
    blueprint_id = created["blueprint"]["id"]
    trial = client.post(
        f"/api/blueprints/{blueprint_id}/trials",
        json={
            "basis": "operator_replay",
            "owner_role": "Shop owner",
            "question": "Does cheaper stock keep the promise?",
            "eligible": "Standard orders",
            "excluded": "",
            "sample_rule": "Next consecutive orders",
            "prediction": "Contribution rises; the promise holds.",
            "rival": "The cheaper stock arrives late.",
            "measures": ["weekly_contribution"],
            "stop_if": "Any late delivery",
            "next_review": "2026-12-20",
        },
    ).json()
    first = client.patch(
        f"/api/trials/{trial['id']}",
        json={"observed": "Six orders: five on time.", "operator_verdict": "revise"},
    )
    assert first.status_code == 200, first.text
    second = client.patch(
        f"/api/trials/{trial['id']}",
        json={"observed": "Correction: four on time, one reworked.", "operator_verdict": "retain"},
    )
    assert second.status_code == 200, second.text
    body = second.json()
    # The prediction never moves; both observations survive in order.
    assert body["prediction"] == "Contribution rises; the promise holds."
    assert [entry["observed"] for entry in body["observations"]] == [
        "Six orders: five on time.",
        "Correction: four on time, one reworked.",
    ]
    assert [entry["operator_verdict"] for entry in body["observations"]] == ["revise", "retain"]
    listed = client.get(f"/api/blueprints/{blueprint_id}/trials").json()["items"][0]
    assert len(listed["observations"]) == 2

def test_an_import_ships_only_when_every_named_column_is_cleared(tmp_path: Path) -> None:
    """Section 2: "an imported file is one source, so marking the file shareable
    authorizes every column". A column must be named as shareable to ship."""
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints",
        json={"title": "Scopes", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}},
    ).json()
    blueprint_id = created["blueprint"]["id"]
    text = "case_key,quantity,unit_price\nCASE-1,1,10\n"

    def commit(scopes: dict[str, str]) -> dict:
        body = client.post(
            f"/api/blueprints/{blueprint_id}/imports",
            json={
                "text": text,
                "mapping": {
                    "case_key": "case_key",
                    "currency": "CAD",
                    "quantity": "quantity",
                    "unit_price": "unit_price",
                    "column_scopes": scopes,
                },
                "preview_fingerprint": client.post(
                    f"/api/blueprints/{blueprint_id}/imports/preview",
                    json={
                        "text": text,
                        "mapping": {
                            "case_key": "case_key",
                            "currency": "CAD",
                            "quantity": "quantity",
                            "unit_price": "unit_price",
                            "column_scopes": scopes,
                        },
                    },
                ).json()["preview_fingerprint"],
            },
        )
        assert body.status_code == 201, body.text
        return body.json()

    # Nothing cleared: the file stays private even though nobody marked it private.
    assert commit({})["share_scope"] == "private"
    # One header column held back keeps the whole file private, and says which.
    partial = commit(
        {"case_key": "shareable", "quantity": "shareable", "unit_price": "private"}
    )
    assert partial["share_scope"] == "private"
    assert partial["column_scopes"]["unit_price"] == "private"
    # Header-wide coverage: a map that never names the case key is not clearance.
    unnamed = commit({"quantity": "shareable", "unit_price": "shareable"})
    assert unnamed["share_scope"] == "private"
    # Every header column cleared: the file may ship.
    everything = commit(
        {"case_key": "shareable", "quantity": "shareable", "unit_price": "shareable"}
    )
    assert everything["share_scope"] == "shareable"
    sources = client.get(f"/api/blueprints/{blueprint_id}/sources").json()["items"]
    shipped = next(item for item in sources if item["id"] == everything["source_id"])
    assert shipped["share_scope"] == "shareable"

def test_a_column_added_on_refresh_starts_private(tmp_path: Path) -> None:
    """DATA-2: the clearance covers the header it was given, not a fixed list."""
    from axiom.imports.mapping import Mapping

    mapping = Mapping(
        case_key="case_key",
        currency="CAD",
        quantity="quantity",
        unit_price="unit_price",
        column_scopes={
            "case_key": "shareable",
            "quantity": "shareable",
            "unit_price": "shareable",
        },
    )
    original = ["case_key", "quantity", "unit_price"]
    assert mapping.share_scope(original) == "shareable"
    # A refreshed export adds a column nobody classified: the file is private.
    refreshed = ["case_key", "quantity", "unit_price", "shipment"]
    assert mapping.share_scope(refreshed) == "private"

def test_an_upload_is_capped_while_receiving(tmp_path: Path, monkeypatch) -> None:
    """DATA-2: the cap applies to the stream, not only after buffering the body."""
    from axiom import store as store_module

    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints",
        json={
            "title": "Cap",
            "mode": "business",
            "graph": {"schema_version": 1, "nodes": [], "edges": []},
        },
    ).json()
    blueprint_id = created["blueprint"]["id"]
    monkeypatch.setattr(store_module, "STAGING_LIMIT_BYTES", 1024)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/imports/stage",
        content=b"case,qty\nA1,1\n" + b"x" * 4096,
        headers={"content-type": "text/csv"},
    )
    assert response.status_code == 413
    assert response.json()["code"] == "import_too_large"
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("SELECT COUNT(*) FROM import_staging").fetchone()[0] == 0
