"""D3 — an explicit walk snapshot, never a silent downgrade or an export of raw cases."""

from __future__ import annotations

import copy
import json
from datetime import timedelta

import pytest

from axiom import envelope, replay, store, walk_snapshot
from axiom.graph import GraphIn
from test_plan_replay import STUDIO, branch, cards, client, fork, plan, save, setup_plan
from test_studio_export import CANARY, prepare, refused, release
from test_vector_replay import VECTOR, joint, vector


def ready(client, key="joint", **kw):
    response = prepare(client, key, snapshot_version=2, **kw)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert CANARY not in response.text
    ticket=response.json()
    assert ticket["snapshot"]["version"] == 2 and len(ticket["generation_id"]) == 64
    return ticket


def redeem(client, ticket, key="joint", **kw):
    return release(client, key, ticket, snapshot_version=2, **kw)


def child(client, graph, source="joint"):
    response=fork(client, source, graph, key="modeled")
    assert response.status_code == 201, response.text
    return "modeled"


def bike():
    return json.loads((STUDIO/"bike-joint.graph.json").read_bytes())


def test_explicit_opt_in_both_ways_strict_numeric_version_and_tickets(client):
    _, old = joint(client)
    assert prepare(client,"plan").status_code == prepare(client,"joint").status_code == 422
    assert prepare(client,old,snapshot_version=2).status_code == 422
    for version in (2.0, True, None, "2", 3, CANARY):
        response=prepare(client,"joint",snapshot_version=version)
        assert response.status_code==422 and CANARY not in response.text
    ticket=ready(client)
    assert ticket["snapshot"]["comparison"]=="unpaired" and ticket["snapshot"]["before"] is None
    refused(release(client,"joint",ticket),"export_stale")
    refused(redeem(client,ticket),"export_stale")
    ticket=ready(client)
    assert redeem(client,ticket).json()["released"]
    refused(redeem(client,ticket),"export_stale")


@pytest.mark.parametrize("version",[3,4])
def test_exact_single_snapshot_and_same_schema_companion(client,version):
    if version==3:
        setup_plan(client)
        g=plan()
        cards(g)["ap-reviewer"]["availableSeconds"]=1300
    else:
        joint(client)
        g=vector()
        cards(g)["ap-translator"]["availableSeconds"]=40
    key=child(client,g,"plan" if version==3 else "joint")
    packets=[ready(client,key,fmt=fmt) for fmt in ("bundle","simulator","battle_card")]
    assert len({t["generation_id"] for t in packets})==1
    assert all(t["snapshot"]==packets[0]["snapshot"] for t in packets)
    snapshot=packets[0]["snapshot"]
    assert snapshot["comparison"]=="matched"
    assert snapshot["current"]["graph"]["schema_version"] == version
    assert snapshot["before"]["graph"]["schema_version"] == version
    for side in ("current","before"):
        safe=snapshot[side]["graph"]
        GraphIn.model_validate(safe)
        assert [n["data"]["jointCounts"] for n in safe["nodes"] if "jointCounts" in n["data"]]==[
            {"ss":7,"se":1,"es":1,"ee":1}]
        assert "ap-" not in json.dumps(safe) and "authorized_release" not in json.dumps(safe)
    for packet in packets:
        assert redeem(client,packet,key).status_code==200


