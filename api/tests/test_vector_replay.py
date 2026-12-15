"""D2: atomic resources, exactly one explicit repeat and replay identity."""
import copy
import json
from unittest.mock import patch

import pytest
from pydantic import ValidationError

from axiom import replay, store
from axiom.errors import ApiProblem
from axiom.graph import GraphIn, dump_graph
from axiom.studio import import_schema
from test_plan_replay import (
    PLAN, STUDIO, branch, cards, client, fork, plan, preview, request, save,
    setup_plan, url, v2,
)

VECTOR = "routed-week/3"
CLAIM = {"resourceId":"translator", "activeSeconds":20, "rateCentsPerHour":3600}
RETRY = {"ordinal":8, "caseId":"se-1", "trigger":"verification_failed", "secondOutcome":"pass"}


def vector():
    return json.loads((STUDIO / "ap-joint.graph.json").read_bytes())


def joint(client, graph=None):
    bp, parent = setup_plan(client)
    r = fork(client,"plan",graph or vector(),key="joint",upgrade=VECTOR)
    assert r.status_code == 201, r.text
    return bp, parent


def inputs():
    return {**request("plan"), "candidate_branch_id":"joint", "engine_version":VECTOR}


def receipt(client, bp):
    req = inputs()
    r = client.post(url(bp)+"/preview",json=req)
    assert r.status_code == 200, r.text
    data = r.json()
    answer = replay.evaluate(baseline_graph=json.dumps(data["baseline"]["graph"]),
                             candidate_graph=json.dumps(data["candidate"]["graph"]),
                             engine_version=VECTOR)
    return {**req, "expected_input_fingerprint":data["input_fingerprint"],
            "expected_policy_version":data["policy_version"], "case_set":data["case_set"],
            "contract":data["contract"], "output":answer, "request_key":"joint-work"}


def test_v4_preserves_all_older_payloads_and_intake():
    for graph in (v2(),plan()):
        old = dump_graph(GraphIn.model_validate(graph))
        for key in ("extraResources","retryEvents"):
            assert key not in old
            assert key not in json.dumps(import_schema())
            for value in ([],None):
                cards(graph)["ap-intake"][key] = value
                with pytest.raises(ValidationError):
                    GraphIn.model_validate(graph)
                del cards(graph)["ap-intake"][key]
    graph = plan()
    graph["schema_version"] = 4
    for key in ("extraResources","retryEvents"):
        assert key not in dump_graph(GraphIn.model_validate(graph))
    cards(graph)["ap-file"].update(extraResources=[],retryEvents=[])
    assert cards(json.loads(dump_graph(GraphIn.model_validate(graph))))["ap-file"]["retryEvents"] == []


@pytest.mark.parametrize("bad", [
    {"extraResources":None}, {"retryEvents":None},
    {"extraResources":[{**CLAIM,"resourceId":""}]},
    {"extraResources":[{**CLAIM,"resourceId":" translator"}]},
    {"extraResources":[{**CLAIM,"activeSeconds":0}]},
    {"extraResources":[{**CLAIM,"activeSeconds":86401}]},
    {"extraResources":[{**CLAIM,"activeSeconds":False}]},
    {"extraResources":[{**CLAIM,"rateCentsPerHour":10**12 + 1}]},
    {"extraResources":[{**CLAIM,"rateCentsPerHour":-1}]},
    {"extraResources":[{"resourceId":"translator","activeSeconds":20}]},
    {"extraResources":[{**CLAIM,"state":"pass"}]},
    {"extraResources":[CLAIM,CLAIM]},
    {"extraResources":[{**CLAIM,"resourceId":"signer"}]},
    {"extraResources":[{**CLAIM,"resourceId":str(i)} for i in range(4)]},
    {"retryEvents":[{**RETRY,"ordinal":True}]},
    {"retryEvents":[{**RETRY,"ordinal":1.0}]},
    {"retryEvents":[{**RETRY,"ordinal":0}]},
    {"retryEvents":[{**RETRY,"ordinal":10001}]},
    {"retryEvents":[{**RETRY,"caseId":" se-1 "}]},
    {"retryEvents":[{**RETRY,"caseId":""}]},
    {"retryEvents":[{**RETRY,"trigger":"capacity_shortage"}]},
    {"retryEvents":[{**RETRY,"maxAttempts":3}]},
    {"retryEvents":[{**RETRY,"secondOutcome":"released"}]},
    {"retryEvents":[{k:v for k,v in RETRY.items() if k!="secondOutcome"}]},
    {"retryEvents":[RETRY,RETRY]},
    {"retryEvents":[{**RETRY,"ordinal":10,"caseId":"ee-1"},RETRY]},
])
def test_typed_claims_and_retries_are_strict(bad):
    g = plan()
    g["schema_version"] = 4
    cards(g)["ap-sign"].update(**bad)
    with pytest.raises(ValidationError):
        GraphIn.model_validate(g)


