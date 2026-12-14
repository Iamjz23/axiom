"""E10: the two split plan is an explicit variant, never a new reading of old data."""
from __future__ import annotations

import copy
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from axiom import replay, store
from axiom.config import Settings
from axiom.errors import ApiProblem
from axiom.graph import GraphIn, dump_graph
from axiom.main import create_app

STUDIO = Path(__file__).parents[2] / "fixtures" / "studio"
PLAN = "routed-week/2"
ALL = [7, 1, 0, 1, 1, 0, 0, 0, 0]


def v2():
    return json.loads((STUDIO / "ap.axiom.json").read_bytes())["graph"]


def plan():
    return json.loads((STUDIO / "ap-plan.graph.json").read_bytes())


def cards(graph):
    return {n["id"]: n["data"] for n in graph["nodes"]}


def draft():
    # The two stages are not connected: a valid draft, NOT an executable plan.
    g = v2()
    g["schema_version"] = 3
    g["nodes"].append({
        "id":"ap-approval", "type":"card", "position":{"x":0,"y":0},
        "data":{"family":"decision","title":"Signoff","attribute":"approval",
                "standardWhen":"ordinary", "missing":"hold", "holdGate":"authorized_release",
                "holdPlacement":"before_exception", "order":"standard_first",
                "standardCases":8,"exceptionCases":2,"missingCases":0,
                "jointCounts":{"ss":7,"se":1,"es":1,"ee":1}},
    })
    return g


def test_v3_changes_neither_legacy_bytes_nor_public_intake():
    from axiom.studio import import_schema
    old = v2()
    assert "jointCounts" not in dump_graph(GraphIn.model_validate(old))
    assert "jointCounts" not in json.dumps(import_schema())
    for value in (None, {"ss":7,"se":1,"es":1,"ee":1}):
        cards(old)["ap-split"]["jointCounts"] = value
        with pytest.raises(ValidationError):
            GraphIn.model_validate(old)
    assert GraphIn.model_validate(draft()).schema_version == 3


@pytest.mark.parametrize("bad", [True, 1.0, -1, 10_001, "8", None])
def test_plan_joint_counts_are_bounded_typed_cells(bad):
    g = draft()
    GraphIn.model_validate(g)
    cards(g)["ap-approval"]["jointCounts"]["ss"] = bad
    with pytest.raises(ValidationError):
        GraphIn.model_validate(g)


@pytest.mark.parametrize("bad", [False, True, 1.0, 2.0, 3.0, 4.0, "3", "4", 5])
def test_graph_format_not_coerced(bad):
    with pytest.raises(ValidationError):
        GraphIn.model_validate({"schema_version":bad})


def test_cells_require_all_and_only_joint_coordinates():
    g = draft()
    GraphIn.model_validate(g)
    h = cards(g)["ap-approval"]["jointCounts"]
    h["probability"] = 1
    with pytest.raises(ValidationError):
        GraphIn.model_validate(g)
    del h["probability"], h["se"]
    with pytest.raises(ValidationError):
        GraphIn.model_validate(g)


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c:
        yield c


def root(client, graph=None):
    r = client.post("/api/blueprints", json={"title":"Plan","mode":"business","graph":graph or v2()})
    assert r.status_code == 201, r.text
    return r.json()["blueprint"]["id"], r.json()["branch_id"]


def fork(client, parent, graph=None, key="plan", *, rev=0, **opts):
    body = {"child_id":key, "name":"Modeled", "base_rev":rev, **opts}
    if graph is not None:
        body["graph"] = graph
    return client.post(f"/api/branches/{parent}/fork", json=body)


def branch(client, key):
    return client.get(f"/api/branches/{key}").json()


def save(client, graph, rev=0, key="plan", **opts):
    return client.put(f"/api/branches/{key}", json={"base_rev":rev, "graph":graph, **opts})