def test_masked_observations_retry_pools_gates_and_raw_order(client):
    graph=bike()
    data=cards(graph)
    for n in graph["nodes"]:
        n["data"].update(title=CANARY, detail=CANARY, actor=CANARY)
        for row in n["data"].get("observedCases",[]):
            row["source"]=CANARY
    demand=data["bike-orders"]
    demand["gates"]=[{"id":"A-"+CANARY,"state":"pass","reviewer":CANARY},
                     {"id":"delivery_window","state":"pass"},
                     {"id":"z-"+CANARY,"state":"pass","reviewer":CANARY.lower()}]
    demand.update(promisedDays=1,buyerMaxDays=3)
    graph["nodes"].reverse()
    graph["edges"].reverse()
    joint(client,graph)
    ticket=ready(client)
    safe=ticket["snapshot"]["current"]["graph"]
    assert not any(key in json.dumps(safe) for key in (
        CANARY,CANARY.lower(),"bike-","qualified_inspection","inspector","technician"))
    assert [n["id"] for n in sorted(safe["nodes"],key=lambda n:n["id"])] == sorted(
        f"n{i+1}" for i in range(len(graph["nodes"])))
    raw_order=sorted(range(len(graph["nodes"])), key=lambda i:graph["nodes"][i]["id"].encode("utf-16-be"))
    assert [safe["nodes"][i]["id"] for i in raw_order] == sorted(n["id"] for n in safe["nodes"])
    masked=[n["data"] for n in safe["nodes"]]
    for d in (n for n in masked if n["family"]=="decision"):
        assert all(row=={"id":f"c{i}","route":row["route"]} for i,row in enumerate(d["observedCases"],1))
    work=next(n for n in masked if n.get("retryEvents"))
    assert work["retryEvents"] == [{"ordinal":1,"caseId":"c1","trigger":"verification_failed","secondOutcome":"pass"}]
    assert work["extraResources"][0]["resourceId"] in {n["resourceId"] for n in masked if n["family"]=="constraint"}
    gates=next(n["gates"] for n in masked if n["family"]=="demand")
    assert gates[0]["id"] < "delivery_window" < gates[2]["id"]
    assert gates[0]["reviewer"]!=gates[2]["reviewer"]
    assert redeem(client,ticket).status_code==200


@pytest.mark.parametrize("fault",["buyer","reviewer","gate","extra","outcome","identity","sequence","rate"])
def test_pairing_precedes_redaction(client,fault):
    graph=bike()
    joint(client,graph)
    changed=copy.deepcopy(graph)
    d=cards(changed)
    if fault=="buyer": d["bike-orders"]["buyerMaxDays"]=6
    if fault=="reviewer": d["bike-inspection"]["gates"][0]["reviewer"]=CANARY
    if fault=="gate": d["bike-inspection"]["holdPlacement"]="after_exception"
    if fault=="extra":
        d["bike-inspector"]["resourceId"]=CANARY
        d["bike-safety"]["extraResources"][0]["resourceId"]=CANARY
    if fault=="outcome": d["bike-safety"]["retryEvents"][0]["secondOutcome"]="unknown"
    if fault=="identity":
        for key in ("bike-diagnosis","bike-inspection"):
            d[key]["observedCases"][2]["id"]=CANARY
    if fault=="sequence":
        for key in ("bike-diagnosis","bike-inspection"):
            rows=d[key]["observedCases"]
            rows[2],rows[4]=rows[4],rows[2]
    if fault=="rate": d["bike-safety"]["extraResources"][0]["rateCentsPerHour"]=None
    side=ready(client,child(client,changed))["snapshot"]
    if fault=="rate":
        assert side["comparison"]=="matched" and side["before"] is not None
        assert next(n["data"]["extraResources"][0] for n in side["current"]["graph"]["nodes"]
                    if n["data"].get("extraResources"))["rateCentsPerHour"] is None
    else:
        assert side["comparison"]=="unpaired" and side["before"] is None


def test_resource_staleness_revision_and_authority_withdrawal(client):
    bp,_=joint(client)
    key=child(client,vector())
    ticket=ready(client,key)
    assert save(client,vector(),key="joint").status_code==200
    refused(redeem(client,ticket,key),"export_stale")
    after=ready(client,key)
    assert after["snapshot"]["comparison"]=="stale" and after["snapshot"]["before"] is None
    store.add_source(client.app.state.database,bp,title=CANARY,text=CANARY)
    refused(redeem(client,after,key),"export_blocked","sources")
    refused(redeem(client,after,key),"export_stale")
    refused(prepare(client,key,snapshot_version=2),"export_blocked","sources")


def test_synthetic_retry_is_bound_to_the_generated_joint_ordinal(client):
    graph=vector()
    cards(graph)["ap-sign"]["retryEvents"]=[{
        "ordinal":8, "caseId":"se-1", "trigger":"verification_failed", "secondOutcome":"unknown"}]
    joint(client,graph)
    t=ready(client)
    safe=t["snapshot"]["current"]["graph"]
    assert next(n["data"]["retryEvents"] for n in safe["nodes"] if n["data"].get("retryEvents")) == [
        {"ordinal":8,"caseId":"se-1","trigger":"verification_failed","secondOutcome":"unknown"}]
    assert redeem(client,t).status_code==200


