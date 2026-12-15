"""Atomic, replayable synthesis forks. Raw assumptions never grant authority."""

from __future__ import annotations

from copy import deepcopy

import pytest

from test_studio import branch, client, meta, observed_packet, packet, post


def ghost(**changes):
    return {
        "version": 1, "engine_version": "routed-week/1", "kind": "standardize", "node_id": "ap-standard",
        "active_seconds": 30, "review_seconds": None, "auto_pass_bps": None, "escape_bps": None,
        "escaped_error_cents": None, "gross_savings_cents": None, "review_rate_cents_per_hour": None,
        "automation_fee_cents": None, "fallback_owner": None, **changes,
    }


def assistance(**changes):
    return {**ghost(kind="assist", review_seconds=59, auto_pass_bps=7_500, escape_bps=200,
                    escaped_error_cents=3_000, gross_savings_cents=700, review_rate_cents_per_hour=1800,
                    automation_fee_cents=80, fallback_owner="AP manager"), **changes}


def candidate(original, inputs, *, seconds=30, burden=0, child="proposal"):
    graph = deepcopy(original["graph"])
    nodes = {n["id"]: n for n in graph["nodes"]}
    target = nodes[inputs["node_id"]]
    data = target["data"]
    data.update(activeSeconds=seconds)
    data["provenance"]["activeSeconds"] = "assumed"
    data["fieldMeta"].pop("activeSeconds", None)
    if burden:
        downstream = next(e for e in graph["edges"] if e["source"] == target["id"] and e["relation"] == "flows_to")
        downstream["source"] = "sx-review-1"
        amounts = {"activeSeconds": burden, "setupSeconds": 0, "batchSize": 1, "reworkBps": 0, "unitCents": 0,
                   "repeatCents": 0, "setupCents": 0, "rateCentsPerHour": data["rateCentsPerHour"]}
        graph["nodes"].append({
            "id": "sx-review-1", "type": "card", "position": {"x": 550, "y": 550},
            "data": {"family": "process", "title": "Verify prepared inputs" if inputs["kind"] == "prefill"
                     else "Human draft review", "tag": "Assumed", "resourceId": data["resourceId"], **amounts,
                     "provenance": {k: "unknown" if v is None else "assumed" for k, v in amounts.items()}},
        })
        graph["edges"] += [
            {"id": "sx-in-1", "source": target["id"], "target": "sx-review-1", "relation": "flows_to",
             "sourceHandle": "volume_out", "targetHandle": "volume_in"},
            {"id": "sx-pool-1", "source": "ap-reviewer", "target": "sx-review-1", "relation": "uses_resource",
             "sourceHandle": "resource_out", "targetHandle": "resource_in"},
        ]
    return {"child_id": child, "name": "Ghost proposal", "base_rev": original["rev"],
            "graph": graph, "synthesis": inputs}


def lineage(client, key, rev=0):
    return client.get(f"/api/branches/{key}/synthesis?base_rev={rev}")


@pytest.mark.parametrize("inputs,seconds,burden", [
    (ghost(), 30, 0),
    (ghost(kind="prefill", review_seconds=10), 30, 10),
    (assistance(), 30, 15),
    (assistance(node_id="ap-intake"), 45, 0),
    (assistance(auto_pass_bps=10_000), 30, 0),
])
def test_accept_is_a_revision_guarded_fork_with_exact_lineage_not_a_verdict(client, inputs, seconds, burden):
    _, root = post(client, observed_packet())
    before = branch(client, root)
    assert lineage(client, root).json()["synthesis"] is None
    proposal = candidate(before, inputs, seconds=seconds, burden=burden)
    url = f"/api/branches/{root}/fork"
    created = client.post(url, json=proposal)
    assert created.status_code == 201, created.text
    assert client.post(url, json=proposal).json()["replayed"] is True
    assert branch(client, root) == before
    assert lineage(client, "proposal").json() == {
        "branch_id": "proposal", "base_rev": 0, "parent_id": root, "parent_rev": 0,
        "synthesis": inputs, "stale": False,
    }
    changed = {**inputs, "fallback_owner": "Another reviewer"}
    assert client.post(url, json={**proposal, "synthesis": changed}).status_code == 409
    assert client.post(url, json={k:v for k,v in proposal.items() if k != "synthesis"}).status_code == 409
    assert lineage(client, "proposal", 1).status_code == 409
    graph = branch(client, "proposal")["graph"]
    assert client.put("/api/branches/proposal", json={"base_rev": 0, "graph": graph}).status_code == 200
    assert lineage(client, "proposal").status_code == 409
    now = lineage(client, "proposal", 1).json()
    assert now["stale"] and now["synthesis"] is None