def test_explicit_opt_in_only_no_stale_parent_no_in_place(client):
    _, parent = root(client)
    _, serial = root(client, {"schema_version":1})
    before = branch(client, parent)
    response = client.post("/api/blueprints", json={"title":"No", "mode":"business", "graph":draft()})
    assert response.status_code == 409
    for source, g, opts in [
        (parent,draft(),{}), (serial,draft(),{"upgrade":PLAN}),
        (parent,v2(),{"upgrade":PLAN}), (parent,None,{"upgrade":PLAN}),
        (parent,draft(),{"upgrade":PLAN,"rev":1}),
    ]:
        assert fork(client, source, g, **opts).status_code == 409
    assert fork(client, parent, draft(), upgrade="routed-week/3").status_code == 409
    assert fork(client, parent, draft(), upgrade="routed-week/4").status_code == 422
    assert fork(client, parent, draft(), upgrade=None).status_code == 422
    assert client.get("/api/branches/plan").status_code == 404
    assert branch(client,parent) == before
    assert save(client, draft(), key=parent).status_code == 409
    assert fork(client, parent, key="old").status_code == 201
    assert save(client, draft(), key="old", command_id="e"*32).status_code == 409
    assert branch(client,"old")["rev"] == 0
    assert branch(client,parent) == before


def test_opt_in_draft_reopens_exact_fork_retry_and_save_recover(client):
    _, parent = root(client)
    response = fork(client, parent, draft(), upgrade=PLAN)
    assert response.status_code == 201, response.text
    assert fork(client, parent, draft(), upgrade=PLAN).json()["replayed"]
    assert fork(client, parent, draft()).status_code == 409
    saved = branch(client, "plan")
    assert saved["parent_id"] == parent and saved["parent_rev"] == 0
    assert saved["graph"]["schema_version"] == 3
    assert cards(saved["graph"])["ap-approval"]["jointCounts"] == {"ss":7,"se":1,"es":1,"ee":1}
    assert fork(client, "plan", v2(), key="back").status_code == 409
    assert fork(client, "plan", key="new").json()["graph"] == saved["graph"]
    assert fork(client, "plan", draft(), key="again",upgrade=PLAN).status_code == 409
    assert save(client, v2(), command_id="a"*32).status_code == 409
    g = draft()
    cards(g)["ap-approval"]["jointCounts"] = None
    assert save(client, g, command_id="a"*32).json()["rev"] == 1
    assert save(client, g, command_id="a"*32).json()["replayed"]
    assert branch(client,"plan")["rev"] == 1
    assert fork(client, parent, draft(), upgrade=PLAN).status_code == 409
    assert branch(client,parent)["rev"] == 0


def test_historical_global_gate_cannot_become_exception_only(client):
    old = v2()
    gate = {"id":"authorized_release","state":"fail"}
    cards(old)["ap-demand"]["gates"] = [gate]
    _, parent = root(client, old)
    child = draft()
    cards(child)["ap-demand"]["gates"] = [gate]
    assert fork(client,parent,child,upgrade=PLAN).status_code == 409
    assert client.get("/api/branches/plan").status_code == 404
    for name in ("delivery_window","repeat"):
        altered = draft()
        if name == "repeat":
            cards(altered)["ap-split"]["holdGate"] = name
        cards(altered)["ap-approval"]["holdGate"] = name
        assert fork(client,parent,altered,upgrade=PLAN).status_code == 409


@pytest.mark.parametrize("engine",["serial-week/1","routed-week/1"])
@pytest.mark.parametrize("first",[True,False])
def test_v3_even_an_incomplete_draft_never_dispatches_via_an_older_solver(engine, first):
    old, new = json.dumps(v2()), json.dumps({"schema_version":3,"nodes":[],"edges":[]})
    with pytest.raises(ApiProblem, match=".*") as ex:
        store.check_engine_matches_boards(engine, new if first else old, old if first else new)
    assert ex.value.code == "engine_board_mismatch"


def test_no_caller_supplied_engine_version_upgrade_on_old_candidate():
    with pytest.raises(ApiProblem) as ex:
        store.check_engine_matches_boards(PLAN, json.dumps(v2()), json.dumps(v2()))
    assert ex.value.code == "engine_board_mismatch"


def observed():
    g = plan()
    for name, sequence in (("ap-split", "ssssssssee"), ("ap-approval", "ssssssseue")):
        data = cards(g)[name]
        data.update(standardCases=None,exceptionCases=None,missingCases=None,order="observed")
        data.pop("jointCounts", None)
        data["observedCases"] = [
            {"id":f"private-row-{i}", "source":"private-line-07",
             "route":{"s":"standard","e":"exception","u":"unknown"}[code]}
            for i,code in enumerate(sequence)
        ]
    return g


