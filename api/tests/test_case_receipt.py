"""A mapping belongs to one saved case, never to a matching piece of text elsewhere."""

from concurrent.futures import ThreadPoolExecutor
import sqlite3

from fastapi.testclient import TestClient
import pytest

from axiom.config import Settings
from axiom.main import create_app
from tests.test_case_intake import BODY, client, new
from tests.test_skills import client_with_skills
from tests.corpus_harness import CapturingFixture


def span(line="Received 16:02"):
    start = BODY["text"].index(line)
    return {"start": start, "end": start + len(line), "revision": "V2"}


CHOICES = {
    "record": "Q-900", "revision": "V2", "clock": "same_day",
    "picks": {"receipt": span()}, "cutoff": "16:00", "inclusive": True, "terms": None,
}


def address(case):
    return "/api/branches/" + case["branch_id"] + "/case-receipt"


def read(c, case, rev=0):
    r = c.get(address(case), params={"base_rev":rev})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()


def inputs(state, choices=CHOICES):
    return {**{k:state[k] for k in ("version","source_id","source_sha256","base_rev")},
            "expected_receipt":state["receipt"], "choices":choices}


def refused(response, status=409):
    assert response.status_code == status, response.text[:150]
    assert response.headers["cache-control"] == "no-store"
    assert not any(token in response.text for token in ("Q-900", "received 16:02", "V2", "NOT A QUOTE"))


def withdraw(c, case):
    result = c.post("/api/blueprints/" + case["blueprint"]["id"] + "/withdrawals", json={
        "subject_kind":"source", "subject_id":case["source_id"], "actor":"Test", "reason":"Private case",
    })
    assert result.status_code == 201
    return result.json()


def test_map_is_owned_persisted_and_clearable_but_never_an_analysis(tmp_path):
    settings = Settings.for_test(tmp_path)
    with TestClient(create_app(settings)) as c:
        case = new(c)
        state = read(c, case)
        assert state["source"]["text"] == BODY["text"] and state["choices"] is None
        saved = c.put(address(case),json=inputs(state))
        assert saved.status_code==200 and saved.headers["cache-control"]=="no-store"
        latest=saved.json()
        assert latest["receipt"] != state["receipt"] and latest["choices"]==CHOICES
        assert c.put(address(case),json=inputs(state)).json()==latest
        refused(c.put(address(case),json=inputs(state,None)))
        with c.app.state.database.connection() as tx:
            row=tx.execute("SELECT * FROM case_mapping_versions").fetchall()
            assert len(row)==1
            assert "Received 16:02" not in str(tuple(row[0]))
            assert "verdict" not in row[0].keys()
            with pytest.raises(sqlite3.IntegrityError):
                tx.execute("UPDATE case_mapping_versions SET choices_json='null'")
    with TestClient(create_app(settings)) as c:
        assert read(c, case)==latest
        cleared=c.put(address(case),json=inputs(latest,None))
        assert cleared.status_code==200 and cleared.json()["choices"] is None
        assert cleared.json()["receipt"] not in (state["receipt"],latest["receipt"])
        refused(c.put(address(case),json=inputs(state)))
        assert c.delete("/api/blueprints/"+case["blueprint"]["id"]).status_code in (200,204)
        with c.app.state.database.connection() as tx:
            assert not tx.execute("SELECT * FROM case_mapping_versions").fetchall()
            assert not tx.execute("SELECT * FROM case_intakes").fetchall()


@pytest.mark.parametrize("bad", [
    {"cutoff":"24:62"}, {"cutoff":"1\u0663:0\u0665"}, {"cutoff":"07:00:05"}, {"earned":100}, {"verdict":"Q-900"}, {"inclusive":1},
    {"record":" "}, {"revision":"r"*65}, {"clock":"GMT"}, {"picks":{"truth":span()}},
    {"picks":{"receipt":{**span(),"start":span()["start"]+1}}},
    {"picks":{"receipt":{**span(),"end":span()["end"]+1}}},
    {"picks":{"receipt":{**span(),"end":999999}}},
    {"picks":{"receipt":{**span(),"quote":"Q-900"}}},
    {"terms":{"price":100,"net":1,"freight":0,"floor_bps":10001,"currency":"USD"}},
    {"terms":{"price":100,"net":1.2,"freight":0,"floor_bps":1500,"currency":"CAD"}},
])
def test_bad_mapping_is_nonreflecting_and_creates_no_revision(client,bad):
    case=new(client)
    state=read(client,case)
    refused(client.put(address(case),json=inputs(state,{**CHOICES,**bad})),422)
    assert read(client,case)==state


