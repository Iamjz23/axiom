"""D4: one modeled scalar, immutable permission- and execution-bound pin."""
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

import pytest

from axiom import db as dbmod, envelope, replay, store
from axiom.graph import GraphIn
from test_migration_atomicity import v1_database
from test_plan_replay import PLAN, branch, cards, client, fork, plan, save, setup_plan, v2
from test_vector_replay import VECTOR, joint, vector

SECRET = "CustomerPrivateCheckText"
BASE = "/api/branches/{}/plan-probes"


def recipe(node="ap-translator", kind="capacity", seconds=40, index=None, **kw):
    return {
        "base_rev": 0, "version": 1, "engine_version": VECTOR, "target": 10,
        "axis": {"node_id": node, "kind": kind, "secondary_index": index},
        "value_seconds": seconds, **kw,
    }


def pin(client, body=None, key="joint"):
    return client.post(BASE.format(key), json=body or recipe())


def pins(client, key="joint", rev=0):
    return client.get(BASE.format(key), params={"base_rev": rev})


def good(response):
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert SECRET not in response.text
    return response.json()


def bad(response, status=422):
    assert response.status_code == status, response.text
    assert response.headers["cache-control"] == "no-store"
    assert SECRET not in response.text and "pins" not in response.text


def rows(client):
    with client.app.state.database.connection() as tx:
        return [dict(r) for r in tx.execute("SELECT * FROM plan_probes")]


def test_actual_atomic_scalar_strict_receipt_dedup_and_no_graph_change(client):
    graph = vector()
    cards(graph)["ap-translator"]["title"] = SECRET
    joint(client,graph)
    original = branch(client,"joint")
    bad(pin(client,recipe(expected_receipt="a"*64)),409)
    assert rows(client) == []
    saved = good(pin(client))
    assert set(saved) == set(recipe()) | {"branch_id","receipt","before","after"}
    assert saved["branch_id"] == "joint" and len(bytes.fromhex(saved["receipt"])) == 32
    assert saved["before"] == {
        "arrived":10,"completed":9,"held":0,"rejected":0,"deferred":1,
        "capacityUnknown":0,"retryAttempts":0,
    }
    assert saved["after"] == {**saved["before"], "completed":10, "deferred":0}
    assert saved == good(pin(client)) == good(pin(client,recipe(expected_receipt=saved["receipt"])))
    bad(pin(client,recipe(seconds=41,expected_receipt=saved["receipt"])),409)
    bad(pin(client,recipe(target=9,expected_receipt=saved["receipt"])),409)
    assert good(pins(client)) == {"branch_id":"joint","base_rev":0,"pins":[saved],"stale_count":0}
    assert len(rows(client)) == 1 and SECRET not in str(rows(client))
    assert branch(client,"joint") == original
    assert client.get("/api/branches/joint/probes?base_rev=0").status_code == 422


def test_bounded_axes_on_both_plans_and_content_identity(client):
    g = plan()
    cards(g)["ap-approval"]["gates"][0]["state"] = "pass"
    setup_plan(client,g)
    answer = good(pin(client,recipe("ap-signer",seconds=120,engine_version=PLAN),"plan"))
    assert [answer[key]["completed"] for key in ("before","after")] == [9,10]
    assert fork(client,"plan",vector(),key="joint",upgrade=VECTOR).status_code == 201
    a = good(pin(client,recipe("ap-sign","secondary",10,0)))
    b = good(pin(client,recipe("ap-sign","primary",121)))
    c = good(pin(client,recipe("ap-translator",seconds=0)))
    assert [x["after"]["completed"] for x in (a,b,c)] == [10,8,8]
    assert len({x["receipt"] for x in (a,b,c,answer)}) == 4
    assert len(rows(client)) == 4


def test_reject_extra_or_untrusted_inputs_even_when_well_formed(client):
    _, parent = joint(client)
    for body in [
        recipe(version=True), recipe(target=True), recipe(target=0), recipe(target=11),
        recipe(base_rev=0.0), recipe(seconds=0.0), recipe(seconds=None), recipe(seconds=20),
        recipe(seconds=10**9+1), recipe("ap-sign","primary",0), recipe("ap-sign","secondary",86401,0),
        recipe("ap-sign","primary",1,0), recipe("ap-sign","secondary",1,None),
        recipe("ap-sign","secondary",1,1), recipe("ap-sign","secondary",1,False),
        recipe("ap-sign","capacity"), recipe("ap-approval","gate"), recipe("notHere"),
        recipe(engine_version="routed-week/1"), recipe(engine_version=PLAN),
        recipe(certificate=SECRET), recipe(verdict=SECRET), recipe(before={"private":SECRET}),
        recipe(expected_receipt=None), recipe(expected_receipt=SECRET),
        recipe(axis={"kind":"capacity","node_id":"ap-translator"}),
    ]:
        bad(pin(client,body))
    bad(pin(client,key=parent))
    data = json.dumps(recipe()).replace('"target": 10','"target": 2, "target": 10')
    bad(client.post(BASE.format("joint"),content=data,headers={"content-type":"application/json"}))
    bad(pins(client,rev=SECRET))
    assert not rows(client)