def test_invalid_raw_pair_cannot_be_repaired_by_aliasing(client):
    graph=bike()
    d=cards(graph)
    del d["bike-safety"]["retryEvents"]
    d["bike-inspection"]["observedCases"][0]["id"]=CANARY
    joint(client,graph)
    refused(prepare(client,"joint",snapshot_version=2),"export_blocked","review")


def test_redaction_changes_cannot_issue_a_ticket_even_if_output_looks_plausible(client,monkeypatch):
    joint(client)
    original=walk_snapshot.Aliases.board
    def drift(self,*args,**kwargs):
        board=original(self,*args,**kwargs)
        target=next(n["data"] for n in board["graph"]["nodes"] if n["data"].get("extraResources"))
        target["extraResources"][0]["activeSeconds"]=10
        return board
    monkeypatch.setattr(walk_snapshot.Aliases,"board",drift)
    refused(prepare(client,"joint",snapshot_version=2),"export_blocked","review")
    assert not client.app.state.walk_tickets._entries


@pytest.mark.parametrize("when",["prepare","release"])
def test_replay_is_outside_the_lock_and_permission_checked_again(client,monkeypatch,when):
    bp,_=joint(client)
    t=ready(client) if when=="release" else None
    db=client.app.state.database
    original=replay.evaluate
    fired=[]
    def changed(**kw):
        result=original(**kw)
        if not fired:
            fired.append(True)
            store.add_source(db,bp,title=CANARY,text=CANARY)
        return result
    monkeypatch.setattr(replay,"evaluate",changed)
    response=redeem(client,t) if t else prepare(client,"joint",snapshot_version=2)
    assert fired
    refused(response,"export_blocked","sources")
    assert not client.app.state.walk_tickets._entries


def test_no_private_runner_diagnostic_or_reused_expired_ticket(client,monkeypatch):
    joint(client)
    t=ready(client)
    def unavailable(**kw):
        raise replay.ReplayUnavailable(CANARY)
    with monkeypatch.context() as patch:
        patch.setattr(replay,"evaluate",unavailable)
        refused(redeem(client,t),"export_blocked","review")
    refused(redeem(client,t),"export_stale")
    fresh=ready(client)
    expires=envelope._now()+timedelta(minutes=20)
    monkeypatch.setattr(envelope,"_now",lambda:expires)
    refused(redeem(client,fresh),"export_expired")

def test_raw_identity_change_cannot_redeem_prepared_same_alias(client,monkeypatch):
    from axiom import studio_export
    graph=bike()
    bp,_=joint(client,graph)
    t=ready(client)
    for key in ("bike-diagnosis","bike-inspection"):
        cards(graph)[key]["observedCases"][1]["id"]=CANARY
    # The DB blocks same-rev writes. Simulate a changed snapshot reader in
    # memory instead, preserving the exact revision and sanitized aliases.
    original=studio_export.load_graph
    def changed(raw):
        loaded=original(raw)
        return GraphIn.model_validate(graph) if loaded.schema_version==4 else loaded
    monkeypatch.setattr(studio_export,"load_graph",changed)
    assert ready(client)["snapshot"] == t["snapshot"]
    refused(redeem(client,t),"export_stale")


def test_same_result_under_a_different_build_is_not_the_same_ticket(client,monkeypatch):
    joint(client)
    original=replay.build_identity
    wrapper, bundle=original()
    t=ready(client)
    # Keep the short prefix and the entire result identical. The long digest must bind.
    fresh=bundle[:12]+("0"*52)
    assert fresh!=bundle
    monkeypatch.setattr(replay,"build_identity",lambda:(wrapper,fresh))
    refused(redeem(client,t),"export_stale")
    refused(redeem(client,t),"export_stale")


def test_exact_reviewer_aliases_preserve_js_order_not_first_occurrence(client):
    graph=vector()
    g=cards(graph)["ap-demand"]
    names=["\ue000", "\U00010000", "A", "a", "B", "C", "D", "E", "F", "G", "H"]
    g["gates"]=[{"id":f"extra{i}","reviewer":name,"state":"pass"} for i,name in enumerate(names)]
    joint(client,graph)
    safe=ready(client)["snapshot"]["current"]["graph"]
    gates=next(n["data"]["gates"] for n in safe["nodes"] if n["data"]["family"]=="demand")
    aliases=[gates[i]["reviewer"] for i in sorted(range(len(names)),key=lambda i:names[i].encode("utf-16-be"))]
    assert aliases==sorted(set(aliases)) and len(aliases)==len(names)


