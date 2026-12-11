"""M1.3-gap: the evidence manifest of a decision run is resolved by the server.

Handbook freeze exchange, step 1: "Resolve all owned identifiers on the server.
Include applied field-log versions and treatment of missing facts if they affect
the result." Step 3: "A mismatch refuses verified publication, preserves the
draft, states what moved and offers recompute."

Every case goes through the HTTP routes a client uses: add a real source, preview,
freeze. The expected values (versions, hashes, ids) are written here, not read back
from the code under test. The arithmetic is replayed by the real pinned runner, so
`verified` means the runner agreed, not that a stand-in did.
"""

from __future__ import annotations

import hashlib

import pytest
from fastapi.testclient import TestClient

from axiom import replay
from axiom.config import Settings
from axiom.main import create_app

pytestmark = pytest.mark.skipif(
    not replay.available(), reason="the replay bundle is not built (npm run build:replay in web/)"
)

SUPPLIER_TEXT = "The supplier confirms stock only after the deposit clears."
STEP = {
    "id": "step-1",
    "type": "card",
    "position": {"x": 0, "y": 0},
    "data": {"family": "process", "title": "Match receipt", "activeSeconds": 480},
}


def sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def evidence_card(source_id: str | None, review: str = "supported") -> dict:
    data = {"family": "evidence", "title": "Deposit rule", "review": review}
    if source_id is not None:
        data.update(sourceId=source_id, sourceStart=4, sourceEnd=12)
    return {"id": "ev-1", "type": "card", "position": {"x": 40, "y": 200}, "data": data}


class Notebook:
    """One notebook with a baseline and a fork, driven only through the HTTP routes."""

    def __init__(self, client: TestClient, title: str = "Evidence"):
        self.client = client
        created = client.post(
            "/api/blueprints",
            json={"title": title, "mode": "business", "graph": {"nodes": [STEP], "edges": []}},
        ).json()
        self.id = created["blueprint"]["id"]
        self.baseline = created["branch_id"]
        self.child = f"br_{title.lower()[:12]}".replace(" ", "")
        forked = client.post(
            f"/api/branches/{self.baseline}/fork",
            json={"child_id": self.child, "name": "Fork", "base_rev": 0},
        )
        assert forked.status_code == 201, forked.text

    def add_source(self, text: str = SUPPLIER_TEXT, key: str = "supplier-note", **extra) -> dict:
        response = self.client.post(
            f"/api/blueprints/{self.id}/sources",
            json={"title": "Supplier note", "text": text, "source_key": key, **extra},
        )
        assert response.status_code == 201, response.text
        return response.json()

    def bind_card(self, source_id: str | None, branch: str | None = None) -> None:
        """Save the fork (or `branch`) with an evidence card, optionally bound to a source."""
        branch = branch or self.child
        rev = self.client.get(f"/api/branches/{branch}").json()["rev"]
        saved = self.client.put(
            f"/api/branches/{branch}",
            json={
                "base_rev": rev,
                "graph": {"nodes": [STEP, evidence_card(source_id)], "edges": []},
            },
        )
        assert saved.status_code == 200, saved.text

    def pair(self) -> dict:
        return {
            "baseline_branch_id": self.baseline,
            "baseline_rev": self.client.get(f"/api/branches/{self.baseline}").json()["rev"],
            "candidate_branch_id": self.child,
            "candidate_rev": self.client.get(f"/api/branches/{self.child}").json()["rev"],
            "metric": "throughput",
            "engine_version": "serial-week/1",
        }

    def preview(self, manifest: list | None) -> dict:
        body = {**self.pair()}
        if manifest is not None:
            body["evidence_manifest"] = manifest
        response = self.client.post(f"/api/blueprints/{self.id}/decision-runs/preview", json=body)
        return response

    def freeze_body(self, preview: dict, manifest: list | None, **extra) -> dict:
        """The freeze a client sends after `preview`: the output comes from the runner."""
        replayed = replay.evaluate(
            baseline_graph=_dump(preview["baseline"]["graph"]),
            candidate_graph=_dump(preview["candidate"]["graph"]),
            baseline_name="Baseline",
            candidate_name="Fork",
        )
        body = {
            **self.pair(),
            "output": {
                **replayed,
                "baseline": {"name": "Baseline", "rev": preview["baseline"]["rev"]},
                "candidate": {"name": "Fork", "rev": preview["candidate"]["rev"]},
            },
            "expected_input_fingerprint": preview["input_fingerprint"],
            "expected_policy_version": preview["policy_version"],
            **extra,
        }
        if manifest is not None:
            body["evidence_manifest"] = manifest
        return body

    def freeze(self, preview: dict, manifest: list | None, **extra):
        return self.client.post(
            f"/api/blueprints/{self.id}/decision-runs",
            json=self.freeze_body(preview, manifest, **extra),
        )

    def runs(self) -> list:
        return self.client.get(f"/api/blueprints/{self.id}/decision-runs").json()["items"]


