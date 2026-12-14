"""A Probe pin is an ordered patch recipe, never a snapshot or a successful verdict."""

from __future__ import annotations

from itertools import permutations

import pytest

from axiom import db as dbmod, store
from axiom.graph import GraphIn
from test_migration_atomicity import v1_database
from test_studio import branch, client, meta, observed_packet, packet, post


def body(*faults):
    return {
        "version": 1, "base_rev": 0,
        "engine_version": "routed-week/1", "library_version": "stress-library/3",
        "faults": [{"kind": k, "node_id": n} for k, n in faults],
        "result_digest": "0a1234567890bcde",
    }


CAP = ("half_capacity", "ap-reviewer")
LOAD = ("load_40", "ap-demand")
MIX = ("coupled_mix", "ap-split")
SHIFT = ("shift_exception", "ap-split")
ABSENT = ("reviewer_absent", "ap-clerk")
MISSING = ("missing_capacity", "ap-clerk")
MALFORMED = ("malformed_capacity", "ap-reviewer")
DELAY = ("delayed_approval", "ap-split")


def test_pins_are_revision_bound_ordered_deduplicated_recipes(client):
    _, key = post(client, packet())
    url = f"/api/branches/{key}/probes"
    before = branch(client, key)
    original = body(LOAD, CAP, ABSENT)
    assert client.get(url).status_code == 422
    assert client.get(url + "?base_rev=0").json() == {"branch_id": key, "base_rev": 0, "pins": [], "stale_count": 0}
    response = client.post(url, json=original)
    assert response.status_code == 201, response.text
    created = response.json()
    assert created == {**original, "branch_id": key, "id": created["id"]}
    assert client.post(url, json=original).json() == created
    conflict = client.post(url, json={**original, "result_digest": "b1234567890bcdef"})
    assert conflict.status_code == 409 and conflict.json()["code"] == "probe_digest_conflict"
    reverse = client.post(url, json=body(ABSENT, CAP, LOAD)).json()
    assert reverse["id"] != created["id"]
    assert client.get(url + "?base_rev=0").json()["pins"] == [created, reverse]
    assert branch(client, key) == before
    assert client.put(f"/api/branches/{key}", json={"base_rev": 0, "graph": before["graph"]}).status_code == 200
    for stale in (client.get(url + "?base_rev=0"), client.post(url, json=original)):
        assert stale.status_code == 409 and stale.json()["code"] == "revision_conflict"
    assert client.get(url + "?base_rev=1").json() == {"branch_id": key, "base_rev": 1, "pins": [], "stale_count": 2}
    assert client.post(url, json={**original, "base_rev": 1}).json()["id"] != created["id"]


@pytest.mark.parametrize("changes", [
    {"version": 2}, {"version": True}, {"base_rev": True}, {"base_rev": -1}, {"base_rev": 2**63},
    {"engine_version": "routed-week/2"}, {"engine_version": "serial-week/1"},
    {"library_version": "stress-library/2"}, {"result_digest": "123"}, {"result_digest": "X" * 16},
    {"faults": []}, {"source_excerpt": "private"}, {"faults": [{"kind": "foo", "node_id": "ap-intake"}]},
    {"faults": [{"kind": "load_40", "node_id": "ap-demand", "label": "private"}]},
    *[body(*faults) for faults in [
        (CAP, CAP), (CAP, ABSENT, SHIFT, MISSING), (LOAD, MIX), (MIX, SHIFT), (ABSENT, MISSING),
        (MALFORMED, LOAD), (DELAY,), (("coupled_mix", "ap-demand"),),
        (("half_capacity", "missing-node"),), (("load_40", "ap-reviewer"),),
        (("shift_exception", "ap-standard"),),
    ]],
])
def test_invalid_faults_or_extras_never_pin(client, changes):
    _, key = post(client, packet())
    url = f"/api/branches/{key}/probes"
    response = client.post(url, json={**body(CAP), **changes})
    assert response.status_code == 422, response.text
    assert client.get(url + "?base_rev=0").json()["pins"] == []