def test_one_retry_target_only():
    graph = plan()
    graph["schema_version"] = 4
    cards(graph)["ap-sign"]["retryEvents"] = [RETRY]
    cards(graph)["ap-standard"]["retryEvents"] = [RETRY]
    with pytest.raises(ValidationError):
        GraphIn.model_validate(graph)


def test_v4_only_upgrades_named_fork_of_v3_and_preserves_parent(client):
    bp, old = setup_plan(client)
    g = vector()
    before = branch(client,"plan")
    assert client.post("/api/blueprints",json={"title":"No","mode":"business","graph":g}).status_code==409
    for source, graph, opts in [
        ("plan",g,{}), (old,g,{"upgrade":VECTOR}), ("plan",g,{"upgrade":PLAN}),
        ("plan",None,{"upgrade":VECTOR}), ("plan",g,{"upgrade":VECTOR,"rev":1}),
    ]:
        assert fork(client,source,graph,key="joint",**opts).status_code == 409
    assert save(client,g).status_code == 409
    assert branch(client,"plan") == before and client.get("/api/branches/joint").status_code == 404
    r = fork(client,"plan",g,key="joint",upgrade=VECTOR)
    assert r.status_code == 201, r.text
    assert fork(client,"plan",g,key="joint",upgrade=VECTOR).json()["replayed"]
    assert fork(client,"plan",g,key="joint").status_code == 409
    assert save(client,plan(),key="joint").status_code == 409
    assert fork(client,"joint",plan(),key="down").status_code == 409
    assert fork(client,"joint",g,key="copy").status_code == 201
    d = cards(g)
    d["ap-sign"]["retryEvents"] = [RETRY]
    d["ap-sign"]["extraResources"][0]["rateCentsPerHour"] = None
    assert save(client,g,key="joint",command_id="b"*32).json()["rev"] == 1
    assert save(client,g,key="joint",command_id="b"*32).json()["replayed"]
    assert branch(client,"plan") == before
    stored = cards(branch(client,"joint")["graph"])["ap-sign"]
    assert stored["retryEvents"] == [RETRY]
    assert stored["extraResources"][0]["rateCentsPerHour"] is None


@pytest.mark.parametrize("engine", ["serial-week/1","routed-week/1", PLAN])
def test_no_previous_solver_can_read_either_side_of_joint_plan(engine):
    for baseline, candidate in [(plan(),vector()), (vector(),plan())]:
        with pytest.raises(ApiProblem) as exc:
            store.check_engine_matches_boards(engine,json.dumps(baseline),json.dumps(candidate))
        assert exc.value.code == "engine_board_mismatch"
    for baseline, candidate in [(v2(),vector()), (vector(),plan())]:
        with pytest.raises(ApiProblem):
            store.check_engine_matches_boards(VECTOR,json.dumps(baseline),json.dumps(candidate))


def test_no_legacy_operations_or_fake_ancestry(client):
    bp, old = joint(client)
    for response in [
        client.post("/api/branches/joint/studio-export/prepare",json={"base_rev":0,"format":"bundle"}),
        client.get("/api/branches/joint/probes?base_rev=0"),
        client.get(f"/api/blueprints/{bp}/outward-envelope?destination=print&branch_id=joint"),
        client.post("/api/deconstruct",json={"request_id":"d2","blueprint_id":bp,"branch_id":"joint",
                                               "base_rev":0,"args":{"topic":"Example"}}),
    ]:
        assert response.status_code == 422 and response.json()["code"] == "unsupported_plan_operation"
    assert client.post(url(bp)+"/preview",json={**inputs(),"baseline_branch_id":old}).status_code in (409,422)
    assert client.get(url(bp)).json()["items"] == []

@pytest.mark.parametrize("fault", ["wrong-case","wrong-ordinal","wrong-route","new-order","padded",
                                  "missing-pool","duplicate-pool","wire","own"])