def _dump(graph: dict) -> str:
    import json

    return json.dumps(graph)


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(Settings.for_test(tmp_path)))


def source_pin(source: dict) -> dict:
    return {"kind": "source", "id": source["id"], "version": source["version"]}


# --- a real source at its real version ---------------------------------------------


def test_a_real_source_at_its_real_version_freezes_as_verified(client):
    notebook = Notebook(client)
    source = notebook.add_source()
    assert source["version"] == 1 and source["sha256"] == sha(SUPPLIER_TEXT)
    pin = {"kind": "source", "id": source["id"], "version": 1, "sha256": sha(SUPPLIER_TEXT)}

    preview = notebook.preview([pin])
    assert preview.status_code == 200, preview.text
    preview = preview.json()
    expected = [
        {
            "kind": "source",
            "id": source["id"],
            "source_key": "supplier-note",
            "version": 1,
            "sha256": sha(SUPPLIER_TEXT),
        }
    ]
    assert preview["evidence_manifest"] == expected
    assert preview["evidence_check"]["status"] == "resolved"
    assert preview["evidence_check"]["sources"] == 1

    frozen = notebook.freeze(preview, [pin], request_key="evidence-key-1")
    assert frozen.status_code == 201, frozen.text
    run = frozen.json()
    assert run["verification_status"] == "verified"
    assert run["evidence_manifest"] == expected
    assert run["verification"]["evidence_manifest"]["status"] == "resolved"
    assert len(run["verification"]["evidence_manifest"]["digest"]) == 64
    assert run["input_fingerprint"] == preview["input_fingerprint"]

    # A replay after a restart keeps the evidence record and the label.
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification_status"] == "verified"
    assert rechecked["verification"]["evidence_manifest"]["status"] == "resolved"


def test_the_stored_manifest_is_the_servers_not_the_callers(client):
    """A caller cannot smuggle its own bytes into the frozen record or the digest."""
    notebook = Notebook(client)
    source = notebook.add_source()
    preview = notebook.preview([source_pin(source)]).json()
    # The same source, pinned with a different (but accurate) cross-check, is the
    # same manifest: only what the server resolved is hashed.
    again = notebook.preview(
        [{"kind": "source", "id": source["id"], "version": 1, "sha256": sha(SUPPLIER_TEXT)}]
    ).json()
    assert again["input_fingerprint"] == preview["input_fingerprint"]
    # A different source changes the fingerprint.
    other = notebook.add_source(text="A different note.", key="other-note")
    changed = notebook.preview([source_pin(other)]).json()
    assert changed["input_fingerprint"] != preview["input_fingerprint"]


# --- identifiers the server cannot resolve -----------------------------------------


def test_an_unknown_source_id_is_refused_by_name(client):
    notebook = Notebook(client)
    pin = {"kind": "source", "id": "src-1", "version": 1}
    response = notebook.preview([pin])
    assert response.status_code == 404, response.text
    assert response.json()["code"] == "evidence_not_found"
    assert "src-1" in response.json()["message"]
    assert response.json()["details"] == {"kind": "source", "id": "src-1"}

    # The freeze refuses it too, and nothing was stored.
    preview = notebook.preview(None).json()
    frozen = notebook.freeze(preview, [pin])
    assert frozen.status_code == 404, frozen.text
    assert frozen.json()["code"] == "evidence_not_found"
    assert notebook.runs() == []


def test_a_source_owned_by_another_notebook_is_refused(client):
    notebook = Notebook(client, "Mine")
    elsewhere = Notebook(client, "Theirs")
    foreign = elsewhere.add_source(text="Their private note.", key="their-note")
    pin = source_pin(foreign)

    preview = notebook.preview(None).json()
    frozen = notebook.freeze(preview, [pin])
    assert frozen.status_code == 404, frozen.text
    body = frozen.json()
    assert body["code"] == "evidence_not_found"
    assert foreign["id"] in body["message"]
    # It does not say the id exists elsewhere.
    assert "another" not in body["message"].lower() and "theirs" not in body["message"].lower()
    assert notebook.runs() == []


