"""Synthetic decision inspection: late data, recovery, and adverse-scope isolation."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from axiom import envelope
from tests.test_case_continuity import reinstate
from tests.test_case_receipt import CHOICES, address, inputs, read, withdraw
from tests.test_case_intake import new
from tests.test_case_reviews import command
from tests.test_evidence_check import Board, client

FIXTURE = json.loads((Path(__file__).parents[2] / "fixtures/evaluation/decision-inspection-v1.json").read_text())


def submit(c, path, req, status=200):
    r = c.post(path + "/inspect-decision", json=req)
    assert r.status_code == status, r.text[:160]
    assert r.headers["cache-control"] == "no-store"
    assert not any(s in r.text for s in ("PRIVATE", "SECRET", "16:05", "Q47", "reviewer name"))
    if status != 200:
        assert set(r.json()) == {"code", "message"}
    return r.json()


def prior(result):
    return {k: result[k] for k in ("inspection_receipt", "expires_at")}


def private(c, **opts):
    upload = "15:58 | Desk | SECRET uploaded"
    text = "\U0001f9fe\r\n" + upload + "\r\n15:56 | Lead | PRIVATE approved\r\n" + upload + "\r\nSigned policy"
    case = new(c, text=text, **opts)
    def span(line):
        a = text.rindex(line)
        return {"start": a, "end": a + len(line), "revision": "R2"}
    picks = dict(submitted=span(upload), approval=span("15:56 | Lead | PRIVATE approved"), rule=span("Signed policy"))
    p = c.put(address(case), json=inputs(read(c, case), {**CHOICES, "picks": picks, "record": "Q47", "revision": "R2"})).json()
    path = "/api/branches/" + case["branch_id"]
    stamps = {k: {"known_at": t, "basis": "same_day_minute"}
              for k,t in [("submitted", "15:58"), ("approval", "16:05"), ("rule", "10:00")]}
    stamps["rule"].update(applies="decision", effective_from="16:01", effective_until=None)
    review = c.post(path + "/case-reviews",
                    json=command(p, kind="window", body=dict(as_of="16:00", slots=stamps))).json()
    req = {**FIXTURE["private_case"]["request"], "blueprint_id": case["blueprint"]["id"], "base_rev": 0,
           "mapping_receipt": p["receipt"], "review_receipt": review["receipt"]}
    return path, case, req, p


def attached(board):
    return {**FIXTURE["attached_claim"]["request"], "blueprint_id": board.bp, "base_rev": board.rev,
            "expected_receipt": board.check()["receipt"]}


def test_envelope_and_role_boundary(client, monkeypatch):
    path, case, req, p = private(client)
    old = client.get(path).json()
    monkeypatch.setattr(client.app.state, "provider", None)
    out = submit(client, path, req)
    assert out["expected_receipt"] == req["review_receipt"]
    assert out["refs"] == [{"source_id": case["source_id"], "version": 1, "sha256": case["source_sha256"],
                            "start": p["choices"]["picks"]["submitted"]["start"], "end": p["choices"]["picks"]["submitted"]["end"], "role": "submitted", "claim_id": None}]
    for slot in ("approval", "rule", "status"):
        submit(client, path, {**req, "selected_slots": [slot]}, 409)
    assert submit(client, path, {**req, "selected_slots": []})["evidence_status"] == "missing"
    other = {**req, "layer": "retrospective", "selected_slots": ["approval"]}
    assert submit(client, path, other)["refs"][0]["role"] == "approval"
    submit(client, path, {**other, "prior": prior(out)}, 409)
    for key, value in (("base_rev", 1), ("target_id", "else"), ("blueprint_id", "other"),
                       ("mapping_receipt", "c"*64), ("review_receipt", "a"*64)):
        submit(client, path, {**req, key: value}, 409)
    assert client.get(path).json() == old
    with client.app.state.database.connection() as tx:
        assert not tx.execute("SELECT 1 FROM ai_runs").fetchall()
    alt, _, _, _ = private(client, command_id="b"*32)
    submit(client, alt, req, 409)
    assert client.put(address(case), json=inputs(p, p["choices"])).status_code == 200
    submit(client, path, req, 409)


def test_private_review_head_and_withdrawal_aba(client):
    path, case, req, p = private(client)
    out = submit(client, path, req)
    review = client.get(path+"/case-reviews", params={"mapping_receipt":p["receipt"],"base_rev":0}).json()
    after = client.post(path+"/case-reviews", json=command(p, "2", review["review_head"])).json()
    submit(client, path, req, 409)
    req = {**req,"review_receipt":after["receipt"]}
    submit(client, path, {**req,"prior":prior(out)},409)
    submit(client, path, req)
    event = withdraw(client, case)
    submit(client, path, req, 409)
    reinstate(client, case, event["id"])
    submit(client, path, req, 409)
    submit(client, path, {**FIXTURE["attached_claim"]["request"],"blueprint_id":case["blueprint"]["id"],
                          "base_rev":0, "target_id":"case-handoff"}, 409)


def test_nonrenewable_original_deadline_and_new_key(client, monkeypatch):
    board = Board(client)
    board.attach("main", "SECRET intake record.")
    board.save()
    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    monkeypatch.setattr(envelope, "_now", lambda: now)
    req = attached(board)
    out = submit(client, board.path, req)
    assert out["expires_at"] == "2026-01-01T00:05:00Z"
    again = {**req, "prior": prior(out)}
    now += timedelta(seconds=250)
    assert submit(client, board.path, again) == out
    submit(client, board.path, {**again,"question_code":"authority"},409)
    submit(client, board.path, {**req,"prior":{**prior(out),"expires_at":"2026-01-01T00:06:00Z"}},409)
    with monkeypatch.context() as patch:
        patch.setattr(client.app.state,"inspection_key",b"new secret")
        submit(client,board.path,again,409)
    now += timedelta(seconds=50)
    submit(client, board.path, again,409)


def test_all_authorized_candidates_before_v1_cap(client, monkeypatch):
    board = Board(client)
    for key in ("main", "mirror1", "mirror2", "mirror3", "mirror4"):
        board.attach(key, "The intake reference was complete.")
    board.attach("rival", "An original record conflicted.", review="contradicted")
    board.attach("SECRET", "PRIVATE mirrored source.", access="private")
    board.save()
    req = attached(board)
    from axiom import retrieval_discovery as rd
    real = rd.select_candidates
    seen = []
    def watch(scope, rows, query):
        assert "PRIVATE" not in str(rows) and "SECRET" not in str(rows)
        seen.append({a.claim_id for a in rows})
        return real(scope, rows, query)
    monkeypatch.setattr(rd,"select_candidates",watch)
    out = submit(client, board.path, req)
    assert seen == [{"main","mirror1","mirror2","mirror3","mirror4","rival"}]
    assert out["evidence_status"] == "disputed" and len(out["refs"]) <= 3
    assert any(r["claim_id"] == "rival" for r in out["refs"])
    denied = board.graph["nodes"][-1]["data"]
    span = dict(source_id=denied["sourceId"],version=1,sha256=denied["sourceSha256"],
                start=denied["sourceStart"],end=denied["sourceEnd"], complete=True)
    submit(client, board.path, {**req,"reviewed_ranges":[span]},409)
    assert len(seen)==1
    monkeypatch.setattr(client.app.state,"inspection_enabled",False)
    submit(client, board.path, req,409)
    assert board.check()["receipt"] == req["expected_receipt"]


def test_scope_refuses_invalid_shapes_and_duplicate_json(client):
    path, _, req, _ = private(client)
    for patch in ({"leak":"PRIVATE"},{"question_code":"SECRET"},{"base_rev":False},{"version":1.0},
                  {"selected_slots":["submitted","submitted"]},{"confirm_local":1},{"confirm_local":False},
                  {"claim_id":"SECRET"},{"prior":{"inspection_receipt":"SECRET"}}):
        submit(client,path,{**req,**patch},422)
    for raw in ('{"version":1,' + json.dumps(req)[1:], '{"SECRET":', "["*2000, "x"*100001):
        r=client.post(path+"/inspect-decision",content=raw,headers={"Content-Type":"application/json"})
        assert r.status_code==422 and "SECRET" not in r.text and r.headers["cache-control"]=="no-store"


def test_shared_v1_contract():
    from axiom import decision_scope as ds
    for kind,pair in FIXTURE.items():
        assert ds.REQUEST.validate_python(pair["request"]).kind == kind
        assert ds.RESPONSE.validate_python(pair["response"]).kind == kind
        with pytest.raises(ValidationError):
            ds.RESPONSE.validate_python({**pair["response"],"inferred":True})


def test_four_material_conditions_and_clipped_v1_anchor(client):
    board = Board(client)
    for key in ["main", "one", "two", "three"]:
        board.attach(key, "An applicable condition " + key)
    board.save()
    out = submit(client, board.path, attached(board))
    assert out["stop_reason"] == "incomplete"
    assert out["check"] == "narrow_scope"
    other = Board(client)
    other.attach("main", "The reference always applies unless supplier override.")
    data = other.graph["nodes"][-1]["data"]
    data["quote"] = "The reference always applies"
    data["sourceEnd"] = data["sourceStart"]+len(data["quote"])
    other.save()
    out = submit(client, other.path, attached(other))
    assert out["stop_reason"] == "incomplete" and out["refs"] == []


def test_extra_ranges_are_exact_and_permission_bound(client):
    board = Board(client)
    board.attach("main", "Some selected record.")
    board.save()
    req = attached(board)
    extra = "An alternate source."
    src = client.post("/api/blueprints/"+board.bp+"/sources",json={
        "title":"PRIVATE","text":extra,"share_scope":"shareable"}).json()
    submit(client, board.path, req, 409)
    req=attached(board)
    span = dict(source_id=src["id"], version=1, sha256=src["sha256"], start=0, end=len(extra), complete=True)
    query = {**req,"reviewed_ranges":[span]}
    out = submit(client, board.path, query)
    assert any(r["role"]=="candidate" for r in out["refs"])
    for patch in [{"end":len(extra)-1},{"start":1},{"end":12001},{"complete":False}]:
        submit(client, board.path, {**req,"reviewed_ranges":[{**span,**patch}]},422)
    submit(client, board.path, {**req,"prior":prior(out)},409)
    submit(client, board.path, {**req,"reviewed_ranges":[{**span,"sha256":"0"*64}]},409)
    assert client.post("/api/blueprints/"+board.bp+"/sources",json={
        "title":"PRIVATE","text":extra,"source_key":src["source_key"],"share_scope":"shareable"}).status_code==201
    submit(client, board.path, {**query,"prior":prior(out)},409)


def test_claim_retry_never_crosses_withdrawal_and_reinstatement(client):
    board = Board(client)
    source = board.attach("main", "A selected passage.")
    board.save()
    req = attached(board)
    out = submit(client, board.path, req)
    retry = {**req,"prior":prior(out)}
    case = {"blueprint":{"id":board.bp},"source_id":source["id"]}
    event = withdraw(client,case)
    submit(client, board.path, retry,409)
    reinstate(client,case,event["id"])
    submit(client, board.path, retry,409)


def test_attached_scope_stops_on_practice_metadata(client):
    board = Board(client)
    board.attach("main","Original fixture data.")
    board.save()
    req = attached(board)
    with client.app.state.database.write() as tx:
        tx.execute("""INSERT INTO studio_imports(blueprint_id,metadata_json,fingerprints_json,has_observations)
                      VALUES(?,?,'{}',0)""",(board.bp,'{"version":1,"practice":true}'))
    submit(client, board.path, req, 409)


@pytest.mark.parametrize("role,line", [
    ("submitted", "15:58 | Desk | Q48/R2 was uploaded"),
    ("submitted", "15:58 | Desk | Q47/R1 was uploaded"),
    ("submitted", "15:58 |    | Q47/R2 was uploaded"),
    ("submitted", "15:58 | Desk |   "),
    ("deadline", "Q47/R2 due at 15:59"),
    ("deadline", "Q47/R2 no time shown"),
])
def test_hidden_or_mismatched_private_observation_never_becomes_a_role(client, role, line):
    case = new(client, text=line+"\r\nControl")
    pick = {"start": 0, "end": len(line), "revision": "R2"}
    path = "/api/branches/" + case["branch_id"]
    p = client.put(address(case),json=inputs(read(client,case),
        {**CHOICES,"record":"Q47","revision":"R2","picks":{role:pick}})).json()
    review = client.post(path + "/case-reviews",json=command(p,kind="window",body={
        "as_of":"16:00","slots":{role:{"basis":"same_day_minute","known_at":"15:58"}}})).json()
    req = {**FIXTURE["private_case"]["request"],"blueprint_id":case["blueprint"]["id"],
           "base_rev":case["rev"],"mapping_receipt":p["receipt"],"review_receipt":review["receipt"],"selected_slots":[role]}
    submit(client,path,{**req,"selected_slots":[]})
    submit(client,path,req,409)


@pytest.mark.parametrize("orphan", [True,False])
def test_extra_cut_before_next_line_exception_is_not_complete(client,orphan):
    board=Board(client)
    board.attach("main","Some original record.")
    board.save()
    quote="This applies to all records"
    source=client.post("/api/blueprints/"+board.bp+"/sources",json={
        "title":"PRIVATE","text": quote + "\r\n   unless a counterparty objects.", "share_scope":"shareable"}).json()
    start,end = (len(quote)+2,len(quote + "\r\n   unless a counterparty objects.")) if orphan else (0,len(quote))
    span=dict(source_id=source["id"],version=1,sha256=source["sha256"],start=start,end=end,complete=True)
    submit(client,board.path,{**attached(board),"reviewed_ranges":[span]},422)


def test_discovery_disabled_and_database_busy_fail_without_payload(client, monkeypatch):
    import sqlite3
    path,_,req,_=private(client)
    with monkeypatch.context() as patch:
        patch.setattr(client.app.state,"inspection_enabled",False)
        assert submit(client,path,req,409)["code"] == "inspection_disabled"
    def busy(*args, **kwargs):
        err=sqlite3.OperationalError("SECRET")
        err.sqlite_errorcode=sqlite3.SQLITE_BUSY
        raise err
    monkeypatch.setattr(client.app.state.database,"connection",busy)
    submit(client,path,req,503)


@pytest.mark.parametrize("line,inclusive,status", [
    ("16:02 | Buyer | Q47/R2 was received", True, 409),
    ("Q47/R2 invite: by 16:02", None, 409),
    ("Q47/R2 invite: by 16:02", True, 200),
    ("Q47/R2 invite: before 16:02", False, 200),
])
def test_visible_policy_cutoff_is_not_a_late_event(client,line,inclusive,status):
    case = new(client,text=line)
    path = "/api/branches/" + case["branch_id"]
    pick = {"start":0,"end":len(line),"revision":"R2"}
    p = client.put(address(case),json=inputs(read(client,case),
        {**CHOICES,"record":"Q47","revision":"R2","cutoff":"16:02","inclusive":inclusive,
         "picks":{"deadline":pick}})).json()
    review = client.post(path + "/case-reviews",json=command(p,kind="window",body={
        "as_of":"16:00","slots":{"deadline":{"basis":"same_day_minute","known_at":"15:45"}}})).json()
    req = {**FIXTURE["private_case"]["request"],"blueprint_id":case["blueprint"]["id"],"base_rev":case["rev"],
           "mapping_receipt":p["receipt"],"review_receipt":review["receipt"],"selected_slots":["deadline"]}
    submit(client,path,req,status)
