"""Studio import, provenance, observed baselines and revision-safe deletion."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import cli, db as dbmod, store
from axiom.config import Settings
from axiom.graph import GraphIn
from axiom.main import create_app
from test_migration_atomicity import v1_database

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "fixtures/studio/ap.axiom.json"


def packet():
    return json.loads(EXAMPLE.read_bytes())


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as instance:
        yield instance


def post(client, body):
    response = client.post("/api/studio/import", json=body)
    assert response.status_code == 201, response.text
    info = response.json()
    assert info["rev"] == 0
    return info["blueprint"]["id"], info["branch_id"]


def branch(client, key):
    return client.get(f"/api/branches/{key}").json()


def meta(client, bp, branch_id=None):
    where = {"branch_id": branch_id} if branch_id else {}
    response = client.get(f"/api/blueprints/{bp}/studio", params=where)
    assert response.status_code == 200, response.text
    return response.json()


def observed_packet():
    p = packet()
    data = p["graph"]["nodes"][2]["data"]
    data.update(order="observed", observedCases=[
        {"id": f"invoice-{i}", "route": "standard" if i < 8 else "exception"} for i in range(10)
    ])
    p["confidence"]["ap-split"]["observedCases"] = {
        "kind": "quoted", "source_label": "Queue", "source_excerpt": "Eight matches, then two exceptions."
    }
    return p


def test_schema_skill_and_cli_are_the_same_offline_contract(tmp_path, capsys):
    from axiom.studio import import_schema

    assert json.loads((ROOT / "schema/axiom-import-v1.schema.json").read_bytes()) == import_schema()
    skill = (ROOT / "skills/axiom-intake/SKILL.md").read_text(encoding="utf8")
    assert "axiom validate-import" in skill and "source_excerpt" in skill
    assert cli.main(["validate-import", str(EXAMPLE)]) == 0
    assert json.loads(capsys.readouterr().out)["valid"] is True
    invalid = tmp_path / "bad.axiom.json"
    invalid.write_text('{"version":1,"version":1,"title":"private draft"}', encoding="utf-8")
    assert cli.main(["validate-import", str(invalid)]) != 0
    error = capsys.readouterr().err
    assert "duplicate" in error.lower() and "private draft" not in error
    assert cli.main(["validate-import", str(tmp_path / "missing")]) != 0


def test_assumed_import_reopens_on_disk_and_remains_editable(client):
    p = packet()
    bp, root = post(client, p)
    created = meta(client, bp)
    assert created["ground_truth_branch_id"] is None
    assert created["meta"]["domain_kpis"] == p["domain_kpis"]
    assert created["meta"]["shadow_work"] == p["shadow_work"]
    assert created["meta"]["node_context"] == p["node_context"]
    graph = branch(client, root)["graph"]
    assert graph["schema_version"] == 2
    assert graph["nodes"][0]["data"]["provenance"]["requestedUnits"] == "assumed"
    assert graph["nodes"][0]["data"]["provenance"]["unitPriceCents"] == "unknown"
    assert client.put(f"/api/branches/{root}", json={"base_rev": 0, "graph": graph}).status_code == 200
    with TestClient(create_app(client.app.state.settings)) as reopened:
        assert meta(reopened, bp) == created


@pytest.mark.parametrize("fault", [
    "unknown", "wrong_version", "boolean_version", "graph_v1", "bad_edge", "flow_gap",
    "missing_field", "false_missing", "no_excerpt", "context_gap", "context_extra",
    "wrong_pool", "wrong_unit", "formula", "one_kpi", "duplicate_kpi", "one_loop",
    "bad_shadow", "bad_staff", "foreign_claim", "count_mismatch", "duplicate_observed",
])
def test_bad_packets_refuse_before_creating_any_project(client, fault):
    p = observed_packet() if fault == "duplicate_observed" else packet()
    graph = p["graph"]
    if fault == "unknown": p["secret"] = "private word"
    if fault == "wrong_version": p["version"] = 2
    if fault == "boolean_version": p["version"] = True
    if fault == "graph_v1": graph["schema_version"] = 1
    if fault == "bad_edge": graph["edges"][0]["target"] = "absent"
    if fault == "flow_gap": del graph["edges"][0]
    if fault == "missing_field": del p["confidence"]["ap-demand"]["requestedUnits"]
    if fault == "false_missing": p["confidence"]["ap-demand"]["requestedUnits"] = {"kind": "missing"}
    if fault == "no_excerpt": p["confidence"]["ap-demand"]["requestedUnits"] = {"kind": "quoted", "source_label": "private word"}
    if fault == "context_gap": del p["node_context"]["ap-demand"]
    if fault == "context_extra": p["node_context"]["absent"] = p["node_context"]["ap-demand"]
    if fault == "wrong_pool": p["domain_kpis"][1]["pool_id"] = "absent"
    if fault == "wrong_unit": p["domain_kpis"][0]["unit"] = "currency"
    if fault == "formula": p["domain_kpis"][0]["binding"] = "1 + 1"
    if fault == "one_kpi": p["domain_kpis"].pop()
    if fault == "duplicate_kpi": p["domain_kpis"][1] = p["domain_kpis"][0]
    if fault == "one_loop": p["shadow_work"].pop()
    if fault == "bad_shadow": p["shadow_work"][0]["node_id"] = "absent"
    if fault == "bad_staff": p["staffing"]["constraint_id"] = "ap-demand"
    if fault == "foreign_claim": graph["nodes"][0]["data"]["fieldMeta"] = {"requestedUnits":{"claimId":"other"}}
    if fault == "count_mismatch": graph["nodes"][2]["data"]["exceptionCases"] = 3
    if fault == "duplicate_observed":
        obs = graph["nodes"][2]["data"]["observedCases"]
        obs[1]["id"] = obs[0]["id"]
    r = client.post("/api/studio/import", json=p)
    assert r.status_code == 422 and "private word" not in r.text
    with client.app.state.database.connection() as con:
        assert con.execute("SELECT count(*) FROM blueprints").fetchone()[0] == 0


def test_invalid_raw_json_is_bounded_and_never_echoed(client):
    for raw in (b'{"version":1,"version":1}', b'{"version":NaN}', b'{"title":"private word"}', b'\xff'):
        r = client.post("/api/studio/import", content=raw, headers={"content-type": "application/json"})
        assert r.status_code == 422 and "private word" not in r.text
    assert client.post("/api/studio/import", content=b" " * (4 * 1024 * 1024 + 1),
                       headers={"content-type": "application/json"}).status_code == 413


def test_import_transaction_rolls_back_blueprint_branch_and_private_quotes(client):
    with client.app.state.database.write() as con:
        con.execute("""CREATE TRIGGER refuse_test BEFORE INSERT ON studio_imports
                       BEGIN SELECT RAISE(ABORT, 'injected refusal'); END""")
    assert client.post("/api/studio/import", json=observed_packet()).status_code == 409
    with client.app.state.database.connection() as con:
        for table in ("blueprints", "branches", "sources", "studio_imports"):
            assert con.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_quoted_values_have_private_provenance_but_edits_lose_attestation(client):
    p = packet()
    p["confidence"]["ap-demand"]["requestedUnits"] = {
        "kind": "quoted", "source_label": "Inbox", "source_excerpt": "LOCAL ONLY: ten invoices"
    }
    bp, root = post(client, p)
    data = meta(client, bp)
    assert data["ground_truth_branch_id"] is None
    assert "LOCAL ONLY" not in json.dumps(data)
    quote = data["meta"]["confidence"]["ap-demand"]["requestedUnits"]
    source = client.get(f"/api/sources/{quote['source_id']}").json()
    assert source["share_scope"] == "private" and "LOCAL ONLY" in source["text"]
    envelope = client.get(f"/api/blueprints/{bp}/outward-envelope?destination=print&branch_id={root}")
    assert envelope.status_code == 200 and "LOCAL ONLY" not in envelope.text
    assert envelope.json()["restricted"] is True
    graph = branch(client, root)["graph"]
    d = graph["nodes"][0]["data"]
    assert d["provenance"]["requestedUnits"] == "observed"
    d["requestedUnits"] = 11
    graph["nodes"][2]["data"]["standardCases"] = 9
    fork = client.post(f"/api/branches/{root}/fork", json={
        "child_id": "what-if", "base_rev": 0, "name": "Test", "graph": graph})
    assert fork.status_code == 201
    modified = meta(client, bp, "what-if")["meta"]["confidence"]["ap-demand"]["requestedUnits"]
    assert modified == {"kind":"base_rate", "modified":True}
    assert branch(client, "what-if")["graph"]["nodes"][0]["data"]["provenance"]["requestedUnits"] == "assumed"
    assert meta(client, bp)["meta"]["confidence"]["ap-demand"]["requestedUnits"] == quote
    assert client.put(f"/api/branches/{root}", json={"base_rev":0, "graph":graph}).status_code == 200
    assert meta(client, bp)["meta"]["confidence"]["ap-demand"]["requestedUnits"] == modified
    assert client.get(f"/api/blueprints/{bp}/studio?branch_id=absent").status_code == 404


def test_observed_import_locks_only_the_ground_truth_and_allows_atomic_forks(client):
    bp, root = post(client, observed_packet())
    assert meta(client, bp)["ground_truth_branch_id"] == root
    graph = branch(client, root)["graph"]
    graph["nodes"][0]["data"]["unitPriceCents"] = 25
    save = client.put(f"/api/branches/{root}", json={"graph":graph, "base_rev":0})
    assert save.status_code == 409 and save.json()["code"] == "ground_truth_locked"
    assert branch(client, root)["rev"] == 0
    body = {"name":"Test", "child_id":"child", "base_rev":0, "graph":graph}
    assert client.post(f"/api/branches/{root}/fork", json=body).status_code == 201
    assert client.put("/api/branches/child", json={"graph":graph, "base_rev":0}).status_code == 200
    assert branch(client, root)["graph"]["nodes"][0]["data"]["unitPriceCents"] is None


def test_delete_requires_expected_revision_and_no_descendant_or_history(client):
    bp, root = post(client, packet())
    assert client.delete(f"/api/branches/{root}?base_rev=0").status_code == 409
    for parent, child in ((root, "variant"), ("variant","leaf")):
        r = client.post(f"/api/branches/{parent}/fork", json={"child_id":child, "name":"Alt", "base_rev":0})
        assert r.status_code == 201
    assert client.delete("/api/branches/leaf").status_code == 422
    assert client.delete("/api/branches/variant?base_rev=0").status_code == 409
    assert client.delete("/api/branches/leaf?base_rev=1").status_code == 409
    assert client.delete("/api/branches/leaf?base_rev=0").json() == {"deleted":True,"parent_id":"variant"}
    assert client.delete("/api/branches/leaf?base_rev=0").status_code == 404
    session = {"session_id":"practice", "branch_id":"variant", "answers":{}, "marks":{}, "notes":{},
               "unanswered":"", "next_evidence":"", "outcome":"not yet observed", "record":None}
    assert client.put(f"/api/blueprints/{bp}/protocol-session", json=session).is_success
    assert client.delete("/api/branches/variant?base_rev=0").status_code == 409
    assert branch(client, "variant")["parent_id"] == root


@pytest.mark.parametrize("fault", [
    "too_many_intake_steps", "negative_time", "overlong", "batch", "setup", "rework",
    "missing_gate", "overwritten_field", "tag_without_field", "empty_time",
])
def test_unsupported_execution_paths_do_not_pass_import(client, fault):
    p = packet()
    card = p["graph"]["nodes"][1]["data"]
    if fault == "too_many_intake_steps":
        import copy

        extra = copy.deepcopy(p["graph"]["nodes"][1])
        extra["id"] = "extra"
        p["graph"]["nodes"].append(extra)
        p["confidence"]["extra"] = p["confidence"]["ap-intake"]
        p["node_context"]["extra"] = p["node_context"]["ap-intake"]
        p["graph"]["edges"][0]["target"] = "extra"
        p["graph"]["edges"].append({"id":"x", "source":"extra", "target":"ap-intake", "relation":"flows_to"})
    if fault == "negative_time": card["activeSeconds"] = -1
    if fault == "overlong": card["activeSeconds"] = 86_401
    if fault == "empty_time": card["activeSeconds"] = 0
    if fault in ("batch", "setup", "rework"):
        field = {"batch":"batchSize", "setup":"setupSeconds", "rework":"reworkBps"}[fault]
        card[field] = 2
        p["confidence"]["ap-intake"][field] = {"kind":"base_rate"}
    if fault == "missing_gate": p["graph"]["nodes"][2]["data"]["holdGate"] = "unknown"
    if fault == "overwritten_field": card["provenance"] = {"activeSeconds":"observed"}
    if fault == "tag_without_field": card["provenance"] = {"madeUp":"assumed"}
    assert client.post("/api/studio/import", json=p).status_code == 422


def test_metadata_rejects_stale_branch_reads(client):
    bp, root = post(client, packet())
    url = f"/api/blueprints/{bp}/studio?branch_id={root}&base_rev=0"
    graph = branch(client, root)["graph"]
    assert client.get(url).status_code == 200
    assert client.put(f"/api/branches/{root}", json={"base_rev":0, "graph":graph}).status_code == 200
    stale = client.get(url)
    assert stale.status_code == 409 and stale.json()["code"] == "revision_conflict"


def test_csv_locks_existing_notebook_only_after_commit(client):
    from test_import_depth import commit, preview

    graph = {"schema_version":1, "nodes":[], "edges":[]}
    result = client.post("/api/blueprints", json={"title":"Old", "mode":"business", "graph":graph}).json()
    bp, root = result["blueprint"]["id"], result["branch_id"]
    text = "case,step,item,qty,price,at,clerk\nA1,open,unit,1,10.00,2026-01-01T09:00:00,Clerk"
    assert preview(client, bp, text)["totals"]["imported"] == 1
    assert meta(client, bp) == {"meta":None, "ground_truth_branch_id":None}
    commit(client, bp, text)
    assert meta(client, bp) == {"meta":None, "ground_truth_branch_id":root}
    refusal = client.put(f"/api/branches/{root}", json={"base_rev":0, "graph":graph})
    assert refusal.status_code == 409 and refusal.json()["code"] == "ground_truth_locked"
    with pytest.raises(sqlite3.IntegrityError, match="ground truth is immutable"):
        with client.app.state.database.write() as con:
            con.execute("UPDATE branches SET graph_json='{}' WHERE id=?", (root,))
    assert branch(client, root)["rev"] == 0


def test_defaults_fill_typed_ports_without_accepting_mismatched_handles(client):
    p = packet()
    wire = p["graph"]["edges"][0]
    wire.pop("sourceHandle")
    wire.pop("targetHandle")
    _, root = post(client, p)
    stored = branch(client, root)["graph"]["edges"][0]
    assert stored["sourceHandle"] == "volume_out" and stored["targetHandle"] == "volume_in"
    wire["sourceHandle"] = "resource_out"
    assert client.post("/api/studio/import", json=p).status_code == 422


def test_legacy_synthetic_seeds_are_not_observations_but_sources_take_priority(tmp_path):
    path = v1_database(tmp_path / "legacy-seeds.db")
    con = dbmod.connect(path)
    for version in range(2, 41):
        dbmod.apply_migration(con, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    con.close()
    db = dbmod.Database(path)
    cases = observed_packet()["graph"]
    split = cases["nodes"][2]["data"]
    for i, row in enumerate(split["observedCases"]):
        row["id"] = f"CASE-S{i+1}" if i < 8 else f"CASE-E{i-7}"

    def make():
        return store.create_blueprint(
            db, title="Orders", mode="business", graph=GraphIn.model_validate(cases),
        )["branch_id"]

    placeholder = make()
    split["observedCases"][0]["source"] = "Log line 1"
    with_source = make()
    split["observedCases"][0].pop("source")
    split["provenance"] = {"observedCases":"observed"}
    confirmed = make()
    split.pop("provenance")
    split["observedCases"][1]["id"] = "CASE-S15"
    not_generated = make()
    db.initialize()
    db.initialize()
    with db.connection() as connection:
        protected = {row[0] for row in connection.execute("SELECT branch_id FROM studio_ground_truth")}
    assert protected == {with_source, confirmed, not_generated}
    assert store.save_branch(db, placeholder, 0, GraphIn.model_validate(packet()["graph"]))["rev"] == 1


def test_arbitrary_case_ids_on_a_new_manual_scenario_are_not_proof(client):
    bp, root = post(client, packet())
    graph = observed_packet()["graph"]
    graph["nodes"][2]["data"]["provenance"] = {"observedCases":"assumed"}
    response = client.put(f"/api/branches/{root}", json={"base_rev":0, "graph":graph})
    assert response.status_code == 200 and response.json().get("ground_truth_branch_id") is None
    assert meta(client, bp)["ground_truth_branch_id"] is None
    assert client.put(f"/api/branches/{root}", json={"base_rev":1, "graph":packet()["graph"]}).status_code == 200


@pytest.mark.parametrize("fault", ["duplicate", "blank", "count", "order"])
def test_invalid_confirmation_cannot_trap_a_baseline(client, fault):
    bp, root = post(client, packet())
    graph = observed_packet()["graph"]
    split = graph["nodes"][2]["data"]
    split["provenance"] = {"observedCases":"observed"}
    if fault == "duplicate": split["observedCases"][0]["id"] = split["observedCases"][1]["id"]
    if fault == "blank": split["observedCases"][0]["id"] = "   "
    if fault == "count": graph["nodes"][0]["data"]["requestedUnits"] = 12
    if fault == "order": split["order"] = "standard_first"
    response = client.put(f"/api/branches/{root}", json={"base_rev":0,"graph":graph})
    assert response.status_code == 422
    assert meta(client, bp)["ground_truth_branch_id"] is None
    assert branch(client, root)["rev"] == 0


def test_sourced_observed_root_ground_truth_reads_through_normal_blueprint_api(client):
    p = observed_packet()
    p["graph"]["nodes"][2]["data"]["observedCases"][0]["source"] = "Log line 1"
    create = client.post("/api/blueprints", json={"title":"Old external", "mode":"workflow", "graph":p["graph"]})
    assert create.status_code == 201
    bp, root = create.json()["blueprint"]["id"], create.json()["branch_id"]
    assert meta(client, bp) == {"meta":None, "ground_truth_branch_id":root}
    assert client.put(f"/api/branches/{root}", json={"base_rev":0,"graph":packet()["graph"]}).status_code == 409
    fork = client.post(f"/api/branches/{root}/fork", json={"child_id":"child", "name":"Edit", "base_rev":0})
    assert fork.status_code == 201
    assert meta(client, bp, "child")["ground_truth_branch_id"] == root
    assert client.put("/api/branches/child", json={"base_rev":0,"graph":packet()["graph"]}).status_code == 200
    assert branch(client, root)["rev"] == 0


def test_fork_refuses_invalid_or_foreign_revisions_before_any_write(client):
    _, root = post(client, packet())
    too_large = 1 << 90
    response = client.post(f"/api/branches/{root}/fork", json={
        "child_id":"invalid", "name":"Too old", "base_rev":too_large, "graph":packet()["graph"],
    })
    assert response.status_code == 422
    assert client.get("/api/branches/invalid").status_code == 404
    assert branch(client, root)["rev"] == 0


def test_migrated_raw_observations_lock_without_locking_plain_scenarios(tmp_path):
    path = v1_database(tmp_path / "pre-what-if.db")
    con = dbmod.connect(path)
    for version in range(2, 41):
        dbmod.apply_migration(con, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    con.close()
    db = dbmod.Database(path)
    raw = GraphIn.model_validate(observed_packet()["graph"])
    scenario = GraphIn.model_validate(packet()["graph"])
    observed = store.create_blueprint(db, title="Imported legacy cases", mode="workflow", graph=raw)
    ordinary = store.create_blueprint(db, title="Assumed cases", mode="workflow", graph=scenario)
    real, synthetic = observed["branch_id"], ordinary["branch_id"]
    original = store.get_branch(db, real)
    db.initialize()
    assert store.get_branch(db, real) == original
    with db.connection() as con:
        assert [row[0] for row in con.execute("SELECT branch_id FROM studio_ground_truth")] == [real]
        assert con.execute("PRAGMA foreign_key_check").fetchall() == []
    assert store.save_branch(db, synthetic, 0, scenario)["rev"] == 1
    with pytest.raises(sqlite3.IntegrityError, match="ground truth is immutable"):
        with db.write() as con:
            con.execute("UPDATE branches SET graph_json='{}',rev=rev+1 WHERE id=?", (real,))
    child = store.fork_branch(db, real, child_id="draft", base_rev=0, name="What-If", graph=scenario)
    assert child["parent_rev"] == 0 and child["rev"] == 0
    assert store.save_branch(db, "draft", 0, raw)["rev"] == 1
    assert store.get_branch(db, real) == original


@pytest.mark.parametrize("explicitly_empty", [False, True])
def test_first_observation_save_announces_lock_and_subsequent_edits_require_fork(client, explicitly_empty):
    p = packet()
    if explicitly_empty:
        p["graph"]["nodes"][2]["data"]["observedCases"] = None
        p["confidence"]["ap-split"]["observedCases"] = {"kind":"missing"}
    bp, root = post(client, p)
    observed = observed_packet()["graph"]
    observed["nodes"][2]["data"]["provenance"] = {"observedCases":"observed"}
    url = f"/api/branches/{root}"
    saved = client.put(url, json={"base_rev":0, "graph":observed})
    assert saved.status_code == 200 and saved.json()["ground_truth_branch_id"] == root
    current = meta(client, bp)
    assert current["ground_truth_branch_id"] == root
    assert "observedCases" not in current["meta"]["confidence"]["ap-split"]
    assert branch(client, root)["graph"]["nodes"][2]["data"]["provenance"]["observedCases"] == "observed"
    edit = client.put(url, json={"base_rev":1, "graph":packet()["graph"]})
    assert edit.status_code == 409 and edit.json()["code"] == "ground_truth_locked"
    before = branch(client, root)
    stale = client.post(url + "/fork", json={
        "child_id":"stale", "name":"Stale", "base_rev":0, "graph":packet()["graph"],
    })
    assert stale.status_code == 409 and stale.json()["code"] == "revision_conflict"
    assert client.get("/api/branches/stale").status_code == 404
    assert branch(client, root) == before


def test_replay_of_what_if_fork_is_exact_and_cannot_acknowledge_other_work(client):
    _, root = post(client, observed_packet())
    before = branch(client, root)
    graph = packet()["graph"]
    body = {"child_id":"variant", "name":"What-If", "base_rev":0, "graph":graph}
    url = f"/api/branches/{root}/fork"
    first = client.post(url, json=body)
    assert first.status_code == 201
    retry = client.post(url, json=body)
    assert retry.status_code == 201 and retry.json()["replayed"] is True
    changed = packet()["graph"]
    changed["nodes"][0]["data"]["unitPriceCents"] = 275
    for patch in ({"name":"Other"}, {"graph":changed}, {"graph":None}):
        assert client.post(url, json={**body, **patch}).status_code == 409
    assert branch(client, "variant") == first.json()
    assert client.put("/api/branches/variant", json={"base_rev":0, "graph":changed}).status_code == 200
    assert client.post(url, json=body).status_code == 409
    assert branch(client, root) == before


def test_upgrade_from_39_preserves_unannotated_notebooks(tmp_path):
    path = v1_database(tmp_path / "old.db")
    con = dbmod.connect(path)
    for version in range(2, 40):
        dbmod.apply_migration(con, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    con.close()
    db = dbmod.Database(path)
    created = store.create_blueprint(db, title="Original", mode="business", graph=GraphIn())
    bp, root = created["blueprint"]["id"], created["branch_id"]
    before = store.get_branch(db, root)
    db.initialize()
    db.initialize()
    assert store.get_branch(db, root) == before
    with db.connection() as con:
        assert con.execute("PRAGMA user_version").fetchone()[0] == dbmod.SCHEMA_VERSION
        assert con.execute("PRAGMA foreign_key_check").fetchall() == []
        assert con.execute("SELECT COUNT(*) FROM studio_imports WHERE blueprint_id=?", (bp,)).fetchone()[0] == 0


def test_legacy_process_serialization_omits_queue_measurement_entirely(client):
    from hashlib import sha256
    from axiom.graph import dump_graph
    from axiom.studio import parse_packet

    original = parse_packet(EXAMPLE.read_bytes()).graph
    encoded = dump_graph(original).encode()
    # Computed against unmodified Phase 2 importer and graph serializer.
    assert sha256(encoded).hexdigest() == "5bc8289af76a82c1b5d43cf6940cc69bc3d19305e5db9c4abf36c169502c8389"
    _, root = post(client, packet())
    assert "queueWaitSeconds" not in branch(client, root)["graph"]["nodes"][1]["data"]


@pytest.mark.parametrize("wait,kind", [(None, "missing"), (0, "base_rate"), (1_000_000_000, "quoted")])
def test_queue_time_is_optional_confidence_bound_and_never_an_elapsed_estimate(client, wait, kind):
    p = packet()
    node = p["graph"]["nodes"][1]
    node["data"]["queueWaitSeconds"] = wait
    tags = p["confidence"][node["id"]]
    assert client.post("/api/studio/import", json=p).status_code == 422
    tags["queueWaitSeconds"] = {"kind": kind}
    if kind == "quoted":
        tags["queueWaitSeconds"].update(source_label="Timing study", source_excerpt="Private queue observation")
    bp, root = post(client, p)
    graph = branch(client, root)["graph"]
    assert graph["nodes"][1]["data"]["queueWaitSeconds"] == wait
    state = meta(client, bp)
    assert "Private queue observation" not in json.dumps(state)
    tag = state["meta"]["confidence"][node["id"]]["queueWaitSeconds"]
    assert tag["kind"] == kind and ("source_id" in tag) == (kind == "quoted")
    graph["nodes"][1]["data"]["queueWaitSeconds"] = 17
    assert client.put(f"/api/branches/{root}", json={"base_rev": 0, "graph": graph}).status_code == 200
    modified = meta(client, bp)["meta"]["confidence"][node["id"]]["queueWaitSeconds"]
    assert modified == {"kind": "base_rate", "modified": True}
    assert branch(client, root)["graph"]["nodes"][1]["data"]["provenance"]["queueWaitSeconds"] == "assumed"


@pytest.mark.parametrize("wait", [-1, 1_000_000_001, 0.25, "600", True])
def test_queue_measurement_refuses_lossy_or_out_of_bounds_data(client, wait):
    p = packet()
    p["graph"]["nodes"][1]["data"]["queueWaitSeconds"] = wait
    p["confidence"]["ap-intake"]["queueWaitSeconds"] = {"kind": "base_rate"}
    with pytest.raises(ValueError):
        GraphIn.model_validate(p["graph"])
    assert client.post("/api/studio/import", json=p).status_code == 422
