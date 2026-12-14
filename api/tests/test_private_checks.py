"""Rejected private checks must not cache or reflect client inputs."""

import pytest
from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app


@pytest.mark.parametrize(("route", "code"), [
    ("/api/branches/nonexistent/evidence-check", "invalid_evidence_check"),
    ("/api/branches/nonexistent/ap-outcomes", "invalid_ap_outcomes"),
    ("/api/ap-practice", "invalid_ap_practice"),
    ("/api/branches/nonexistent/po-traces", "invalid_po_traces"),
])
def test_private_routes_never_echo_validation_payloads_or_cache_errors(tmp_path, route, code):
    marker = "PRIVATE_SOURCE_TEXT_MUST_NOT_LEAK"
    with TestClient(create_app(Settings.for_test(tmp_path))) as client:
        for body in ({"base_rev": marker, "unknown": marker}, [marker], {"target_id": marker}):
            rejected = client.post(route, json=body)
            assert rejected.status_code == 422
            assert rejected.headers["cache-control"] == "no-store"
            assert rejected.json()["code"] == code
            assert marker not in rejected.text
        forbidden = client.post(route, json={"unknown": marker}, headers={"origin": "https://elsewhere.invalid"})
        assert forbidden.status_code == 403
        assert forbidden.headers["cache-control"] == "no-store" and marker not in forbidden.text


@pytest.mark.parametrize(("field", "forged"), [
    ("blueprint_id", "other-project"), ("branch_id", "other-branch"), ("destination", "clipboard"),
    ("branch_revision", 76), ("policy_revision", "0" * 63), ("policy_revision", "z" * 64),
    ("permitted_fingerprint", "short"), ("expires_at", "2000-01-01T00:00:00+00:00"),
    ("expires_at", "2099-01-01T00:00:00+00:00"),
])
def test_a_receipt_from_another_scope_fails_before_any_local_read_or_release(
    tmp_path, monkeypatch, field, forged,
):
    from axiom import ap_outcomes_api, envelope

    graph = {"schema_version": 2, "nodes": [
        {"id": name, "type": "card", "position": {"x": i, "y": i},
         "data": {"family": family, "title": "PRIVATE NAME"}}
        for i, (name, family) in enumerate([("step", "process"), ("e1", "evidence")])
    ], "edges": [{"id": "ref", "relation": "attaches_evidence", "source": "e1", "target": "step"}]}
    with TestClient(create_app(Settings.for_test(tmp_path))) as client:
        created = client.post("/api/blueprints", json={"title": "test", "mode": "business", "graph": graph})
        assert created.status_code == 201, created.text
        path = "/api/branches/" + created.json()["branch_id"]
        check = {"base_rev": 0, "target_id": "step", "claim_id": "e1"}
        # A valid request reaches the distinction between no anchor and a stale scope.
        assert client.post(path + "/evidence-check", json=check).json()["status"] == "missing"
        original = envelope.read_envelope
        monkeypatch.setattr(envelope, "read_envelope", lambda *a, **kw: {**original(*a, **kw), field: forged})
        reads = []

        def read_if_reached(*_):
            reads.append(True)
            return {}, []

        monkeypatch.setattr(ap_outcomes_api, "_read", read_if_reached)
        outcomes = {
            "base_rev": 0, "current": {"import_id": "sample", "fingerprint": "f" * 64},
            "basis": "synthetic", "policy_id": "AP-1", "required_role": "reviewer",
            "window_start": "2026-02-06T09:00:00-05:00", "cutoff": "2026-02-06T17:00:00-05:00",
            "observed_through": "2026-02-06T22:00:00Z", "confirmed_invoice": True, "confirmed_authorized": True,
        }
        from axiom import po_traces_api

        monkeypatch.setattr(po_traces_api, "read_snapshot", read_if_reached)
        lines = {k: outcomes[k] for k in ("base_rev", "current", "confirmed_authorized")}
        lines["confirmed_line"] = True
        for route, body in (("/ap-outcomes", outcomes), ("/evidence-check", check), ("/po-traces", lines)):
            denied = client.post(path + route, json=body)
            assert not reads, "an unscoped receipt touched the cohort"
            assert denied.status_code == 409, denied.text
            assert denied.headers["cache-control"] == "no-store"
            assert "receipt" not in denied.json() and "PRIVATE NAME" not in denied.text