@pytest.mark.parametrize("failure",["unknown","fail","missing","capacity","disputed"])
def test_never_pin_an_uncertain_or_unauthorized_increase(client,failure):
    g = vector()
    if failure == "disputed":
        cards(g)["ap-exception"]["provenance"] = {"activeSeconds":"disputed"}
    elif failure == "capacity":
        cards(g)["ap-signer"]["availableSeconds"] = None
    elif failure == "missing":
        cards(g)["ap-approval"]["gates"] = []
    else:
        cards(g)["ap-approval"]["gates"][0]["state"] = failure
    joint(client,g)
    bad(pin(client))
    assert not rows(client)


@pytest.mark.parametrize("when",["parent","saved","private","build","foreign"])
def test_reopen_and_recheck_fail_closed_on_scope_drift(client,monkeypatch,when):
    bp,_ = joint(client)
    saved = good(pin(client))
    check = recipe(expected_receipt=saved["receipt"])
    if when=="parent":
        assert save(client,plan()).status_code==200
    elif when=="saved":
        assert save(client,vector(),key="joint").status_code==200
        assert good(pins(client,rev=1)) == {"branch_id":"joint","base_rev":1,"pins":[],"stale_count":1}
    elif when=="private":
        store.add_source(client.app.state.database,bp,title=SECRET,text=SECRET)
    elif when=="foreign":
        assert fork(client,"joint",vector(),key="other").status_code==201
        assert good(pins(client,"other"))["pins"] == []
        bad(pin(client,check,"other"),409)
        assert len(rows(client))==1
        return
    else:
        old = replay.build_identity()
        monkeypatch.setattr(replay,"build_identity",lambda:(old[0],old[1][:16]+"c"*48))
        assert good(pins(client))["pins"] == []
        bad(pin(client,check),409)
        return
    bad(pins(client),409)
    bad(pin(client,check),409)
    assert len(rows(client))==1


def test_recheck_permission_after_runner_outside_writer(client,monkeypatch):
    bp,_=joint(client)
    original = replay.evaluate
    called=[]
    def withdraw(**kw):
        answer=original(**kw)
        if not called:
            called.append(True)
            store.add_source(client.app.state.database,bp,title=SECRET,text=SECRET)
        return answer
    monkeypatch.setattr(replay,"evaluate",withdraw)
    bad(pin(client),409)
    assert called and not rows(client)


def test_full_trace_identity_not_just_counts(client,monkeypatch):
    joint(client)
    saved=good(pin(client))
    original=replay.evaluate
    def damaged(**kw):
        result=original(**kw)
        result["plan"]["attempts"][0][1]+=1
        return result
    monkeypatch.setattr(replay,"evaluate",damaged)
    bad(pin(client,recipe(expected_receipt=saved["receipt"])),409)
    bad(pin(client),409)
    assert len(rows(client))==1


def test_local_replay_unavailable_is_not_a_success_or_raw_diagnostic(client,monkeypatch):
    joint(client)
    def unavailable(**kw):
        raise replay.ReplayUnavailable(SECRET)
    monkeypatch.setattr(replay,"evaluate",unavailable)
    bad(pin(client),503)
    assert not rows(client)


def test_concurrent_exact_requests_and_append_only_branch_guard(client):
    bp,_ = joint(client)
    with ThreadPoolExecutor(max_workers=3) as pool:
        ids=list(pool.map(lambda i:good(pin(client))["receipt"],range(3)))
    assert len(set(ids))==1 and len(rows(client))==1
    db=client.app.state.database
    with db.write() as tx:
        for query in ("UPDATE plan_probes SET base_rev=1","DELETE FROM plan_probes"):
            with pytest.raises(sqlite3.IntegrityError):
                tx.execute(query)
    assert client.delete("/api/branches/joint?base_rev=0").json()["code"]=="branch_has_history"
    assert client.delete(f"/api/blueprints/{bp}").status_code==200
    with db.connection() as tx:
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()
    assert not rows(client)


