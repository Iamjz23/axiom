"""A transaction can commit just before access is revoked or the second tab wins."""
from contextlib import contextmanager

from fastapi.testclient import TestClient
import pytest

from axiom import envelope
from axiom.config import Settings
from axiom.main import create_app
from tests.test_case_intake import client, new
from tests.test_case_receipt import CHOICES, address, inputs, read, refused, withdraw


def reinstate(c, case, id):
    url = "/api/blueprints/" + case["blueprint"]["id"] + "/withdrawals/" + id + "/reinstate"
    assert c.post(url, json={"actor": "Fixture", "reason": "Test only"}).status_code == 201


def test_clear_lost_ack_and_late_capture_never_rebind(client):
    case = new(client)
    url = address(case)
    first = inputs(read(client, case))
    saved = client.put(url, json=first).json()
    clear = inputs(saved, None)
    assert saved["choices"] == CHOICES
    second = client.put(url, json=clear)
    expected = second.json()
    assert expected["receipt"] != saved["receipt"] and expected["choices"] is None
    assert second.headers["cache-control"] == "no-store"
    assert client.put(url, json=clear).json() == expected == read(client, case)
    with client.app.state.database.connection() as tx:
        assert tx.execute("SELECT count(*) FROM case_mapping_versions").fetchone()[0] == 2
    refused(client.put(url, json=first))
    refused(client.put(url, json=inputs(saved, CHOICES)))
    refused(client.get(url, params={"base_rev": 0, "expected_receipt": saved["receipt"]}))
    change = withdraw(client, case)
    refused(client.put(url, json=clear))
    reinstate(client, case, change["id"])
    refused(client.put(url, json=clear))
    refused(client.get(url, params={"base_rev": 0, "expected_receipt": expected["receipt"]}))
    current = read(client, case)
    assert current["choices"] is None and current["receipt"] != expected["receipt"]


@pytest.mark.parametrize("patch", [
    {"branch_revision": False}, {"destination": "provider"}, {"policy_revision": ""},
    {"permitted_fingerprint": "not-a-hash"}, {"expires_at": "2000-01-01T00:00:00Z"},
    {"expires_at": "wrong"}, {"withdrawn": None}, {"sources": None}, {"sources": "wrong"},
])
def test_malformed_grant_is_not_a_local_read_or_write(client, monkeypatch, patch):
    case = new(client)
    before = read(client, case)
    real = envelope.read_envelope
    monkeypatch.setattr(envelope, "read_envelope", lambda *a, **kw: {**real(*a, **kw), **patch})
    refused(client.get(address(case) + "?base_rev=0"))
    refused(client.put(address(case), json=inputs(before)))
    monkeypatch.setattr(envelope, "read_envelope", real)
    assert read(client, case) == before


@pytest.mark.parametrize("operation", ["clear", "save", "retry", "read"])
@pytest.mark.parametrize("interrupt", ["withdraw", "withdraw-reinstate", "replace"])
def test_no_stale_echo_across_transaction_exit(tmp_path, monkeypatch, operation, interrupt):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c, TestClient(
        create_app(Settings.for_test(tmp_path))
    ) as other:
        case = new(c)
        url = address(case)
        command = inputs(read(c, case))
        if operation in ("clear", "retry"):
            state = c.put(url, json=command).json()
            if operation == "clear":
                command = inputs(state, None)
        db = c.app.state.database
        op = "connection" if operation == "read" else "write"
        real = getattr(db, op)
        fired = []

        @contextmanager
        def crossing():
            with real() as tx:
                yield tx
            if not fired:
                fired.append(True)
                if interrupt == "replace":
                    packet = read(other, case)
                    result = other.put(url, json=inputs(packet, {**CHOICES, "record": "other"}))
                    assert result.status_code == 200
                else:
                    change = withdraw(other, case)
                    if interrupt == "withdraw-reinstate":
                        reinstate(other, case, change["id"])

        monkeypatch.setattr(db, op, crossing)
        response = c.get(url + "?base_rev=0") if operation == "read" else c.put(url, json=command)
        assert fired == [True]
        refused(response)
        assert case["source_id"] not in response.text and case["source_sha256"] not in response.text
        if operation != "read":
            refused(c.put(url, json=command))