def test_pair_terms_are_order_sensitive_and_independent_of_card_order():
    for graph, expected in [(plan(), ALL), (observed(), [7,1,0,0,1,1,0,0,0])]:
        graph["nodes"].reverse()
        graph["edges"].reverse()
        terms, cells = store.resolve_run_terms(json.dumps(graph), metric="throughput", engine_version=PLAN)
        assert cells == expected and sum(cells) == terms["requested_units"] == 10


@pytest.mark.parametrize("bad", ["unaligned","duplicated","unknown","mix","no_joint","wrong_joint",
                                 "wrong_rows","wrong_cols","wrong_demand","missing","order","misplaced"])
def test_unresolved_joint_is_saved_but_not_replayed(client, bad):
    bp, parent = root(client)
    g = observed() if bad in ("unaligned","duplicated","unknown","mix") else plan()
    a, b = [cards(g)[k] for k in ("ap-split","ap-approval")]
    if bad == "unaligned":
        b["observedCases"].reverse()
    elif bad == "duplicated":
        for card in (a,b):
            card["observedCases"][0]["id"] = card["observedCases"][1]["id"]
    elif bad == "unknown":
        b["missing"] = None
    elif bad == "mix":
        a["order"] = "standard_first"
    elif bad == "no_joint":
        del b["jointCounts"]
    elif bad == "wrong_joint":
        b["jointCounts"]["ss"] = 8
    elif bad == "wrong_rows":
        a.update(standardCases=9,exceptionCases=1)
    elif bad == "wrong_cols":
        b.update(standardCases=9,exceptionCases=1)
    elif bad == "wrong_demand":
        cards(g)["ap-demand"]["requestedUnits"] = 9
    elif bad == "missing":
        a["missingCases"] = 1
    elif bad == "order":
        a["order"] = "interleaved"
    else:
        a["jointCounts"] = b.pop("jointCounts")
    stored = fork(client, parent, g, upgrade=PLAN)
    assert stored.status_code == 201, stored.text
    r = client.post(url(bp)+"/preview",json=request(parent))
    assert r.status_code == 422 and r.json()["code"] == "plan_draft", r.text
    assert client.get(url(bp)).json()["items"] == []


def url(bp):
    return f"/api/blueprints/{bp}/decision-runs"


def request(parent):
    return {"baseline_branch_id":parent,"baseline_rev":0,"candidate_branch_id":"plan",
            "candidate_rev":0,"metric":"throughput","engine_version":PLAN,"evidence_manifest":[]}


def setup_plan(client, graph=None):
    bp, parent = root(client)
    response = fork(client, parent, graph or plan(), upgrade=PLAN)
    assert response.status_code == 201, response.text
    return bp, parent


@pytest.mark.parametrize("path",["studio","probe","outward","action"])
def test_legacy_operations_decline_plan_before_executing(client,path):
    bp, _ = setup_plan(client)
    if path == "studio":
        r = client.post("/api/branches/plan/studio-export/prepare",json={"base_rev":0,"format":"bundle"})
    elif path == "probe":
        r = client.get("/api/branches/plan/probes?base_rev=0")
    elif path == "outward":
        r = client.get(f"/api/blueprints/{bp}/outward-envelope?destination=print&branch_id=plan")
    else:
        r = client.post("/api/deconstruct",json={"request_id":"d1","blueprint_id":bp,"branch_id":"plan",
                                                 "base_rev":0,"args":{"topic":"Example"}})
    assert r.status_code == 422 and r.json()["code"] == "unsupported_plan_operation",r.text


@pytest.mark.parametrize("fault",["wrong_cells","wrong_metric","no_manifest","wrong_parent",
                                  "outside","planned","private","rev"])