def test_migration_44_to_45_preserves_ordinary_work(tmp_path):
    db=dbmod.Database(v1_database(tmp_path/"synthetic.sqlite"))
    with db.connection() as tx:
        for version in range(2,45):
            dbmod.apply_migration(tx,version,dbmod.migration_script(version).read_text(encoding="utf8"))
        assert tx.execute("PRAGMA user_version").fetchone()[0]==44
    store.create_blueprint(db,title="Sample",mode="business",graph=GraphIn.model_validate(v2()),branch_id="safe")
    with db.connection() as tx:
        prior=tuple(tx.execute("SELECT * FROM branches WHERE id='safe'").fetchone())
    db.initialize()
    with db.connection() as tx:
        assert tx.execute("PRAGMA user_version").fetchone()[0]>=45
        assert tuple(tx.execute("SELECT * FROM branches WHERE id='safe'").fetchone())==prior
        assert not tx.execute("SELECT 1 FROM plan_probes").fetchall()
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()


@pytest.mark.parametrize("change",["withdraw-reinstate","restored-content"])
def test_exact_source_identity_and_permission_history_are_bound(client,change):
    bp,_=joint(client)
    db=client.app.state.database
    def source(payload):
        return store.add_source(db,bp,title="Fiction",text=payload,source_key="source",
                                source_id="ref",share_scope="shareable",captured_at="2026-01-12")
    source("Initial fixture")
    saved=good(pin(client))
    check=recipe(expected_receipt=saved["receipt"])
    if change=="withdraw-reinstate":
        path=f"/api/blueprints/{bp}/withdrawals"
        why={"actor":"Demo","reason":SECRET}
        response=client.post(path,json={**why,"subject_kind":"source","subject_id":"ref"})
        assert response.status_code==201
        bad(pins(client),409)
        bad(pin(client,check),409)
        assert client.post(path+"/"+response.json()["id"]+"/reinstate",json=why).status_code==201
        store.set_source_share(db,"ref","shareable")
    else:
        # Simulate an independently restored fixture with the same public
        # identity, version and permissions but different content digest.
        with db.write() as tx:
            tx.execute("DELETE FROM sources WHERE id='ref'")
        source(SECRET)
    assert good(pins(client)) == {"branch_id":"joint","base_rev":0,"pins":[],"stale_count":1}
    bad(pin(client,check),409)
    assert good(pin(client))["receipt"]!=saved["receipt"]


@pytest.mark.parametrize("defect",["expiry","policy","permitted","blocked","logs"])
def test_unusable_scope_returns_no_cached_pin(client,monkeypatch,defect):
    joint(client)
    saved=good(pin(client))
    original=envelope.read_envelope
    def malformed(*args,**kw):
        policy=original(*args,**kw)
        key={"expiry":"expires_at","policy":"policy_revision","permitted":"permitted_fingerprint"}.get(defect,defect)
        policy[key]="2001-01-01T00:00:00Z" if defect=="expiry" else SECRET
        return policy
    monkeypatch.setattr(envelope,"read_envelope",malformed)
    bad(pins(client),409)
    bad(pin(client,recipe(expected_receipt=saved["receipt"])),409)


@pytest.mark.parametrize("promise",[None,5])
def test_unreachable_failed_or_unknown_delivery_gate_is_not_a_stageable_scalar(client,promise):
    graph=vector()
    cards(graph)["ap-demand"].update(buyerMaxDays=3,promisedDays=promise)
    # No one reaches the delivery check. The physical ledger alone cannot
    # establish that all of the required authorizations are resolved.
    cards(graph)["ap-clerk"]["availableSeconds"]=0
    joint(client,graph)
    bad(pin(client))
    assert not rows(client)


def test_standalone_unclaimed_constraint_is_not_an_axis(client):
    graph=vector()
    extra=next(n for n in graph["nodes"] if n["id"]=="ap-signer")
    graph["nodes"].append({**extra,"id":"unconnected","data":{**extra["data"],"resourceId":"idle"}})
    joint(client,graph)
    bad(pin(client,recipe("unconnected")))
    assert not rows(client)


def test_transaction_failure_after_insert_rolls_back_without_echo(client):
    joint(client)
    with client.app.state.database.write() as tx:
        tx.execute("""CREATE TRIGGER rollback_test AFTER INSERT ON plan_probes
                   BEGIN SELECT RAISE(ABORT,'CustomerPrivateCheckText'); END""")
    bad(pin(client),503)
    assert not rows(client)


def test_pins_bound_and_recheck_remain_available_when_full(client,monkeypatch):
    from axiom import plan_probes
    assert plan_probes.MAX_PINS==32
    monkeypatch.setattr(plan_probes,"MAX_PINS",2)
    joint(client)
    first=good(pin(client))
    good(pin(client,recipe(seconds=41)))
    bad(pin(client,recipe(seconds=42)),409)
    assert first==good(pin(client,recipe(expected_receipt=first["receipt"])))
    assert first==good(pin(client))
    assert len(rows(client))==2