def test_a_pin_that_names_the_wrong_version_is_a_conflict(client):
    notebook = Notebook(client)
    source = notebook.add_source()
    response = notebook.preview([{"kind": "source", "id": source["id"], "version": 2}])
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["code"] == "evidence_version_mismatch"
    assert "version 1" in body["message"] and "version 2" in body["message"]
    assert body["details"]["stored_version"] == 1 and body["details"]["pinned_version"] == 2


def test_a_source_entry_without_a_version_and_a_duplicate_are_422(client):
    notebook = Notebook(client)
    source = notebook.add_source()
    missing = notebook.preview([{"kind": "source", "id": source["id"]}])
    assert (missing.status_code, missing.json()["code"]) == (422, "invalid_evidence_manifest")
    twice = notebook.preview([source_pin(source), source_pin(source)])
    assert (twice.status_code, twice.json()["code"]) == (422, "invalid_evidence_manifest")
    mixed = notebook.preview([source_pin(source), {"id": "e1", "review": "supported"}])
    assert (mixed.status_code, mixed.json()["code"]) == (422, "invalid_evidence_manifest")
    extra = notebook.preview([{**source_pin(source), "verified": True}])
    assert (extra.status_code, extra.json()["code"]) == (422, "invalid_evidence_manifest")


# --- the evidence moved between display and freeze ---------------------------------


def test_a_source_edited_to_a_new_version_after_the_preview_is_not_verified(client):
    notebook = Notebook(client)
    first = notebook.add_source()
    pin = source_pin(first)
    preview = notebook.preview([pin]).json()

    # Another tab edits the source: the same key at a new version, a new id.
    second = notebook.add_source(text=SUPPLIER_TEXT + " Updated terms apply.")
    assert second["version"] == 2 and second["id"] != first["id"]

    frozen = notebook.freeze(preview, [pin], request_key="evidence-key-2")
    assert frozen.status_code == 409, frozen.text
    body = frozen.json()
    assert body["code"] == "evidence_stale"
    assert "version 1" in body["message"] and "version 2" in body["message"]
    assert second["id"] in body["message"] and "Recompute" in body["message"]
    assert body["details"]["changes"] == [
        {
            "kind": "source",
            "id": first["id"],
            "title": "Supplier note",
            "pinned_version": 1,
            "current_version": 2,
            "current_id": second["id"],
        }
    ]
    assert notebook.runs() == []

    # Recompute: pin the current version and the freeze is verified.
    fresh = notebook.preview([source_pin(second)]).json()
    assert fresh["input_fingerprint"] != preview["input_fingerprint"]
    ok = notebook.freeze(fresh, [source_pin(second)], request_key="evidence-key-3")
    assert ok.status_code == 201, ok.text
    assert ok.json()["verification_status"] == "verified"
    assert ok.json()["evidence_manifest"][0]["version"] == 2


def test_a_source_changed_while_the_runner_ran_is_caught_in_the_write_transaction(
    client, monkeypatch
):
    """The recheck at commit: nothing is stored under the old evidence."""
    notebook = Notebook(client)
    first = notebook.add_source()
    pin = source_pin(first)
    preview = notebook.preview([pin]).json()
    real_verify = replay.verify

    def verify_then_edit(**kwargs):
        result = real_verify(**kwargs)
        notebook.add_source(text="Edited while the runner ran.")
        return result

    monkeypatch.setattr(replay, "verify", verify_then_edit)
    frozen = notebook.freeze(preview, [pin])
    assert frozen.status_code == 409, frozen.text
    assert frozen.json()["code"] == "evidence_stale"
    assert notebook.runs() == []


def test_an_evidence_card_bound_to_a_superseded_source_cannot_be_verified(client):
    """The board's own card pins the source row; a newer version moves it."""
    notebook = Notebook(client)
    source = notebook.add_source()
    notebook.bind_card(source["id"])
    manifest = [{"kind": "evidence_card", "id": "ev-1"}]

    preview = notebook.preview(manifest).json()
    assert preview["evidence_manifest"] == [
        {
            "kind": "evidence_card",
            "id": "ev-1",
            "side": "candidate",
            "review": "supported",
            "claim_id": None,
            "source_id": source["id"],
            "source_version": 1,
            "source_sha256": sha(SUPPLIER_TEXT),
            "start": 4,
            "end": 12,
        }
    ]
    notebook.add_source(text="Superseding text.")
    frozen = notebook.freeze(preview, manifest)
    assert frozen.status_code == 409, frozen.text
    assert frozen.json()["code"] == "evidence_stale"
    assert source["id"] in frozen.json()["message"]
    assert notebook.runs() == []