def test_receipt_terms_do_not_come_from_the_caller(client, fault):
    bp, parent = setup_plan(client)
    req = request(parent)
    if fault == "wrong_cells": req.update(case_set=[8,2,0])
    if fault == "wrong_metric": req.update(metric="weekly_contribution_delta")
    if fault == "no_manifest": del req["evidence_manifest"]
    if fault == "planned": req["contract"] = {"approved":True}
    if fault == "wrong_parent":
        assert fork(client,parent,key="other").status_code == 201
        req.update(baseline_branch_id="other")
    if fault == "outside": req.update(baseline_branch_id=root(client)[1])
    if fault == "private":
        store.add_source(client.app.state.database,bp,title="t",text="Not permitted")
    if fault == "rev": req.update(candidate_rev=1)
    r = client.post(url(bp)+"/preview",json=req)
    assert r.status_code in (409,422,404), r.text
    assert "Not permitted" not in r.text
    assert client.get(url(bp)).json()["items"] == []


def preview(client,bp,parent):
    body = request(parent)
    response = client.post(url(bp)+"/preview",json=body)
    assert response.status_code == 200, response.text
    data = response.json()
    assert len(data["contract"]["plan_scope_sha256"]) == 64
    output = replay.evaluate(
        baseline_graph=json.dumps(data["baseline"]["graph"]),
        candidate_graph=json.dumps(data["candidate"]["graph"]),
        engine_version=PLAN,
    )
    return {**body,"expected_input_fingerprint":data["input_fingerprint"],
            "expected_policy_version":data["policy_version"],"case_set":data["case_set"],
            "contract":data["contract"], "output":output, "request_key":"opted-in-plan"}


def test_plan_roundtrip_absolute_result_only_real_runner(client):
    bp, parent = setup_plan(client, observed())
    payload = preview(client,bp,parent)
    answer = payload["output"]
    assert answer["comparable"] is False and answer["verdict"] == "undetermined" and answer["rows"] == []
    assert payload["case_set"] == answer["plan"]["case_set"] == [7,1,0,0,1,1,0,0,0]
    assert [trace[0] for trace in answer["plan"]["traces"]] == ["ss"]*7+["se","eu","ee"]
    assert "private-" not in json.dumps(answer)
    saved = client.post(url(bp),json=payload)
    assert saved.status_code==201, saved.text
    data = saved.json()
    assert data["verification_status"] == "verified"
    proof = data["verification"]["binding"]
    assert (proof["baseline_schema"],proof["candidate_schema"]) == (2,3)
    assert proof["engine"] == PLAN and proof["runner"] == replay.RUNNER_VERSION
    assert proof["candidate_sha256"] == replay.digest(data["candidate_snapshot"])
    assert proof["semantic_keys_sha256"] == replay.digest(sorted(answer))
    assert client.post(url(bp),json=payload).json()["id"] == data["id"]
    run_id = data["id"]
    replayed = client.post(f"/api/decision-runs/{run_id}/replay")
    assert replayed.status_code == 200, replayed.text
    assert replayed.json()["verification_status"] == "verified"
    trial = {k:"placeholder" for k in store.TRIAL_FIELDS}
    trial.update(basis="synthetic_example",measures=["throughput"],decision_run_id=run_id)
    with pytest.raises(ApiProblem) as denied:
        store.create_trial(client.app.state.database,bp,trial)
    assert denied.value.code == "unsupported_plan_operation"
    store.add_source(client.app.state.database,bp,title="private",text="New scope")
    assert client.post(url(bp),json=payload).status_code == 409
    assert client.post(f"/api/decision-runs/{run_id}/replay").status_code == 409


def test_real_runner_rejects_unsigned_overclaim_and_tampered_trace_without_writes(client):
    bp, parent = setup_plan(client)
    body = preview(client,bp,parent)
    for fault in ("trace","extra","unchecked","policy","absent","fake_counter","nested"):
        f = copy.deepcopy(body)
        if fault=="trace": f["output"]["plan"]["traces"][0][1]=4
        if fault=="extra": f["output"]["authority"]="approved"
        if fault=="unchecked": f["legacy_unchecked"]=True
        if fault=="policy": del f["expected_policy_version"]
        if fault=="absent": del f["expected_input_fingerprint"]
        if fault=="fake_counter": f["output"]["plan"]["case_set"]=[10]
        if fault=="nested": f["output"]["ledgers"]["candidate"]["approved"]=True
        r=client.post(url(bp),json=f)
        assert r.status_code in (409,422), (fault,r.text)
    assert not client.get(url(bp)).json()["items"]