def test_stale_or_out_of_route_retries_and_bad_claims_refused_atomically(client, fault):
    bp, parent = setup_plan(client)
    before = branch(client,"plan")
    g = vector()
    d = cards(g)
    event = RETRY.copy()
    d["ap-sign"]["retryEvents"] = [event]
    if fault == "wrong-case": event["caseId"]="ee-1"
    if fault == "wrong-ordinal": event["ordinal"]=10
    if fault == "wrong-route": event.update(ordinal=1,caseId="ss-1")
    if fault == "new-order": d["ap-approval"]["order"]="exception_first"
    if fault == "padded": event["caseId"]=" PRIVATE_ID "
    if fault == "missing-pool": g["nodes"]=[n for n in g["nodes"] if n["id"]!="ap-translator"]
    if fault == "duplicate-pool": d["ap-clerk"]["resourceId"]="translator"
    if fault == "wire":
        d["ap-sign"]["resourceId"]=None
        next(e for e in g["edges"] if e["source"]=="ap-signer")["source"]="ap-translator"
    if fault == "own": d["ap-sign"]["extraResources"][0]["resourceId"]="signer"
    result=fork(client,"plan",g,key="joint",upgrade=VECTOR)
    assert result.status_code == 422, result.text
    assert "PRIVATE_ID" not in result.text
    assert branch(client,"plan")==before
    assert client.get("/api/branches/joint").status_code == 404
    assert not client.get(url(bp)).json()["items"]


@pytest.mark.parametrize("outcome",["pass","fail","unknown"])
def test_anonymous_joint_attempts_bind_every_disposition(client, outcome):
    graph = vector()
    d = cards(graph)
    d["ap-translator"]["availableSeconds"] = 40
    d["ap-sign"]["retryEvents"] = [{**RETRY, "secondOutcome":outcome}]
    bp, _ = joint(client,graph)
    request_data = receipt(client,bp)
    answer = request_data["output"]
    assert answer["plan"]["version"]==2 and answer["engine_version"]==VECTOR
    assert answer["comparable"] is False and answer["verdict"]=="undetermined"
    assert answer["ledgers"]["baseline"]["held"] == 2
    ledger = answer["ledgers"]["candidate"]
    assert ledger["retryAttempts"] == 1
    assert ledger["completed"] == (9 if outcome=="pass" else 8)
    assert ledger["deferred"] == 1 and ledger["held"] == int(outcome!="pass")
    assert ledger["retryExhausted"] == int(outcome=="fail")
    assert ledger["retryUnconfirmed"] == int(outcome=="unknown")
    assert all(k not in json.dumps(answer) for k in ("ap-sign","translator","se-1","ee-1"))
    attempts = [row for row in answer["plan"]["attempts"] if row[0]==8 and len(row)==6]
    assert [row[2:] for row in attempts] == [[1,1,0,0], [2,{"pass":2,"fail":3,"unknown":4}[outcome],0,0]]
    wrong=copy.deepcopy(request_data)
    wrong["output"]["plan"]["attempts"][-1][-1]=0
    assert wrong["output"] != answer
    assert client.post(url(bp), json=wrong).status_code == 422
    assert not client.get(url(bp)).json()["items"]
    frozen = client.post(url(bp),json=request_data)
    assert frozen.status_code == 201, frozen.text
    data=frozen.json()
    proof=data["verification"]["binding"]
    assert proof["engine"]==VECTOR and proof["runner"]=="axiom-replay/8"
    assert (proof["baseline_schema"],proof["candidate_schema"]) == (3,4)
    assert proof["candidate_sha256"] == replay.digest(data["candidate_snapshot"])
    assert proof["result_sha256"] == replay.digest(answer)
    assert client.post(url(bp),json=request_data).json()["id"] == data["id"]
    replay_path=f"/api/decision-runs/{data['id']}/replay"
    assert client.post(replay_path).status_code==200
    trial={k:"placeholder" for k in store.TRIAL_FIELDS}
    trial.update(basis="synthetic_example",measures=["throughput"],decision_run_id=data["id"])
    with pytest.raises(ApiProblem) as exc:
        store.create_trial(client.app.state.database,bp,trial)
    assert exc.value.code=="unsupported_plan_operation"
    assert save(client,graph,key="joint").status_code==200
    assert client.post(replay_path).status_code==409