def test_changed_parent_invalidates_guard_math_and_stale_acceptance(client):
    _, root = post(client, packet())
    before = branch(client, root)
    proposal = candidate(before, ghost())
    url = f"/api/branches/{root}/fork"
    assert client.post(url, json=proposal).status_code == 201
    assert client.put(f"/api/branches/{root}", json={"base_rev": 0, "graph": before["graph"]}).status_code == 200
    stale = lineage(client, "proposal").json()
    assert stale["stale"] and stale["synthesis"] is None
    assert client.post(url, json={**proposal, "child_id": "stale"}).status_code == 409
    assert client.get("/api/branches/stale").status_code == 404


@pytest.mark.parametrize("patch", [
    {"version": 2}, {"version": True}, {"kind":"replace"}, {"engine_version":"serial-week/1"},
    {"node_id":"absent"}, {"node_id":"ap-reviewer"}, {"active_seconds":60}, {"active_seconds":False},
    {"active_seconds":0}, {"active_seconds":300}, {"review_seconds":1}, {"fallback_owner":""},
    {"fallback_owner":" "}, {"fallback_owner":"x"*121}, {"verdict":"battle-tested"},
    {"passed_faults":2}, {"escape_bps":0}, {"delta":88}, {"fallback_owner":"Manager\nprivate"},
])
def test_untrusted_mismatched_or_excess_input_never_creates_a_child(client, patch):
    _, root = post(client, packet())
    before = branch(client, root)
    payload = candidate(before, ghost())
    payload["synthesis"].update(patch)
    response = client.post(f"/api/branches/{root}/fork", json=payload)
    assert response.status_code == 422
    assert client.get("/api/branches/proposal").status_code == 404
    assert branch(client, root) == before


@pytest.mark.parametrize("attack", [
    "gate", "evidence", "price", "capacity", "counts", "misstated_review", "missing_review",
    "move", "label", "new_source", "wire", "no_graph", "copy_claim", "release", "provenance",
])
def test_raw_recipe_cannot_smuggle_unrelated_graph_edits_or_evade_review(client, attack):
    _, root = post(client, packet())
    before = branch(client, root)
    payload = candidate(before, assistance(), burden=15)
    graph = payload["graph"]
    cards = {n["id"]: n["data"] for n in graph["nodes"]}
    if attack == "gate": cards["ap-intake"]["gates"] = [{"id":"override","state":"pass"}]
    if attack == "evidence": cards["ap-standard"]["detail"] = "invented observation"
    if attack == "price": cards["ap-demand"]["unitPriceCents"] = 8
    if attack == "capacity": cards["ap-reviewer"]["availableSeconds"] = 99999
    if attack == "counts": cards["ap-split"]["exceptionCases"] = 0
    if attack == "misstated_review": cards["sx-review-1"]["activeSeconds"] = 14
    if attack == "missing_review": payload["graph"] = candidate(before, ghost())["graph"]
    if attack == "move": graph["nodes"][0]["position"]["x"] += 10
    if attack == "label": cards["sx-review-1"]["title"] = "Approved!"
    if attack == "new_source": cards["sx-review-1"]["provenance"]["activeSeconds"] = "observed"
    if attack == "wire": graph["edges"][-1]["source"] = "ap-clerk"
    if attack == "no_graph": payload.pop("graph")
    if attack == "copy_claim": cards["ap-standard"]["fieldMeta"]["activeSeconds"] = {"claimId":"copy"}
    if attack == "release": cards["sx-review-1"]["gates"] = [{"id":"override","state":"pass"}]
    if attack == "provenance": cards["ap-standard"]["provenance"]["activeSeconds"] = "observed"
    assert client.post(f"/api/branches/{root}/fork", json=payload).status_code == 422
    assert client.get("/api/branches/proposal").status_code == 404
    assert branch(client, root) == before


