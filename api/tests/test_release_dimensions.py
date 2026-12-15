"""D-06 and D-13: the release identity dimensions and the graph-upgrade guard.

Handbook ch.2 "Version boundaries" separates schema, graph format, engine,
projection/comparison policy, pack, mapping, scenario suite, prompt and provider.
Handbook ch.4 step 2 keeps a schema-1 board on its historical projection until an
explicit upgrade on a fork. Both are checked here through the ordinary HTTP entry
points, and the stored branch is asserted after each refusal.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from axiom import __version__, db as db_module, store
from axiom.config import Settings
from axiom.graph import GRAPH_SCHEMA_VERSION, LEGACY_GRAPH_SCHEMA_VERSIONS
from axiom.main import create_app

SCHEMA_1 = {"schema_version": 1, "nodes": [], "edges": []}
SCHEMA_2 = {"schema_version": 2, "nodes": [], "edges": []}


def make_client(root) -> TestClient:
    return TestClient(create_app(Settings.for_test(root)))


def create(client: TestClient) -> dict:
    response = client.post(
        "/api/blueprints", json={"title": "Version board", "mode": "business", "graph": SCHEMA_1}
    )
    assert response.status_code == 201, response.text
    return response.json()


def stored_rev_schema(client: TestClient, branch_id: str) -> tuple[int, int]:
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT rev,graph_json FROM branches WHERE id=?", (branch_id,)
        ).fetchone()
    import json

    return int(row["rev"]), int(json.loads(row["graph_json"]).get("schema_version", 1))


def test_health_names_every_dimension_the_service_owns_separately(tmp_path):
    client = make_client(tmp_path)
    body = client.get("/api/health").json()

    assert body["release_version"] == __version__ == "4.3.0"
    assert body["schema_version"] == db_module.SCHEMA_VERSION
    assert body["engine_version"] == "serial-week/1"
    versions = body["versions"]
    assert versions["release"] == body["release_version"]
    assert versions["schema"] == body["schema_version"]
    assert versions["graph"] == {
        "current": GRAPH_SCHEMA_VERSION,
        "legacy": list(LEGACY_GRAPH_SCHEMA_VERSIONS),
    }
    assert versions["engines"] == {
        "serial": "serial-week/1", "routed": "routed-week/1",
        "plan": "routed-week/2", "vector": "routed-week/3",
    }
    assert versions["graph"] == {"current": 4, "legacy": [1, 2, 3]}
    assert versions["replay_runner"].startswith("axiom-replay/")
    assert versions["decision_policy"] == store.POLICY_VERSION
    # The schema number is not the engine number and neither is the release.
    assert len({versions["release"], versions["schema"], versions["engines"]["serial"]}) == 3


def test_a_split_cannot_upgrade_the_baseline_in_place(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["branch_id"]
    branch = client.get(f"/api/branches/{blueprint_id}").json()
    assert branch["rev"] == 0
    assert branch["graph"]["schema_version"] == 1

    response = client.put(
        f"/api/branches/{blueprint_id}", json={"base_rev": 0, "graph": SCHEMA_2}
    )

    assert response.status_code == 409, response.text
    assert response.json()["code"] == "graph_upgrade_requires_fork"
    # Refused inside the transaction: no revision and no format change.
    assert stored_rev_schema(client, blueprint_id) == (0, 1)


def test_the_same_upgrade_is_allowed_on_a_fork(tmp_path):
    client = make_client(tmp_path)
    parent_id = create(client)["branch_id"]
    fork = client.post(
        f"/api/branches/{parent_id}/fork",
        json={"child_id": "br_split_fork", "name": "Split trial", "base_rev": 0},
    )
    assert fork.status_code == 201, fork.text

    saved = client.put(
        "/api/branches/br_split_fork", json={"base_rev": 0, "graph": SCHEMA_2}
    )

    assert saved.status_code == 200, saved.text
    assert saved.json()["rev"] == 1
    assert stored_rev_schema(client, "br_split_fork") == (1, 2)
    # The parent keeps its historical projection.
    assert stored_rev_schema(client, parent_id) == (0, 1)


def test_a_fork_may_return_to_schema_1_after_removing_its_split(tmp_path):
    """Removing a split is an ordinary edit on the fork that owned it.

    The baseline is protected from an in-place upgrade; the fork is the seam, so
    going back to a serial graph there is allowed (the frozen runs keep their
    schema-2 snapshots).
    """
    client = make_client(tmp_path)
    parent_id = create(client)["branch_id"]
    client.post(
        f"/api/branches/{parent_id}/fork",
        json={"child_id": "br_down", "name": "Fork", "base_rev": 0},
    )
    assert client.put("/api/branches/br_down", json={"base_rev": 0, "graph": SCHEMA_2}).status_code == 200

    response = client.put("/api/branches/br_down", json={"base_rev": 1, "graph": SCHEMA_1})

    assert response.status_code == 200, response.text
    assert stored_rev_schema(client, "br_down") == (2, 1)


def test_a_schema_1_save_on_the_baseline_still_works(tmp_path):
    client = make_client(tmp_path)
    branch_id = create(client)["branch_id"]

    saved = client.put(f"/api/branches/{branch_id}", json={"base_rev": 0, "graph": SCHEMA_1})

    assert saved.status_code == 200, saved.text
    assert saved.json()["rev"] == 1
    assert stored_rev_schema(client, branch_id) == (1, 1)


def test_a_stale_revision_is_still_reported_before_the_format_check(tmp_path):
    client = make_client(tmp_path)
    branch_id = create(client)["branch_id"]

    response = client.put(f"/api/branches/{branch_id}", json={"base_rev": 3, "graph": SCHEMA_2})

    assert response.status_code == 409
    assert response.json()["code"] == "revision_conflict"
