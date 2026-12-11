"""F-06 / PROOF-2: the review drawer can record an independent review.

The drawer's accept-for-scope form used to send `reviewer_role: "operator"` for
every review, so no trial could reach `independently_reviewed` from the stated
entry point. It now offers operator or independent, sends an optional reference,
and relies on the server's same-person rule: the recorder is refused under any
spelling, and only another person's review makes the trial independent.
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app

GRAPH = {"schema_version": 1, "nodes": [], "edges": []}


def _world(tmp_path: Path):
    """A trial with one observed figure, recorded by Ana Ortiz."""
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Review roles", "mode": "business", "graph": GRAPH},
    )
    assert created.status_code == 201, created.text
    blueprint_id = created.json()["blueprint"]["id"]
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Release log", "text": "Twelve releases; mean handling 12.5 minutes."},
    )
    assert source.status_code == 201, source.text
    definition = client.post(
        f"/api/blueprints/{blueprint_id}/measurement-definitions",
        json={
            "definition_key": "handling",
            "kind": "handling_time",
            "unit": "minutes",
            "direction": "lower_is_better",
            "eligible_population": "Exceptions released in the week",
            "aggregation": "mean",
            "inclusion": "Released cases",
            "exclusion": "Escalated cases",
            "time_window": "Calendar week",
            "missing_data": "exclude_and_report",
            "created_by": "Ana Ortiz",
        },
    )
    assert definition.status_code == 201, definition.text
    trial = client.post(
        f"/api/blueprints/{blueprint_id}/trials",
        json={
            "basis": "synthetic_example",
            "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?",
            "excluded": "",
            "eligible": "Duplicate-flag exceptions",
            "sample_rule": "Next consecutive eligible cases",
            "prediction": "Clerk minutes fall.",
            "rival": "The supplier reply arrives after the cutoff.",
            "measures": ["handling"],
            "stop_if": "Any unapproved release",
        },
    )
    assert trial.status_code == 201, trial.text
    measured = client.post(
        f"/api/trials/{trial.json()['id']}/measurements",
        json={
            "definition_id": definition.json()["id"],
            "role": "baseline",
            "period_start": "2026-11-01",
            "period_end": "2026-11-28",
            "quantity": "12.5",
            "attribution_limits": "Single site; no comparator",
            "sources": [{"source_id": source.json()["id"], "row_locator": "line 1"}],
            "recorded_by": "Ana Ortiz",
            "recorded_by_ref": "ana-1",
        },
    )
    assert measured.status_code == 201, measured.text
    return client, blueprint_id, trial.json()["id"], measured.json()["id"]


def _review(client, blueprint_id: str, subject_id: str, **overrides):
    """The body the drawer sends: role, reference, reproduction and contrary evidence."""
    payload = {
        "subject_type": "trial_measurement",
        "subject_id": subject_id,
        "proposed_verdict": "12.5 minutes mean handling time",
        "reviewer_role": "independent",
        "reviewer": "Priya Nair",
        "reviewer_ref": "pn-2",
        "signed_off_scope": "Week of 2026-11-02, one site",
        "rationale": "Re-ran the export and reproduced the mean.",
        "decision": "accepted",
        "reproduced_quantity": "12.5",
        **overrides,
    }
    return client.post(f"/api/blueprints/{blueprint_id}/reviews", json=payload)


def test_the_recorder_is_refused_as_an_independent_reviewer(tmp_path: Path) -> None:
    client, blueprint_id, trial_id, measured_id = _world(tmp_path)
    same = _review(
        client, blueprint_id, measured_id, reviewer="Ana Ortiz", reviewer_ref="ana-1"
    )
    assert same.status_code == 422, same.text
    assert same.json()["code"] == "review_not_independent"
    # A different display name that carries the recorder's reference is one person.
    alias = _review(
        client, blueprint_id, measured_id, reviewer="A. Ortiz", reviewer_ref="ANA-1"
    )
    assert alias.status_code == 422 and alias.json()["code"] == "review_not_independent"
    events = client.get(
        f"/api/blueprints/{blueprint_id}/reviews", params={"subject_id": measured_id}
    ).json()
    assert events["items"] == []
    # Nothing was recorded, so the trial still stands observed.
    assert client.get(f"/api/trials/{trial_id}/measurements").json()["state"] == "observed"


def test_an_acceptance_without_a_reproduction_is_refused(tmp_path: Path) -> None:
    """F-01: the drawer sends no default, and the server refuses the acceptance."""
    client, blueprint_id, _trial, measured_id = _world(tmp_path)
    refused = _review(client, blueprint_id, measured_id, reproduced_quantity=None)
    assert refused.status_code == 422, refused.text
    assert refused.json()["code"] == "reproduction_required"
    assert "reproduced" in refused.json()["message"]
    # A review that is rejected may carry no comparison; an acceptance cannot.
    rejected = _review(
        client, blueprint_id, measured_id, decision="rejected", reproduced_quantity=None
    )
    assert rejected.status_code == 201, rejected.text
    assert rejected.json()["reproduced_value"] is None and rejected.json()["value_match"] is None


def test_only_an_independent_reviewer_reaches_independently_reviewed(tmp_path: Path) -> None:
    client, blueprint_id, trial_id, measured_id = _world(tmp_path)
    own = _review(
        client, blueprint_id, measured_id, reviewer_role="operator",
        reviewer="Ana Ortiz", reviewer_ref="ana-1",
    )
    assert own.status_code == 201, own.text
    assert own.json()["reviewer_role"] == "operator"
    assert own.json()["independent"] is False
    # An operator's acceptance is a review, but not an independent one.
    assert client.get(f"/api/trials/{trial_id}/measurements").json()["state"] == "observed"

    independent = _review(
        client,
        blueprint_id,
        measured_id,
        reviewer="Priya Nair",
        reviewer_ref="pn-2",
        contrary_evidence="Two shifts are missing from the export.",
    )
    assert independent.status_code == 201, independent.text
    review = independent.json()
    assert review["reviewer_role"] == "independent"
    assert review["reviewer"] == "Priya Nair"
    assert review["independent"] is True
    assert review["reproduced_value"] == "12.5" and review["value_match"] is True
    assert review["contrary_evidence"] == "Two shifts are missing from the export."
    # The state moves only through that path.
    assert client.get(f"/api/trials/{trial_id}/measurements").json()["state"] == (
        "independently_reviewed"
    )