def test_probe_protects_observed_rows_but_allows_modeling_capacity_without_editing_truth(client):
    bp, key = post(client, observed_packet())
    url = f"/api/branches/{key}/probes"
    before = branch(client, key)
    for cohort in [LOAD, MIX, SHIFT]:
        assert client.post(url, json=body(cohort)).status_code == 422
    for recipe in [body(CAP), body(MALFORMED), body(MISSING)]:
        assert client.post(url, json=recipe).status_code == 201
    assert branch(client, key) == before
    assert meta(client, bp)["ground_truth_branch_id"] == key
    saved = client.get(url + "?base_rev=0").text
    assert "invoice-" not in saved and "Queue" not in saved and "source" not in saved
    fork = client.post(f"/api/branches/{key}/fork", json={"child_id": "alt", "name": "Alternative", "base_rev": 0})
    assert fork.status_code == 201
    assert client.get("/api/branches/alt/probes?base_rev=0").json()["pins"] == []
    assert client.post("/api/branches/alt/probes", json=body(CAP)).status_code == 201
    deletion = client.delete("/api/branches/alt?base_rev=0")
    assert deletion.status_code == 409 and deletion.json()["code"] == "branch_has_history"
    assert client.get("/api/branches/missing/probes?base_rev=0").status_code == 404
    assert client.post("/api/branches/missing/probes", json=body(CAP)).status_code == 404