def test_failed_gate_cannot_be_bypassed_by_a_second_attempt(client):
    g=vector()
    d=cards(g)
    d["ap-sign"]["retryEvents"]=[RETRY]
    d["ap-approval"]["gates"][0]["state"]="fail"
    bp,_=joint(client,g)
    body=receipt(client,bp)
    ledger=body["output"]["ledgers"]["candidate"]
    assert ledger["retryAttempts"] == 0 and ledger["rejected"] == 2
    assert not any(len(row)==6 for row in body["output"]["plan"]["attempts"])
    assert client.post(url(bp),json=body).status_code==201


def test_observed_retry_respects_exact_keys_and_order(client):
    bike=json.loads((STUDIO/"bike-joint.graph.json").read_bytes())
    bp,_=joint(client,bike)
    body=receipt(client,bp)
    assert "bike-Z" not in json.dumps(body["output"])
    assert body["output"]["ledgers"]["candidate"]["retryAttempts"] == 1
    d=cards(bike)
    for key in ("bike-diagnosis","bike-inspection"):
        rows=d[key]["observedCases"]
        rows[0],rows[1]=rows[1],rows[0]
    assert save(client,bike,key="joint").status_code==422
    assert branch(client,"joint")["rev"]==0
    assert client.post(url(bp),json=body).status_code==201


def test_changed_permission_during_joint_replay_writes_nothing(client,monkeypatch):
    bp,_=joint(client)
    body=receipt(client,bp)
    verify=replay.verify
    def revoke(**kw):
        result=verify(**kw)
        store.add_source(client.app.state.database,bp,title="local",text="PRIVATE_MARKER")
        return result
    monkeypatch.setattr(replay,"verify",revoke)
    result=client.post(url(bp),json=body)
    assert result.status_code==409 and "PRIVATE_MARKER" not in result.text
    assert not client.get(url(bp)).json()["items"]


def test_archived_plan_recheck_neither_upgrades_nor_overwrites_history(client):
    bp,parent=setup_plan(client)
    # Synthetic /7 stamp for a compatible single-plan evaluator. The runner
    # still calculates both results; no output or proof is stubbed here.
    with patch.object(replay,"RUNNER_VERSION","axiom-replay/7"), \
            patch.object(replay,"_artifact_identity",return_value=("axiom-replay/7",replay.artifact_hash())):
        payload=preview(client,bp,parent)
        saved=client.post(url(bp),json=payload)
        assert saved.status_code==201, saved.text
    original=saved.json()
    db=client.app.state.database
    def row():
        with db.connection() as tx:
            return dict(tx.execute("SELECT * FROM decision_runs WHERE id=?",(original["id"],)).fetchone())
    before=row()
    path=f"/api/decision-runs/{original['id']}/replay"
    result=client.post(path)
    assert result.status_code==200,result.text
    current=result.json()
    assert current["recheck"]["outcome"]=="archive_match"
    assert current["verification"]["runner"]=="axiom-replay/7"
    assert current["recheck"]["binding"]["runner"]=="axiom-replay/8" and row()==before
    assert client.post(url(bp),json=payload).status_code==409
    assert save(client,plan()).status_code==200
    assert client.post(path).status_code==409 and row()==before


def test_archive_label_is_not_permission_to_upgrade_an_incompatible_graph(client):
    bp,_=joint(client)
    body=receipt(client,bp)
    with pytest.raises(replay.ReplayUnsupported):
        replay.verify(baseline_graph=json.dumps(plan()),candidate_graph=json.dumps(vector()),
                      engine_version=VECTOR,output=body["output"],recorded_runner="axiom-replay/7")

@pytest.mark.parametrize("destination",["root","fork","put","legacy-smuggle","bad-version"])
def test_invalid_case_ids_are_never_reflected_or_cached(client,destination):
    bp,parent=setup_plan(client)
    g=vector()
    cards(g)["ap-sign"]["retryEvents"]=[{**RETRY,"caseId":" PRIVATE_CASE_CANARY"}]
    if destination=="root":
        result=client.post("/api/blueprints",json={"title":"No","mode":"business","graph":g})
    elif destination=="put":
        result=save(client,g)
    else:
        if destination=="bad-version": g["schema_version"]="v4"
        if destination=="legacy-smuggle": g["schema_version"]=2
        result=fork(client,"plan",g,key="joint",upgrade=VECTOR)
    assert result.status_code == 422 and "PRIVATE_CASE_CANARY" not in result.text
    assert result.headers["cache-control"]=="no-store"
    assert branch(client,"plan")["rev"] == 0