@pytest.mark.parametrize("fault",["expires_at","permitted_fingerprint","policy_revision","generation_id","restricted"])
def test_malformed_effective_scope_never_yields_advanced_export(client,monkeypatch,fault):
    joint(client)
    original=envelope.read_envelope
    def damaged(*a,**k):
        policy=original(*a,**k)
        policy[fault] = None if fault=="restricted" else CANARY
        return policy
    monkeypatch.setattr(envelope,"read_envelope",damaged)
    refused(prepare(client,"joint",snapshot_version=2),"export_blocked","review")


def test_mismatch_on_before_only_cannot_be_called_comparable(client,monkeypatch):
    joint(client)
    g=vector()
    cards(g)["ap-translator"]["availableSeconds"]=40
    key=child(client,g)
    original=walk_snapshot.Aliases.board
    def drift(self,*args,**kwargs):
        board=original(self,*args,**kwargs)
        for node in board["graph"]["nodes"]:
            d=node["data"]
            if d.get("availableSeconds")==20:
                d["availableSeconds"]=40
        return board
    monkeypatch.setattr(walk_snapshot.Aliases,"board",drift)
    refused(prepare(client,key,snapshot_version=2),"export_blocked","review")


def test_same_scope_can_vary_seller_promise_not_buyer_requirement(client):
    graph=vector()
    cards(graph)["ap-demand"].update(buyerMaxDays=3,promisedDays=2)
    joint(client,graph)
    cards(graph)["ap-demand"]["promisedDays"]=5
    packet=ready(client,child(client,graph))
    assert packet["snapshot"]["comparison"]=="matched"
    assert redeem(client,packet,"modeled").json()["released"]


@pytest.mark.parametrize("version", [3, 4])
@pytest.mark.parametrize("change", [
    "owner", "owner_removed", "title", "quality", "cohort", "buyer_deadline", "payer",
    "reviewer", "condition", "measured", "source", "scope", "order", "price", "promise",
])
def test_only_the_same_raw_advanced_decision_can_travel(client, version, change):
    """V1.1: standalone work remains available; identity is checked before aliases."""
    from test_envelope import share_source

    if version == 3:
        bp, _ = setup_plan(client)
        source, graph = "plan", plan()
    else:
        bp, _ = joint(client)
        source, graph = "joint", vector()
    data = cards(graph)
    demand = data["ap-demand"]
    assert demand["decisionOwner"] == "AP lead"
    gate = data["ap-approval"]["gates"][0]
    if change == "source":
        gate["sourceId"] = share_source(client.app.state.database, bp, title=CANARY)
    elif change in {"reviewer", "condition", "measured"}:
        gate[change] = CANARY
    elif change == "scope":
        data["ap-approval"]["holdPlacement"] = "after_exception"
    elif change == "order":
        data["ap-split"]["order"] = "exception_first"
    elif change == "payer":
        data["ap-outcome"]["perspective"] = "shop"
    else:
        field, value = {
            "owner": ("decisionOwner", "Procurement lead"),
            "owner_removed": ("decisionOwner", None),
            "title": ("title", CANARY),
            "quality": ("qualityFloor", CANARY),
            "cohort": ("cohort", CANARY),
            "buyer_deadline": ("buyerMaxDays", 3),
            "price": ("unitPriceCents", 0),
            "promise": ("promisedDays", 5),
        }[change]
        demand[field] = value

    key = child(client, graph, source)
    ticket = ready(client, key)
    snap = ticket["snapshot"]
    matched = change in {"title", "price", "promise"}
    assert snap["comparison"] == ("matched" if matched else "unpaired")
    assert (snap["before"] is not None) is matched
    assert snap["current"]["graph"]["schema_version"] == version
    assert not any(x in json.dumps(snap) for x in ("AP lead", "Procurement lead", "decisionOwner", CANARY))
    assert redeem(client, ticket, key).status_code == 200


def test_equal_observed_ids_do_not_mask_a_changed_case_source(client):
    graph = bike()
    joint(client, graph)
    for row in cards(graph).values():
        if row["family"] == "decision":
            row["observedCases"][2]["source"] = CANARY
    key = child(client, graph)
    ticket = ready(client, key)
    assert ticket["snapshot"]["comparison"] == "unpaired"
    assert ticket["snapshot"]["before"] is None
    assert redeem(client, ticket, key).status_code == 200