def test_lineage_insert_failure_rolls_back_the_entire_fork(client):
    _, root = post(client, packet())
    before = branch(client, root)
    with client.app.state.database.write() as tx:
        tx.execute("""CREATE TRIGGER reject_lineage BEFORE INSERT ON synthesis_lineage
                      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
    refused = client.post(f"/api/branches/{root}/fork", json=candidate(before, ghost()))
    assert refused.status_code == 409 and refused.json()["code"] == "synthesis_conflict"
    assert client.get("/api/branches/proposal").status_code == 404
    assert branch(client, root) == before


def test_retry_race_persists_exactly_one_matching_child_and_recipe(client):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Barrier

    from fastapi.testclient import TestClient

    from axiom.main import create_app

    _, root = post(client, packet())
    before = branch(client, root)
    payload = candidate(before, assistance(), burden=15)
    barrier = Barrier(3)

    def save(_):
        barrier.wait(timeout=10)
        result = client.post(f"/api/branches/{root}/fork", json=payload)
        assert result.status_code == 201
        return result.json().get("replayed", False)

    with ThreadPoolExecutor(max_workers=3) as pool:
        assert sorted(pool.map(save, range(3))) == [False, True, True]
    with TestClient(create_app(client.app.state.settings)) as reopened:
        assert lineage(reopened, "proposal").json()["synthesis"] == assistance()
        assert branch(reopened, root) == before
        with reopened.app.state.database.connection() as tx:
            assert tx.execute("SELECT count(*) FROM synthesis_lineage").fetchone()[0] == 1
            assert tx.execute("PRAGMA foreign_key_check").fetchall() == []


def test_synthesis_does_not_reuse_an_old_quote_just_because_the_value_matches_again(client):
    p = packet()
    p["graph"]["nodes"][3]["data"]["activeSeconds"] = 30
    p["confidence"]["ap-standard"]["activeSeconds"] = {
        "kind": "quoted", "source_label": "Timing", "source_excerpt": "The old case took 30 seconds.",
    }
    bp, root = post(client, p)
    graph = branch(client, root)["graph"]
    graph["nodes"][3]["data"]["activeSeconds"] = 60
    assert client.put(f"/api/branches/{root}", json={"base_rev": 0, "graph": graph}).status_code == 200
    before = branch(client, root)
    response = client.post(f"/api/branches/{root}/fork", json=candidate(before, ghost()))
    assert response.status_code == 201
    assert branch(client, "proposal")["graph"]["nodes"][3]["data"]["provenance"]["activeSeconds"] == "assumed"
    tag = meta(client, bp, "proposal")["meta"]["confidence"]["ap-standard"]["activeSeconds"]
    assert tag == {"kind": "base_rate", "modified": True}


@pytest.mark.parametrize("review,auto_pass,burden,expected", [
    ("supported", 7500, 15, 422), ("unresolved", 10_000, 0, 422),
    ("supported", 0, 59, 201), ("contradicted", 7500, 15, 201),
])
def test_issuer_prohibition_never_allows_machine_bypass(client, review, auto_pass, burden, expected):
    graph = packet()["graph"]
    graph["nodes"].append({"id":"rule", "type":"card", "position":{"x":100,"y":800},
                            "data":{"family":"evidence", "title":"Issuer", "review":review,
                                    "quote":"The policy forbids AI release."}})
    root = client.post("/api/blueprints", json={"mode":"workflow", "title":"Rule", "graph":graph}).json()["branch_id"]
    before = branch(client, root)
    proposal = candidate(before, assistance(auto_pass_bps=auto_pass), burden=burden)
    response = client.post(f"/api/branches/{root}/fork", json=proposal)
    assert response.status_code == expected, response.text
    assert branch(client, root) == before


@pytest.mark.parametrize("patch", [
    {"auto_pass_bps": True}, {"auto_pass_bps": -1}, {"auto_pass_bps": 10001}, {"escape_bps": 10001},
    {"review_seconds": None}, {"review_seconds": 0}, {"review_seconds": 86_401}, {"escaped_error_cents": -1},
    {"gross_savings_cents": 10**12+1}, {"automation_fee_cents": 0.3}, {"review_rate_cents_per_hour": "20"},
])
def test_guard_values_are_bounded_without_coercion_or_clamping(client, patch):
    _, root = post(client, packet())
    proposal = candidate(branch(client, root), assistance(**patch), burden=15)
    response = client.post(f"/api/branches/{root}/fork", json=proposal)
    assert response.status_code == 422
    assert client.get("/api/branches/proposal").status_code == 404


def test_serial_v1_active_step_preserves_old_shape_and_cannot_take_routed_inputs(client):
    from test_persistence import graph

    created = client.post("/api/blueprints", json={"mode": "workflow", "title": "Serial", "graph": graph()}).json()
    root = created["branch_id"]
    before = branch(client, root)
    url = f"/api/branches/{root}/fork"
    inputs = ghost(node_id="print", active_seconds=450, engine_version="serial-week/1")
    payload = candidate(before, inputs, seconds=450)
    assert client.post(url, json={**payload, "synthesis": {**inputs, "engine_version":"routed-week/1"}}).status_code == 422
    result = client.post(url, json=payload)
    assert result.status_code == 201, result.text
    assert result.json()["graph"]["schema_version"] == 1
    assert lineage(client, "proposal").json()["synthesis"] == inputs
    child = branch(client, "proposal")
    ordinary = client.post("/api/branches/proposal/fork", json={
        "name": "Child without guard inputs", "child_id": "ordinary", "base_rev": child["rev"],
    })
    assert ordinary.status_code == 201
    assert lineage(client, "ordinary").json()["synthesis"] is None
    assert branch(client, root) == before


def test_ap_exception_reference_23_second_validation_step_across_restart(client):
    from fastapi.testclient import TestClient

    from axiom.main import create_app

    _, root = post(client, packet())
    before = branch(client, root)
    inputs = ghost(kind="assist", node_id="ap-exception", active_seconds=180, auto_pass_bps=7_500, review_seconds=90)
    response = client.post(f"/api/branches/{root}/fork", json=candidate(before, inputs, seconds=180, burden=23))
    assert response.status_code == 201, response.text
    with TestClient(create_app(client.app.state.settings)) as reopened:
        assert lineage(reopened, "proposal").json()["synthesis"] == inputs
        graph = branch(reopened, "proposal")["graph"]
        assert graph["nodes"][-1]["data"]["activeSeconds"] == 23
        assert graph["nodes"][-1]["data"]["resourceId"] == "reviewer"
        assert branch(reopened, root) == before


def test_old_database_upgrade_preserves_serial_and_probe_rows(tmp_path):
    from axiom import db as dbmod, probe_api, store
    from axiom.graph import GraphIn
    from test_migration_atomicity import v1_database

    path = v1_database(tmp_path / "before-synthesis.db")
    con = dbmod.connect(path)
    for version in range(2, 43):
        dbmod.apply_migration(con, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    con.close()
    db = dbmod.Database(path)
    graph = GraphIn.model_validate(packet()["graph"])
    key = store.create_blueprint(db, title="Before", mode="workflow", graph=graph)["branch_id"]
    probe_api._persist(db, key, probe_api.ProbeRecipe(
        version=1, base_rev=0, engine_version="routed-week/1", library_version="stress-library/3",
        faults=[{"kind":"half_capacity","node_id":"ap-reviewer"}], result_digest="c" * 16,
    ))
    with db.connection() as con:
        before = con.execute("SELECT graph_json FROM branches WHERE id=?", (key,)).fetchone()[0]
        saved = dict(con.execute("SELECT * FROM probe_pins WHERE branch_id=?", (key,)).fetchone())
    db.initialize()
    with db.connection() as con:
        assert before == con.execute("SELECT graph_json FROM branches WHERE id=?", (key,)).fetchone()[0]
        assert saved == dict(con.execute("SELECT * FROM probe_pins WHERE branch_id=?", (key,)).fetchone())
        assert con.execute("SELECT count(*) FROM synthesis_lineage").fetchone()[0] == 0
        assert con.execute("PRAGMA foreign_key_check").fetchall() == []


def test_malformed_synthesis_does_not_reflect_local_owner_or_extra_source(client):
    _, root = post(client, packet())
    payload = candidate(branch(client, root), ghost())
    secret = "Private intake excerpt"
    payload["synthesis"].update(fallback_owner="Reviewer\n" + secret, source=secret)
    refusal = client.post(f"/api/branches/{root}/fork", json=payload)
    assert refusal.status_code == 422 and secret not in refusal.text
    assert client.get("/api/branches/proposal").status_code == 404


@pytest.mark.parametrize("invalid", ["disputed", "zero_demand", "missing_pool", "two_pools", "unbound_step"])
def test_ordinary_fork_cannot_be_relabelled_as_synthesis_for_an_ineligible_source(client, invalid):
    graph = packet()["graph"]
    target = graph["nodes"][3]["data"]
    if invalid == "disputed":
        target["provenance"] = {"activeSeconds": "disputed"}
    if invalid == "zero_demand":
        graph["nodes"][0]["data"]["requestedUnits"] = 0
    if invalid == "missing_pool":
        target["resourceId"] = "absent"
    if invalid == "two_pools":
        graph["nodes"].append({**graph["nodes"][7], "id": "other"})
    if invalid == "unbound_step":
        graph["edges"] = [e for e in graph["edges"] if e["id"] != "ap-reviewer-standard"]
        target["resourceId"] = None
    created = client.post("/api/blueprints", json={"mode":"workflow", "title":"Partial", "graph":graph})
    assert created.status_code == 201
    key = created.json()["branch_id"]
    before = branch(client, key)
    result = client.post(f"/api/branches/{key}/fork", json=candidate(before, ghost()))
    assert result.status_code == 422
    assert client.get("/api/branches/proposal").status_code == 404
    assert branch(client, key) == before


@pytest.mark.parametrize("where", ["source", "new_step"])
def test_proposal_rejects_coordinates_outside_the_layout_safety_envelope(client, where):
    graph = packet()["graph"]
    if where == "source":
        graph["nodes"][3]["position"]["y"] = 10**25
    root = client.post("/api/blueprints", json={"mode":"workflow","title":"Layout","graph":graph}).json()["branch_id"]
    before = branch(client, root)
    payload = candidate(before, assistance(), burden=15)
    if where == "new_step":
        payload["graph"]["nodes"][-1]["position"]["x"] = -1_000_000_001
    assert client.post(f"/api/branches/{root}/fork", json=payload).status_code == 422
    assert branch(client, root) == before