def test_a_source_used_only_by_the_baseline_board_is_checked_too(client):
    """Freeze step 1 reads BOTH stored snapshots: the baseline's evidence counts."""
    notebook = Notebook(client)
    source = notebook.add_source()
    notebook.bind_card(source["id"], branch=notebook.baseline)
    manifest = [{"kind": "evidence_card", "id": "ev-1"}]

    preview = notebook.preview(manifest).json()
    [card] = preview["evidence_manifest"]
    assert (card["id"], card["side"], card["source_id"], card["source_version"]) == (
        "ev-1",
        "baseline",
        source["id"],
        1,
    )
    # Unedited, it freezes verified and the record keeps the side.
    ok = notebook.freeze(preview, manifest, request_key="baseline-evidence-1")
    assert ok.status_code == 201, ok.text
    assert ok.json()["verification_status"] == "verified"
    assert ok.json()["evidence_manifest"][0]["side"] == "baseline"

    # Edited between preview and freeze: nothing is recorded under the old version.
    second = notebook.add_source(text="The baseline's note, edited.")
    assert second["version"] == 2
    stale = notebook.freeze(preview, manifest, request_key="baseline-evidence-2")
    assert stale.status_code == 409, stale.text
    body = stale.json()
    assert body["code"] == "evidence_stale"
    assert source["id"] in body["message"] and second["id"] in body["message"]
    assert len(notebook.runs()) == 1


def test_a_baseline_source_edited_while_the_runner_ran_is_caught_at_commit(client, monkeypatch):
    notebook = Notebook(client)
    source = notebook.add_source()
    notebook.bind_card(source["id"], branch=notebook.baseline)
    preview = notebook.preview([]).json()
    real_verify = replay.verify

    def verify_then_edit(**kwargs):
        result = real_verify(**kwargs)
        notebook.add_source(text="Edited while the runner ran.")
        return result

    monkeypatch.setattr(replay, "verify", verify_then_edit)
    frozen = notebook.freeze(preview, [])
    assert frozen.status_code == 409, frozen.text
    assert frozen.json()["code"] == "evidence_stale"
    assert notebook.runs() == []


def test_a_board_pair_without_evidence_keeps_an_empty_manifest(client):
    notebook = Notebook(client)
    preview = notebook.preview([]).json()
    assert preview["evidence_manifest"] == []
    assert preview["evidence_check"]["evidence_cards"] == 0


def test_an_unknown_evidence_card_is_refused(client):
    notebook = Notebook(client)
    response = notebook.preview([{"kind": "evidence_card", "id": "ev-9"}])
    assert response.status_code == 404, response.text
    assert response.json()["details"] == {"kind": "evidence_card", "id": "ev-9"}


def test_the_boards_evidence_cards_enter_the_manifest_without_the_client_listing_them(client):
    """Missing facts are named: a card with no source is recorded as an assumption."""
    notebook = Notebook(client)
    notebook.bind_card(None)
    preview = notebook.preview([]).json()
    assert [item["id"] for item in preview["evidence_manifest"]] == ["ev-1"]
    assert preview["evidence_manifest"][0]["source_id"] is None
    assert preview["evidence_check"]["unsourced_cards"] == ["candidate:ev-1"]
    run = notebook.freeze(preview, []).json()
    assert run["verification_status"] == "verified"
    assert run["verification"]["evidence_manifest"]["unsourced_cards"] == ["candidate:ev-1"]


# --- field logs ---------------------------------------------------------------------


