"""Independent observation keys for public and synthetic purchase lines."""
import hashlib
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import drawer, store
from axiom.config import Settings
from axiom.graph import GraphIn
from axiom.imports import batches, po_traces as po
from axiom.imports.mapping import Mapping
from axiom.main import create_app

FIX = Path(__file__).resolve().parents[2] / "fixtures/recipes"
SYN = (FIX / "bpi2019_lines.synthetic.csv").read_text(encoding="utf-8")
REAL = (FIX / "bpi2019_lines.public.csv").read_text(encoding="utf-8")
MAP = dict(case_key="purchase_line", activity="activity", timestamp="at",
           time_format="%Y-%m-%dT%H:%M:%S.%f%z", currency="EUR")
BASE = dict(base_rev=0, confirmed_line=True, confirmed_authorized=True)


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c:
        yield c


def board(c):
    data = store.create_blueprint(c.app.state.database, title="Testing",
                                  mode="business", graph=GraphIn(nodes=[], edges=[]))
    return data["blueprint"]["id"], f"/api/branches/{data['branch_id']}/po-traces"


def commit(c, bp, text=SYN, **mapping):
    db = c.app.state.database
    columns = Mapping(**{**MAP, **mapping})
    preview = batches.preview_import(db, bp, text, columns)
    item = batches.commit_import(db, bp, text, columns, preview["preview_fingerprint"])
    return {"import_id": item["id"], "fingerprint": item["fingerprint"]}


def check(c, url, ref, **kwargs):
    response = c.post(url, json={**BASE, "current": ref, **kwargs})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert "line-" not in response.text and "other_" not in response.text
    return response.json()


def test_real_hand_key_file_reconciliation_and_scope(client):
    manifest = json.loads((FIX / "bpi2019_lines.public.json").read_text(encoding="utf-8"))
    assert manifest["csv_sha256_lf"] == hashlib.sha256(REAL.encode()).hexdigest()
    assert manifest["counts"]["events"] == 1_595_923
    assert manifest["counts"]["retained_events"] + manifest["counts"]["excluded_events"] == 1_595_923
    bp, url = board(client)
    for text in (REAL, REAL.replace("\n", "\r\n")):
        ref = commit(client, bp, text)
        result = check(client, url, ref)
        assert result["basis"] == "public" and result["doi"] == po.DOI
        assert result["event_count"] == 170 and result["source_version"] == 1
        assert result["scope"] == "private" and result["local_only"] is True
        lines = result["lines"]
        # Independent tally from the twelve original trace ordinals and all 170 coded rows.
        assert [line["trace"] for line in lines] == [1, 2, 3, 9, 10, 12, 13, 14, 15, 17, 482, 250691]
        assert [len(line["events"]) for line in lines] == [12, 15, 18, 8, 15, 13, 13, 38, 15, 13, 3, 7]
        assert [line["policy"] for line in lines] == (
            ["invoice_first_permitted"] + ["receipt_first"] * 9 + ["consignment", "two_way"])
        assert [line["relation"] for line in lines] == [
            "before", "before", "ambiguous", "missing", "before", "before", "before",
            "ambiguous", "before", "before", "not_applicable", "not_applicable"]
        assert lines[2]["reason"] == "reversal" and lines[7]["reason"] == "multiple"
        assert [e["ordinal"] for e in lines[2]["events"] if e["activity"] == "receipt_reversal"] == [12]
        assert sum(e["tied"] for e in lines[0]["events"]) > 1
        assert [e["row"] for line in lines for e in line["events"]] == list(range(2, 172))
        assert check(client, url, ref, expected_receipt=result["receipt"]) == result


def test_synthetic_hand_key_never_promotes_or_infers_labor(client):
    bp, url = board(client)
    report = check(client, url, commit(client, bp))
    assert report["basis"] == "synthetic" and report["doi"] is None
    lines = report["lines"]
    assert [line["relation"] for line in lines] == [
        "before", "after", "tied", "missing", "not_yet_observable", "ambiguous",
        "ambiguous", "ambiguous", "unknown", "not_applicable", "not_applicable", "unknown",
    ]
    assert lines[6]["reason"] == "possible_duplicate"
    assert all(line["question"] and not {"hours", "payment", "approval", "lead_time"} & line.keys()
               for line in lines)
    assert lines[8]["events"][1]["at"] is None
    assert lines[1]["policy"] == "invoice_first_permitted"
    assert sum(len(line["events"]) for line in lines) == len(SYN.splitlines()) - 1


def test_reject_forged_public_tails_and_unsafe_input_without_echo(client):
    bp, url = board(client)
    for text in [
        REAL.replace("invoice_record", "goods_receipt", 1), SYN.replace("synthetic", "public"),
        SYN.replace("2,goods_receipt,", "2,PRIVATE_TEXT,", 1),
        SYN[:SYN.rindex("line-12")], SYN.replace("line-02,2,", "line-01,1,"),
        SYN.replace(",complete,synthetic", ",complete,public", 1),
        SYN.replace("Z,yes,", ",yes,", 1), SYN.replace("line-01,1,2,", "line-01,1,1,"),
    ]:
        response = client.post(url, json={**BASE, "current": commit(client, bp, text)})
        assert response.status_code in (409, 422), response.text
        assert "PRIVATE_TEXT" not in response.text and "lines" not in response.json()
    wrong = commit(client, bp, role="trace")
    assert client.post(url, json={**BASE, "current": wrong}).status_code == 422


def test_pinned_permissions_and_event_reconstruction(client):
    db = client.app.state.database
    bp, url = board(client)
    ref = commit(client, bp)
    receipt = check(client, url, ref)["receipt"]
    for changed in ({"base_rev": 1}, {"confirmed_line": False}, {"confirmed_authorized": False},
                    {"current": {**ref, "fingerprint": "f"*64}}, {"expected_receipt": "e"*64}):
        assert client.post(url, json={**BASE, "current": ref, **changed}).status_code in (409, 422)
    with db.write() as tx:
        tx.execute("UPDATE case_events SET row_locator='not real' WHERE blueprint_id=?", (bp,))
    assert client.post(url, json={**BASE, "current": ref}).status_code == 409
    bp, url = board(client)
    ref = commit(client, bp)
    receipt = check(client, url, ref)["receipt"]
    with db.connection() as tx:
        src = tx.execute("SELECT source_id FROM imports WHERE blueprint_id=?", (bp,)).fetchone()[0]
    drawer.withdraw(db, bp, {"subject_kind": "source", "subject_id": src,
                             "reason": "PRIVATE_REASON", "actor": "PRIVATE_ACTOR"})
    for extra in ({}, {"expected_receipt": receipt}):
        response = client.post(url, json={**BASE, "current": ref, **extra})
        assert response.status_code == 409 and response.headers["cache-control"] == "no-store"
        assert "lines" not in response.json() and "PRIVATE" not in response.text
