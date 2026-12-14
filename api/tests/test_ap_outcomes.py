"""One locally permissioned invoice policy; never a payment or a causal claim."""

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import drawer, store
from axiom.config import Settings
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.mapping import Mapping
from axiom.main import create_app

CSV = (Path(__file__).resolve().parents[2] / "fixtures/studio/ap-cutoff.synthetic.csv").read_text(encoding="utf-8")
MAP = dict(case_key="invoice_id", activity="activity", role="role", timestamp="at",
           time_format="%Y-%m-%dT%H:%M:%S%z", currency="CAD")
CLOCK = dict(window_start="2026-02-06T09:00:00-05:00", cutoff="2026-02-06T17:00:00-05:00",
             observed_through="2026-02-06T22:00:00Z")
BASE = dict(**CLOCK, base_rev=0, policy_id="AP-1", required_role="reviewer", basis="synthetic",
            confirmed_invoice=True, confirmed_authorized=True)


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c:
        yield c


def board(c):
    data = store.create_blueprint(
        c.app.state.database, title="Synthetic test", mode="business", graph=GraphIn(nodes=[], edges=[]),
    )
    return data["blueprint"]["id"], f"/api/branches/{data['branch_id']}/ap-outcomes"


def commit(c, bp, text=CSV, **mapping):
    db = c.app.state.database
    columns = Mapping(**{**MAP, **mapping})
    preview = batches.preview_import(db, bp, text, columns)
    item = batches.commit_import(db, bp, text, columns, preview["preview_fingerprint"])
    return {"import_id": item["id"], "fingerprint": item["fingerprint"]}


def check(c, url, current, **kwargs):
    response = c.post(url, json={**BASE, "current": current, **kwargs})
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert "DEMO-" not in response.text and "AP-1" not in response.text
    return response.json()


def without(text, mark):
    return "\n".join(row for row in text.splitlines() if mark not in row) + "\n"


def test_aggregate_two_observed_metrics_preserve_grain_clock_and_privacy(client):
    bp, url = board(client)
    ref = commit(client, bp)
    result = check(client, url, ref)
    report = result["current"]
    assert result["basis"] == "synthetic" and result["local_only"]
    assert result["comparison"] is None and result["reference"] is None
    assert report["status"] == "stop" and report["scope"] == "private"
    assert report["records"] == 15 and report["invoices"] == 4 and report["excluded"] == 1
    assert report["open"] == {"numerator": 2, "denominator": 3, "confirmed": 2, "unknown": 0}
    assert report["unsafe"] == {"numerator": 1, "denominator": 2, "confirmed": 1, "unknown": 0}
    assert report["authority_unknown"] == 0
    assert any(8 in item["lines"] and 10 in item["lines"] for item in report["witnesses"])
    assert check(client, url, ref, expected_receipt=result["receipt"]) == result
    with client.app.state.database.connection() as tx:
        assert tx.execute("SELECT count(*) FROM trials").fetchone()[0] == 0
        assert tx.execute("SELECT count(*) FROM commercial_artifacts").fetchone()[0] == 0


def test_missing_never_becomes_zero_or_erases_known_stop(client):
    bp, url = board(client)
    for marker, metric, numerator, denominator in [
        # Open without an eligibility observation is not a confirmed eligible miss.
        ("DEMO-C,OPEN", "open", 1, 3), ("DEMO-C,ELIGIBLE", "open", 1, None),
        ("DEMO-C,NOT_ADVANCED", "unsafe", 1, None), ("DEMO-A,PROOF", "unsafe", 1, 2),
    ]:
        ref = commit(client, bp, without(CSV, marker))
        result = check(client, url, ref)["current"]
        assert result["status"] == "stop"
        assert result[metric] == {"numerator": None, "denominator": denominator,
                                  "confirmed": numerator, "unknown": 1}
        assert result["issues"]
    only_excluded = "\n".join(s for s in CSV.splitlines() if not s.startswith(("DEMO-A", "DEMO-B", "DEMO-C")))
    result = check(client, url, commit(client, bp, only_excluded))["current"]
    for metric in ("open", "unsafe"):
        assert result[metric]["numerator"] is None and result[metric]["denominator"] == 0


def test_no_approval_or_proof_inference_from_ties_wrong_roles_or_late_events(client):
    bp, url = board(client)
    clean = CSV.replace("PROOF_MISSING", "PROOF_PRESENT")
    for text in [
        without(clean, "DEMO-A,APPROVED"), clean.replace("09:10:00", "09:11:00"),
        clean.replace("09:10:00", "09:12:00"), clean.replace("00-05:00,reviewer,", "00-05:00,clerk,"),
    ]:
        report = check(client, url, commit(client, bp, text))["current"]
        assert report["authority_unknown"] >= 1 and report["status"] == "unknown"
    for text in [
        clean.replace("09:05:00", "09:11:00"), clean.replace("09:05:00", "09:12:00"),
        clean.replace("2026-02-06T09:05:00-05:00", ""), clean.replace("09:05:00-05:00", "09:05:00"),
        clean.replace("DEMO-A,PROOF_PRESENT", "DEMO-A,UNKNOWN"),
    ]:
        report = check(client, url, commit(client, bp, text))["current"]
        assert report["unsafe"]["numerator"] is None and report["status"] == "unknown"