def add_log(client, notebook: Notebook, verdict: str = "supported") -> dict:
    rev = client.get(f"/api/branches/{notebook.child}").json()["rev"]
    response = client.post(
        f"/api/branches/{notebook.child}/logs",
        json={
            "base_rev": rev,
            "node_id": "step-1",
            "observed_at": "2026-12-01",
            "source_type": "operator_report",
            "sample_scope": "three receipts",
            "observation": "Matching took 8 minutes.",
            "verdict": verdict,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_a_field_log_is_resolved_and_a_changed_log_is_not_verified(client):
    notebook = Notebook(client)
    log = add_log(client, notebook)
    preview = notebook.preview([{"kind": "field_log", "id": log["id"]}]).json()
    [recorded] = preview["evidence_manifest"]
    assert (recorded["kind"], recorded["id"], recorded["verdict"]) == (
        "field_log",
        log["id"],
        "supported",
    )
    assert recorded["node_id"] == "step-1" and len(recorded["sha256"]) == 64
    pinned = [{"kind": "field_log", "id": log["id"], "sha256": recorded["sha256"]}]

    # Unchanged, the pin is accepted and the run is verified.
    ok = notebook.freeze(preview, pinned, request_key="log-key-1")
    assert ok.status_code == 201, ok.text
    assert ok.json()["verification_status"] == "verified"
    assert ok.json()["evidence_manifest"][0]["sha256"] == recorded["sha256"]

    # Another tab re-reads the log as contradicting: the pinned digest no longer holds.
    reread = client.patch(f"/api/logs/{log['id']}", json={"verdict": "contradicted"})
    assert reread.status_code == 200, reread.text
    stale = notebook.freeze(preview, pinned, request_key="log-key-2")
    assert stale.status_code == 409, stale.text
    body = stale.json()
    assert body["code"] == "evidence_stale"
    assert log["id"] in body["message"] and "contradicted" in body["message"]
    assert body["details"]["changes"][0]["pinned_sha256"] == recorded["sha256"]
    assert body["details"]["changes"][0]["current_sha256"] != recorded["sha256"]
    assert len(notebook.runs()) == 1


def test_a_field_log_of_another_notebook_is_refused(client):
    notebook = Notebook(client, "Mine")
    elsewhere = Notebook(client, "Theirs")
    foreign = add_log(client, elsewhere)
    response = notebook.preview([{"kind": "field_log", "id": foreign["id"]}])
    assert response.status_code == 404, response.text
    assert response.json()["details"] == {"kind": "field_log", "id": foreign["id"]}


# --- old clients ---------------------------------------------------------------------


def test_an_older_free_form_manifest_is_kept_but_never_verified(client):
    notebook = Notebook(client)
    legacy = [{"id": "ev-1", "review": "supported", "source_id": "src-1", "source_version": 1}]
    preview = notebook.preview(legacy).json()
    assert preview["evidence_manifest"] == legacy  # not resolved, not rewritten
    assert preview["evidence_check"]["status"] == "unverified_legacy"

    frozen = notebook.freeze(preview, legacy)
    assert frozen.status_code == 201, frozen.text
    run = frozen.json()
    assert run["verification_status"] == "historical_unverified"
    assert run["evidence_manifest"] == legacy
    assert run["verification"]["evidence_manifest"]["status"] == "unverified_legacy"
    # The arithmetic did agree with the runner; the label still is not "verified".
    assert run["verification"]["output_digest"] == run["verification"]["replay_digest"]

    # A recheck never promotes it.
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification_status"] == "historical_unverified"
    assert rechecked["verification"]["evidence_manifest"]["status"] == "unverified_legacy"


def test_a_freeze_without_a_manifest_says_so_and_is_never_verified(client):
    """B1: an old client that sends no manifest gets the same unverified label as a
    free-form one; the server does not vouch for evidence it was never asked to resolve."""
    notebook = Notebook(client)
    source = notebook.add_source()
    notebook.bind_card(source["id"])
    notebook.add_source(text="The supplier now confirms stock on order.")  # same key: v2
    # With a typed manifest the stale card is refused ...
    assert notebook.preview([]).status_code == 409
    # ... and leaving the field out must not slip past that check into "verified".
    preview = notebook.preview(None).json()
    assert preview["evidence_manifest"] is None
    run = notebook.freeze(preview, None).json()
    assert run["verification_status"] == "historical_unverified"
    assert run["verification"]["status"] == "unverified_manifest"
    assert run["verification"]["evidence_manifest"] == {"status": "not_supplied"}
    assert run["evidence_manifest"] is None
    # A recheck never promotes it.
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification_status"] == "historical_unverified"


def test_a_typed_empty_manifest_stays_verifiable(client):
    notebook = Notebook(client)
    preview = notebook.preview([]).json()
    run = notebook.freeze(preview, []).json()
    assert run["verification_status"] == "verified"


# --- retry ---------------------------------------------------------------------------


def test_a_retry_returns_the_recorded_run_even_after_the_source_moves_on(client):
    notebook = Notebook(client)
    source = notebook.add_source()
    pin = source_pin(source)
    preview = notebook.preview([pin]).json()
    first = notebook.freeze(preview, [pin], request_key="retry-evidence-1")
    assert first.status_code == 201, first.text
    notebook.add_source(text="A later edit.")
    again = notebook.freeze(preview, [pin], request_key="retry-evidence-1")
    assert again.status_code == 201, again.text
    assert again.json()["id"] == first.json()["id"]
    assert len(notebook.runs()) == 1

    # The same key with different evidence is a different body.
    other = notebook.add_source(text="Another source.", key="another-note")
    conflict = notebook.freeze(preview, [pin, source_pin(other)], request_key="retry-evidence-1")
    assert conflict.status_code == 409, conflict.text
    assert conflict.json()["code"] == "idempotency_conflict"