def test_real_runner_permission_changes_during_replay_abort_freeze(client,monkeypatch):
    bp, parent = setup_plan(client)
    body = preview(client,bp,parent)
    check = replay.verify
    def changed(**kwargs):
        value=check(**kwargs)
        store.add_source(client.app.state.database,bp,title="late",text="No release")
        return value
    monkeypatch.setattr(replay,"verify",changed)
    result=client.post(url(bp),json=body)
    assert result.status_code==409 and "No release" not in result.text
    assert not client.get(url(bp)).json()["items"]


def test_scope_checks_multi_step_prefixes_and_rejects_padded_keys():
    graph = plan()
    step = copy.deepcopy(next(n for n in graph["nodes"] if n["id"]=="ap-intake"))
    step["id"]="first-check"
    graph["nodes"].append(step)
    lead = next(e for e in graph["edges"] if e["source"]=="ap-demand")
    graph["edges"].append({**lead,"id":"first-check-wire","source":"first-check"})
    lead["target"]="first-check"
    assert store.resolve_run_terms(json.dumps(graph),metric="throughput",engine_version=PLAN)[1] == ALL
    for e in graph["edges"]:
        if e["source"]=="first-check":
            e["target"]="first-check"
    with pytest.raises(ApiProblem):
        store.resolve_run_terms(json.dumps(graph),metric="throughput",engine_version=PLAN)
    graph=observed()
    for key in ("ap-split","ap-approval"):
        cards(graph)[key]["observedCases"][0]["id"]=" padded"
    with pytest.raises(ApiProblem):
        store.resolve_run_terms(json.dumps(graph),metric="throughput",engine_version=PLAN)


def test_manual_protocol_cannot_rebrand_absolute_plan_as_an_assessment(client):
    from axiom import protocol
    bp, _ = setup_plan(client)
    with pytest.raises(ApiProblem) as exc:
        protocol.save_session(client.app.state.database, bp, {
            "session_id":"s1","branch_id":"plan","answers":{},"marks":{},
            "notes":{},"unanswered":"","next_evidence":"","outcome":"paid pilot proposed",
        })
    assert exc.value.code=="unsupported_plan_operation"


def test_legacy_practice_and_assist_cannot_gain_an_authority_by_rewriting_a_gate(client):
    bp,parent = setup_plan(client)
    changed = plan()
    cards(changed)["ap-demand"]["gates"] = [{"id":"new_global","state":"fail"}]
    assert save(client,changed).status_code==200
    cards(changed)["ap-approval"]["holdGate"]="new_global"
    assert save(client,changed,rev=1).status_code==409
    assert branch(client,"plan")["rev"]==1


def test_plan_current_scope_required_even_for_retry_and_omitted_contract(client):
    bp,parent=setup_plan(client)
    body=preview(client,bp,parent)
    del body["contract"], body["case_set"]
    first=client.post(url(bp),json=body)
    assert first.status_code==201, first.text
    assert client.post(url(bp),json=body).json()["id"]==first.json()["id"]
    assert save(client,plan()).status_code==200
    assert client.post(url(bp),json=body).status_code==409


def test_real_runner_missing_does_not_publish_historical_unverified_plan(client,monkeypatch):
    bp,parent=setup_plan(client)
    body=preview(client,bp,parent)
    monkeypatch.setattr(replay,"available",lambda:False)
    assert client.post(url(bp),json=body).status_code==503
    assert not client.get(url(bp)).json()["items"]


@pytest.mark.parametrize("defect", ["expiry","policy","permitted","blocked","logs"])
def test_plan_refuses_malformed_permissions(client,monkeypatch,defect):
    from axiom import envelope
    bp,parent=setup_plan(client)
    original=envelope.read_envelope
    def damaged(*args,**kwargs):
        p=original(*args,**kwargs)
        if defect=="policy": p["policy_revision"]=False
        if defect=="permitted": p["permitted_fingerprint"]="refuse"
        if defect=="expiry": p["expires_at"]="2025-09-30T00:00:00Z"
        if defect=="blocked": p["blocked"]=None
        if defect=="logs": del p["logs"]
        return p
    monkeypatch.setattr(envelope,"read_envelope",damaged)
    assert client.post(url(bp)+"/preview",json=request(parent)).status_code==409