def test_only_explicit_mapped_and_authorized_invoice_inputs(client):
    bp, url = board(client)
    ref = commit(client, bp)
    for updates in [
        {"base_rev": 1}, {"confirmed_invoice": False}, {"confirmed_authorized": False},
        {"policy_id": "other"}, {"basis": "redacted"}, {"required_role": "clerk"},
        {"cutoff": "2026-02-06T17:00:00"}, {"observed_through": "2026-02-06T16:59:59-05:00"},
        {"expected_receipt": "0"*64}, {"current": {**ref, "fingerprint": "0"*64}}, {"unit": "private-key"},
    ]:
        response = client.post(url, json={**BASE, "current": ref, **updates})
        assert response.status_code in (409, 422), response.text
        assert "private-key" not in response.text and "DEMO-" not in response.text
    for mapping in [{"role": None}, {"parent_key": "role"}, {"grain": "invoice_id"}]:
        wrong = commit(client, bp, **mapping)
        assert client.post(url, json={**BASE, "current": wrong}).status_code == 422
    other, _ = board(client)
    assert client.post(url, json={**BASE, "current": commit(client, other)}).status_code == 404


def test_quarantine_unassigned_id_repeated_actions_and_duplicate_lines(client):
    bp, url = board(client)
    clean = CSV.replace("PROOF_MISSING", "PROOF_PRESENT")
    no_id = clean.replace("DEMO-A", "", 1)
    report = check(client, url, commit(client, bp, no_id))["current"]
    assert report["open"]["numerator"] is None and report["open"]["denominator"] is None
    assert report["unassigned_rows"] == 1 and report["status"] == "unknown"
    duplicate = clean + clean.splitlines()[4] + "\n"
    report = check(client, url, commit(client, bp, duplicate))["current"]
    assert report["duplicates"] == 1 and report["unsafe"]["denominator"] == 2
    repeated = clean + clean.splitlines()[4].replace("09:11:00", "09:15:00") + "\n"
    report = check(client, url, commit(client, bp, repeated))["current"]
    assert report["unsafe"]["numerator"] is None and report["status"] == "unknown"


def test_exact_cohort_and_changed_invoice_displacement_not_a_winner(client):
    bp, url = board(client)
    clean = CSV.replace("PROOF_MISSING", "PROOF_PRESENT")
    baseline = commit(client, bp, clean)
    changed = clean.replace("DEMO-C,OPEN_AT", "DEMO-C,CLEARED_AT")
    current = commit(client, bp, changed)
    paired = check(client, url, current, reference=baseline)["comparison"]
    assert paired == {"state": "matched", "newly_open": 0, "newly_cleared": 1, "same_advances": True}
    displaced = changed.replace("DEMO-A,CLEARED_AT", "DEMO-A,OPEN_AT")
    mixed = check(client, url, commit(client, bp, displaced), reference=baseline)["comparison"]
    assert mixed["state"] == "displaced" and mixed["newly_open"] == mixed["newly_cleared"] == 1
    for other in [
        changed.replace("DEMO-C", "DEMO-Z"), changed.replace("DEMO-C,ELIGIBLE", "DEMO-C,EXCLUDED"),
        changed.replace("T11:00:00", "T11:05:00"),
    ]:
        unpaired = check(client, url, commit(client, bp, other), reference=baseline)["comparison"]
        assert unpaired["state"] == "different_cohort" and unpaired["newly_cleared"] is None
    unsafe = check(client, url, commit(client, bp), reference=baseline)["comparison"]
    assert unsafe["state"] == "blocked" and unsafe["newly_cleared"] is None


def test_withdrawn_or_superseded_scope_never_returns_earlier_metrics(client):
    db = client.app.state.database
    for action in ("withdraw", "supersede", "event", "mapping", "policy", "counts", "locator"):
        bp, url = board(client)
        ref = commit(client, bp)
        receipt = check(client, url, ref)["receipt"]
        with db.connection() as tx:
            source = tx.execute("SELECT * FROM sources WHERE blueprint_id=?", (bp,)).fetchone()
        if action == "withdraw":
            drawer.withdraw(db, bp, {"subject_kind": "source", "subject_id": source["id"],
                                     "reason": "private-reason", "actor": "private-actor"})
        elif action == "supersede":
            store.add_source(db, bp, source_key=source["source_key"], title="replacement", text="updated")
        elif action == "policy":
            store.add_source(db, bp, title="another source", text="updated")
        else:
            with db.write() as tx:
                if action == "event":
                    tx.execute("UPDATE case_events SET role='other' WHERE blueprint_id=?", (bp,))
                elif action == "counts":
                    tx.execute("UPDATE imports SET rows_imported=rows_imported-1 WHERE blueprint_id=?", (bp,))
                elif action == "locator":
                    tx.execute("UPDATE case_events SET row_locator='wrong row' WHERE blueprint_id=?", (bp,))
                else:
                    tx.execute("UPDATE imports SET mapping_json=json_set(mapping_json, '$.role','at') WHERE blueprint_id=?", (bp,))
        failed = client.post(url, json={**BASE, "current": ref, "expected_receipt": receipt})
        assert failed.status_code == 409, failed.text
        assert failed.headers["cache-control"] == "no-store"
        assert "current" not in failed.json() and "DEMO-" not in failed.text and "private-" not in failed.text
