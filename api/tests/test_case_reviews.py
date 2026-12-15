"""Only reviewed, coded inputs for one current private mapping."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import json
import sqlite3

from fastapi.testclient import TestClient
import pytest

from axiom.config import Settings
from axiom.main import create_app
from tests.test_case_intake import client, new
from tests.test_case_receipt import CHOICES, address, inputs, read, refused, withdraw
from tests.test_case_continuity import reinstate


def mapped(c):
    case = new(c)
    packet = c.put(address(case), json=inputs(read(c, case))).json()
    return case, packet, address(case).replace("case-receipt", "case-reviews")


def query(packet):
    return {"base_rev": 0, "mapping_receipt": packet["receipt"]}


def command(packet, id="1", parent=None, kind="prediction", body=None):
    return {**query(packet), "version": 1, "command_id": id * 32,
            "expected_parent": parent, "kind": kind,
            "body": {"choice": "entry"} if body is None else body}


WINDOW = {"as_of": "16:00", "slots": {"receipt": {"known_at": "16:07", "basis": "same_day_minute"}}}


def test_chain_empty_retry_revision_withdraw_and_aba(client):
    case, p, url = mapped(client)
    q = query(p)
    initial = client.get(url, params=q)
    assert initial.status_code == 200 and initial.headers["cache-control"] == "no-store"
    assert initial.json()["review_head"] is None
    first = command(p)
    ack = client.post(url, json=first)
    assert ack.status_code == 200 and ack.headers["cache-control"] == "no-store"
    assert client.post(url, json=first).json() == ack.json()
    a = ack.json()["review_head"]
    assert ack.json()["prediction"] == {"original": a, "choice": "entry"}
    refused(client.post(url, json={**first, "body": {"choice": "approval"}}))
    refused(client.post(url, json=command(p, "2")))
    next_cmd = command(p, "2", a, "window", WINDOW)
    second = client.post(url, json=next_cmd).json()
    b = second["review_head"]
    assert second["window"] == WINDOW and b != a
    refused(client.get(url, params={**q, "expected_parent": a}))
    refused(client.post(url, json=first))
    revision = {"choice": "dependency", "contrary": "receipt", "original": a}
    refused(client.post(url, json=command(p, "3", b, "revision", {**revision, "original": b})))
    refused(client.post(url, json=command(p, "3", b, "revision", {**revision, "contrary": "rule"})), 422)
    third = client.post(url, json=command(p, "3", b, "revision", revision)).json()
    assert third["revision"] == revision and third["prediction"] == ack.json()["prediction"]
    assert third == client.get(url, params=q).json()
    fourth = client.post(url, json=command(p, "4", third["review_head"], "withdraw_review", {})).json()
    assert not any(fourth[k] for k in ("revision", "prediction", "window", "manifest"))
    assert fourth["review_head"] and len({x["receipt"] for x in (initial.json(), ack.json(), second, third, fourth)}) == 5
    refused(client.post(url, json=first))
    assert client.post(url, json=command(p, "5", fourth["review_head"])).status_code == 200
    for choices in (None, CHOICES):
        p = client.put(address(case), json=inputs(p, choices)).json()
        refused(client.get(url, params=q))
        refused(client.post(url, json=first))
        if not choices:
            refused(client.post(url, json=command(p, "6")))
        else:
            reopened = client.get(url, params=query(p)).json()
            assert reopened["review_head"] is reopened["prediction"] is None
            refused(client.post(url, json=command(p)))
            assert client.post(url, json=command(p, "6")).status_code == 200
    with client.app.state.database.connection() as tx:
        rows = tx.execute("SELECT * FROM case_reviews ORDER BY sequence").fetchall()
        assert [r["sequence"] for r in rows] == list(range(1, 7))
        assert "Received" not in str([tuple(r) for r in rows])
        with pytest.raises(sqlite3.IntegrityError):
            tx.execute("UPDATE case_reviews SET body_json='{}'")
    assert client.delete("/api/blueprints/" + case["blueprint"]["id"]).status_code in (200, 204)
    with client.app.state.database.connection() as tx:
        assert not tx.execute("SELECT * FROM case_reviews").fetchall()


def test_no_reflection_duplicate_keys_invalid_known_times(client):
    case, p, url = mapped(client)
    base = command(p)
    for patch in [{"version": True}, {"version": 1.0}, {"base_rev": False}, {"target": "Q-900"},
                  {"body": {"choice": "entry", "reason": "Q-900"}}, {"body": {"choice": "Q-900"}},
                  {"kind": "model_answer"}, {"kind": "window", "body": {**WINDOW, "slots": {}}},
                  {"kind": "window", "body": {**WINDOW, "as_of": "16:02:00"}},
                  {"kind": "window", "body": {**WINDOW, "slots": {"receipt": {"known_at": None, "basis": "same_day_minute"}}}}]:
        refused(client.post(url, json={**base, **patch}), 422)
    for raw in [b'{"private":"Q-900"', b'{"version":1,' + json.dumps(base).encode()[1:], b"[" * 2000, b"x" * 200000]:
        refused(client.post(url, content=raw, headers={"Content-Type": "application/json"}), 422)
    refused(client.get(url, params={**query(p), "raw": "Q-900"}), 422)
    refused(client.get(url + "?base_rev=0&base_rev=1"), 422)
    assert client.get(url, params=query(p)).json()["review_head"] is None


def test_two_writers(client):
    _, p, url = mapped(client)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda i: client.post(url, json=command(p, i)), ["a", "b"]))
    assert sorted(r.status_code for r in results) == [200, 409]


@pytest.mark.parametrize("interrupt", ["move", "withdraw", "reinstate"])
@pytest.mark.parametrize("method", ["read", "write", "retry"])
def test_second_connection_wins_before_ack(tmp_path, monkeypatch, method, interrupt):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c, TestClient(
        create_app(Settings.for_test(tmp_path))
    ) as other:
        case, p, url = mapped(c)
        if method != "write":
            assert c.post(url, json=command(p)).status_code == 200
        db = c.app.state.database
        op = "connection" if method == "read" else "write"
        real = getattr(db, op)
        fired = []

        @contextmanager
        def crossing():
            with real() as tx:
                yield tx
            if not fired:
                fired.append(True)
                if interrupt == "move":
                    parent = other.get(url, params=query(p)).json()["review_head"]
                    assert other.post(url, json=command(p, "2", parent, "window", WINDOW)).status_code == 200
                else:
                    event = withdraw(other, case)
                    if interrupt == "reinstate":
                        reinstate(other, case, event["id"])

        monkeypatch.setattr(db, op, crossing)
        response = c.get(url, params=query(p)) if method == "read" else c.post(url, json=command(p))
        assert fired == [True]
        refused(response)
        refused(c.post(url, json=command(p)))


def test_package_anchors_are_distinct_exact_and_typed(client):
    lines = ["\U0001f9fe R2 REQ", "6 C2", "R2 SENT", "4 C2", "15:58 | desk | R2 uploaded SENT", "rule"]
    text = "\r\n".join(lines)
    case = new(client, text=text)
    def loc(i):
        start = text.index(lines[i])
        return dict(start=start, end=start + len(lines[i]))
    picks = {role: {**loc(i), "revision": "R2"} for role, i in
             {"requirements": 0, "contents": 2, "submitted": 4, "rule": 5}.items()}
    choices = {**CHOICES, "revision": "R2", "picks": picks}
    packet = client.put(address(case), json=inputs(read(client, case), choices)).json()
    url = address(case).replace("case-receipt", "case-reviews")
    common = dict(line_key="ctrl", variant="C2", unit="ea", scale=0, zero_permitted=False)
    a = {**common, **loc(1), "quantity": "6"}
    b = {**common, **loc(3), "quantity": "4"}
    header = dict(record="Q-900", revision="R2", complete=True)
    required = {**header, "package_ref": "REQ", "rows": [a]}
    submitted = {**header, "package_ref": "SENT", "rows": [b]}
    body = dict(upload_slot="submitted", required=required, submitted=submitted)
    cmd = command(packet, kind="manifest", body=body)
    for change in [loc(5), loc(1), loc(2), loc(4), {"start": b["start"]+1}, {"end": b["end"]+1},
                   {"quantity": "4.00"}, {"quantity": "1e5"}, {"quantity": 4},
                   {"quantity": "0"}, {"unit": "private words"}, {"suggestion": "Q-900"}]:
        malformed = {**body, "submitted": {**submitted, "rows": [{**b, **change}]}}
        refused(client.post(url, json={**cmd, "body": malformed}), 422)
    refused(client.post(url, json={**cmd, "body": {**body, "upload_slot": "receipt"}}), 422)
    for changed in [dict(revision="R1"), dict(record="OTHER")]:
        foreign = {**body, "required": {**required, **changed}}
        refused(client.post(url, json={**cmd, "body": foreign}), 422)
    stale = {**choices, "picks": {**picks, "contents": {**picks["contents"], "revision": "R1"}}}
    previous = client.put(address(case), json=inputs(packet, stale)).json()
    refused(client.post(url, json=command(previous, kind="manifest", body=body)), 422)
    packet = client.put(address(case), json=inputs(previous, choices)).json()
    cmd = command(packet, kind="manifest", body=body)
    assert client.get(url, params={**query(packet), "expected_parent": ""}).status_code == 200
    result = client.post(url, json=cmd).json()
    refused(client.get(url, params={**query(packet), "expected_parent": ""}))
    assert result["manifest"] == body
    stamps = {slot: {"known_at": None, "basis": "unknown"} for slot in picks}
    window = dict(as_of="16:00", slots=stamps)
    w = command(packet, "2", result["review_head"], "window", window)
    refused(client.post(url, json=w), 422)
    stamps["rule"].update(applies="decision", effective_from="17:00", effective_until="16:00")
    refused(client.post(url, json=w), 422)
    stamps["rule"]["effective_until"] = None
    assert client.post(url, json=w).json()["window"] == window



def test_old_duplicate_role_mapping_stays_retro_only(client):
    case, p, url = mapped(client)
    # Older case-receipt/1 mappings may reuse a line for two roles.
    choices = {**CHOICES, "picks": {**CHOICES["picks"], "status": CHOICES["picks"]["receipt"]}}
    state = client.put(address(case), json=inputs(p, choices)).json()
    assert state["choices"] == choices
    window = {**WINDOW, "slots": {**WINDOW["slots"], "status": {"known_at": "15:56", "basis": "same_day_minute"}}}
    refused(client.post(url, json=command(state, kind="window", body=window)), 422)
    assert client.get(url, params=query(state)).json()["review_head"] is None
    assert read(client, case) == state