def test_every_mapping_save_rechecks_exact_source_and_receipt(client):
    a,b=new(client),new(client,command_id="b"*32)
    x,y=read(client,a),read(client,b)
    assert x["source_sha256"]==y["source_sha256"] and x["receipt"]!=y["receipt"]
    for patch in ({"source_id":y["source_id"]},{"source_sha256":"f"*64},{"expected_receipt":y["receipt"]},{"base_rev":1}):
        refused(client.put(address(a),json={**inputs(x),**patch}))
    for version in (1.0, True, 2):
        refused(client.put(address(a),json={**inputs(x),"version":version}),422)
    with ThreadPoolExecutor(max_workers=2) as pool:
        writes=list(pool.map(lambda v:client.put(address(a),json=inputs(x,{**CHOICES,"clock":v})),("same_day","unknown")))
    assert sorted(w.status_code for w in writes)==[200,409]
    assert read(client,b)==y


def test_a_new_branch_revision_never_reuses_the_previous_mapping(client):
    case=new(client)
    x=read(client,case)
    url=address(case)
    y=client.put(url,json=inputs(x)).json()
    state="/api/branches/"+case["branch_id"]
    graph=client.get(state).json()["graph"]
    graph["nodes"][0]["position"]["x"]+=1
    res=client.put(state,json={"base_rev":0,"graph":graph,"command_id":"f"*32})
    assert res.status_code==200,res.text
    refused(client.get(url+"?base_rev=0"))
    refused(client.put(url,json=inputs(y)))
    refused(client.post("/api/case-intake",json=BODY))
    assert read(client,case,1)["choices"] is None


def test_withdrawal_blocks_intake_retry_read_and_mapping_without_echo(client):
    case=new(client)
    x=read(client,case)
    withdraw(client,case)
    refused(client.get(address(case)+"?base_rev=0"))
    refused(client.put(address(case),json=inputs(x)))
    refused(client.post("/api/case-intake",json=BODY))
    assert client.get("/api/sources/"+case["source_id"]).status_code==409


def test_vendor_routes_and_handout_are_blocked_across_all_case_branches(tmp_path):
    fixture=CapturingFixture()
    c=client_with_skills(tmp_path,provider=fixture)
    case=new(c)
    bp=case["blueprint"]["id"]
    branch=case["branch_id"]
    root="/api/blueprints/"+bp
    assert c.patch("/api/sources/"+case["source_id"]+"/share",json={"share_scope":"shareable"}).status_code==422
    parent=c.get("/api/branches/"+branch).json()
    fork=c.post("/api/branches/"+branch+"/fork",json={"base_rev":0,"name":"Case child","child_id":"br_child","graph":parent["graph"]})
    assert fork.status_code==201,fork.text
    child=fork.json()["id"]
    for key in [branch,child]:
        for dest in ("provider","print","markdown","clipboard"):
            denied=c.get(root+"/outward-envelope",params={"branch_id":key,"destination":dest})
            assert denied.status_code==422 and denied.json()["code"]=="case_local_only"
        res=c.post("/api/deconstruct",json={"request_id":"r-"+key,"blueprint_id":bp,"branch_id":key,
            "base_rev":0,"source_spans":[],"args":{"topic":"Example","mode":"workflow"}})
        assert res.status_code==422 and res.json()["code"]=="case_local_only",res.text
        bundle=c.post("/api/branches/"+key+"/studio-export/prepare",json={"base_rev":0,"format":"bundle"})
        assert bundle.status_code==422 and "token" not in bundle.json(),bundle.text
    assert not fixture.packets
    with c.app.state.database.connection() as tx:
        assert not tx.execute("SELECT 1 FROM ai_runs").fetchone()
    refused(c.get("/api/branches/"+child+"/case-receipt?base_rev=0"))