def test_v41_upgrade_preserves_exact_graph_and_creates_fk_guard(tmp_path):
    path = v1_database(tmp_path / "probe-upgrade.db")
    con = dbmod.connect(path)
    for version in range(2, 42):
        dbmod.apply_migration(con, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    con.close()
    db = dbmod.Database(path)
    graph = GraphIn.model_validate(packet()["graph"])
    key = store.create_blueprint(db, title="Before", mode="workflow", graph=graph)["branch_id"]
    query = "SELECT graph_json FROM branches WHERE id=?"
    with db.connection() as con:
        before = con.execute(query, (key,)).fetchone()[0]
    db.initialize()
    with db.connection() as con:
        assert con.execute(query, (key,)).fetchone()[0] == before
        assert con.execute("SELECT count(*) FROM probe_pins").fetchone()[0] == 0
        assert con.execute("PRAGMA foreign_key_check").fetchall() == []
        assert {r["from"] for r in con.execute("PRAGMA foreign_key_list(probe_pins)")} == {"branch_id","blueprint_id"}

def test_pin_budget_dedupes_before_limit_and_foreign_targets_fail_closed(client):
    _, key = post(client, packet())
    url = f"/api/branches/{key}/probes"
    other = packet()
    for node in other["graph"]["nodes"]:
        if node["id"] == "ap-reviewer":
            node["id"] = "foreign-pool"
    for edge in other["graph"]["edges"]:
        if edge["source"] == "ap-reviewer":
            edge["source"] = "foreign-pool"
    for name in ("node_context","confidence"):
        other[name]["foreign-pool"] = other[name].pop("ap-reviewer")
    if other.get("staffing", {}).get("constraint_id") == "ap-reviewer":
        other["staffing"]["constraint_id"] = "foreign-pool"
    post(client, other)
    assert client.post(url, json=body(("half_capacity", "foreign-pool"))).status_code == 422
    recipes = [body(*order) for mix in [LOAD, MIX, SHIFT] for cap in [ABSENT, MISSING]
               for order in permutations((mix, CAP, cap))]
    for recipe in recipes[:32]:
        assert client.post(url, json=recipe).status_code == 201
    assert client.post(url, json=recipes[0]).status_code == 201
    blocked = client.post(url, json=recipes[32])
    assert blocked.status_code == 409 and blocked.json()["code"] == "probe_limit"
    assert len(client.get(url + "?base_rev=0").json()["pins"]) == 32


@pytest.mark.parametrize("gate,expected", [("pass",201), ("fail",422), ("unknown",422)])
def test_delayed_approval_needs_a_passing_owned_gate(client, gate, expected):
    _, key = post(client, packet())
    g = branch(client, key)["graph"]
    g["nodes"][2]["data"]["holdGate"] = "release"
    g["nodes"][3]["data"]["gates"] = [{"id": "release", "state": gate}]
    assert client.put(f"/api/branches/{key}", json={"base_rev":0,"graph":g}).status_code == 200
    url = f"/api/branches/{key}/probes"
    pause = ("delayed_approval", "ap-standard")
    for fault in [DELAY, pause]:
        assert client.post(url, json={**body(fault), "base_rev":1}).status_code == expected
    assert client.post(url, json={**body(DELAY, pause), "base_rev":1}).status_code == 422


@pytest.mark.parametrize("state,expected", [("pass", 201), ("fail", 422), ("unknown", 422)])
def test_approval_uses_strictest_gate_across_all_carriers(client, state, expected):
    _, key = post(client, packet())
    graph = branch(client, key)["graph"]
    graph["nodes"][2]["data"]["holdGate"] = "shared"
    graph["nodes"][3]["data"]["gates"] = [{"id": "shared", "state": "pass"}]
    graph["nodes"][4]["data"]["gates"] = [{"id": "shared", "state": state}]
    assert client.put(f"/api/branches/{key}", json={"base_rev": 0, "graph": graph}).status_code == 200
    url = f"/api/branches/{key}/probes"
    for fault in [DELAY, ("delayed_approval", "ap-standard")]:
        assert client.post(url, json={**body(fault), "base_rev": 1}).status_code == expected


def test_serial_pin_and_private_payload_rejection(client):
    import json
    from test_persistence import graph

    created = client.post("/api/blueprints", json={"mode": "workflow", "title": "Serial", "graph": graph()}).json()
    url = "/api/branches/" + created["branch_id"] + "/probes"
    recipe = body(("load_40", "demand"), ("half_capacity", "operator-pool"), ("delayed_approval", "print"))
    assert client.post(url, json=recipe).status_code == 422
    recipe["engine_version"] = "serial-week/1"
    first = client.post(url, json=recipe)
    assert first.status_code == 201, first.text
    secret = "my private excerpt"
    for raw, code in [
        ('{"version":1,' + json.dumps(recipe)[1:], 422),
        (json.dumps({**recipe, "excerpt": secret}), 422), ("[", 422), ("x" * 8193, 413),
    ]:
        denied = client.post(url, content=raw, headers={"Content-Type":"application/json"})
        assert denied.status_code == code and secret not in denied.text
    assert client.post(url, content="{}").status_code == 415
    assert client.get(url + "?base_rev=0").json()["pins"] == [first.json()]


@pytest.mark.parametrize("index,patch,fault", [
    (0, {"requestedUnits": 9000}, LOAD), (0, {"requestedUnits": 0}, LOAD),
    (2, {"exceptionCases": 0}, MIX), (2, {"standardCases": 0}, SHIFT),
    (7, {"availableSeconds": 0}, CAP), (7, {"availableSeconds": None}, CAP),
])
def test_non_applicable_patches_are_not_saved(client, index, patch, fault):
    _, key = post(client, packet())
    graph = branch(client, key)["graph"]
    graph["nodes"][index]["data"].update(patch)
    assert client.put(f"/api/branches/{key}", json={"base_rev": 0, "graph": graph}).status_code == 200
    assert client.post(f"/api/branches/{key}/probes", json={**body(fault), "base_rev": 1}).status_code == 422


def test_parallel_pin_retry_creates_one_durable_recipe_on_a_fresh_connection(client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from fastapi.testclient import TestClient

    from axiom.main import create_app

    _, key = post(client, packet())
    url = f"/api/branches/{key}/probes"
    checkpoint = branch(client, key)
    barrier = Barrier(4)

    def pin_once(_):
        barrier.wait(timeout=10)
        result = client.post(url, json=body(LOAD, CAP))
        assert result.status_code == 201, result.text
        return result.json()

    with ThreadPoolExecutor(max_workers=4) as pool:
        saved = list(pool.map(pin_once, range(4)))
    assert saved == 4 * [saved[0]]
    with TestClient(create_app(client.app.state.settings)) as reopened:
        assert reopened.get(url + "?base_rev=0").json()["pins"] == [saved[0]]
        assert branch(reopened, key) == checkpoint
