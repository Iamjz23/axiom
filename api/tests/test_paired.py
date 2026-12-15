"""M5.3: a paired evaluation table over the five actions, before a provider change.

The fixture adapter and an offline (raising) provider run the same five actions;
the table keeps attempted, validated, fallback, abstention, supported and useful
results apart, reports cost and duration including failures, and refuses a
change unless both sides cover all five.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app
from axiom.paired import ACTIONS, compare, require_complete, summarise

GRAPH = {
    "schema_version": 1,
    "nodes": [
        {
            "id": "demand",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "demand",
                "title": "Bookkeeping packets",
                "requestedUnits": 4,
                "unitPriceCents": None,
                "actor": "Client",
            },
        },
        {
            "id": "review",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "process",
                "title": "Reviewer sign-off",
                "resourceId": "reviewer",
                "batchSize": 1,
                "activeSeconds": 1080,
                "setupSeconds": 0,
                "rateCentsPerHour": 4500,
                "unitCents": 0,
                "gates": [{"id": "authorized_reviewer", "state": "pass"}],
            },
        },
        {
            "id": "pool",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "constraint",
                "title": "Reviewer minutes",
                "resourceId": "reviewer",
                "availableSeconds": 7200,
            },
        },
        {
            "id": "score",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {"family": "economics", "title": "Cases released", "currency": "CAD"},
        },
        {
            "id": "evidence",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "evidence",
                "title": "First-pass completeness",
                "quote": "Two of four packets were complete.",
                "sourceTitle": "Synthetic review",
                "review": "assumed",
            },
        },
        {
            "id": "challenge",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {"family": "action", "title": "Challenge", "detail": "Which step blocks?"},
        },
    ],
    "edges": [
        {"id": "f1", "source": "demand", "target": "review", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
        {"id": "f2", "source": "review", "target": "score", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
        {"id": "p1", "source": "pool", "target": "review", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
        {"id": "e1", "source": "evidence", "target": "review", "sourceHandle": "evidence_out", "targetHandle": "evidence_in", "relation": "attaches_evidence"},
        {"id": "a1", "source": "challenge", "target": "review", "sourceHandle": "action_out", "targetHandle": "action_in", "relation": "targets"},
    ],
}


class OfflineProvider:
    """The hosted provider is down; the manual/template path must still answer."""

    name = "offline"

    def generate(self, action, packet, response_schema=None, settings=None):
        raise TimeoutError("provider deadline exceeded")


def make_client(tmp_path: Path, provider=None):
    # The offline provider is not the fixture adapter, so the gateway reserves the
    # request budget before failing. Keep that reservation small for the pair.
    settings = replace(
        Settings.for_test(tmp_path),
        request_budget_microusd=1_000,
        daily_budget_microusd=10_000_000,
    )
    client = TestClient(create_app(settings, provider=provider))
    created = client.post(
        "/api/blueprints",
        json={"title": "Paired", "mode": "business", "graph": GRAPH},
    ).json()
    return client, created


def run_actions(client, created, run: str) -> list[dict]:
    rows = []
    for action in ACTIONS:
        args = {"topic": "bookkeeping packets", "mode": "business"} if action == "deconstruct" else {}
        body = {
            "request_id": f"paired-{run}-{action}",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "target_id": "review" if action == "challenge" else None,
            "source_spans": [],
            "args": args,
        }
        response = client.post(f"/api/{action}", json=body)
        assert response.status_code == 200, (action, response.text)
        # Stable fixture identity, never the run-specific request ID.
        rows.append({**response.json()["measures"], "case_id": f"bookkeeping-{action}"})
    return rows


def test_the_fixture_and_offline_paths_produce_a_paired_table(tmp_path: Path) -> None:
    fixture_client, created = make_client(tmp_path / "fixture")
    fixture_rows = run_actions(fixture_client, created, "fixture")

    offline_client, offline_created = make_client(tmp_path / "offline", provider=OfflineProvider())
    offline_rows = run_actions(offline_client, offline_created, "offline")

    table = compare(
        fixture_rows,
        offline_rows,
        primary_name="fixture",
        secondary_name="offline",
        primary_config={"provider": "fixture", "prompts_sha256": "a" * 64},
        secondary_config={"provider": "offline", "prompts_sha256": "a" * 64},
        actions=ACTIONS,  # these helpers run the five original actions only
    )
    require_complete(table)
    assert table["config"]["primary"]["provider"] == "fixture"
    assert table["config"]["secondary"]["provider"] == "offline"
    assert table["guard"]["complete"] is True
    assert [row["action"] for row in table["rows"]] == list(ACTIONS)
    for row in table["rows"]:
        for key in (
            "attempted_citations",
            "validated_citations",
            "fallbacks",
            "abstentions",
            "supported_outputs",
            "useful",
            "latency_ms_total",
            "charge_microusd",
        ):
            assert key in row["primary"], key
        assert row["primary"]["calls"] == 1
        assert row["secondary"]["calls"] == 1
    # The offline run answered from the local template on every action.
    assert sum(row["secondary"]["fallbacks"] for row in table["rows"]) >= 1
    assert sum(row["primary"]["fallbacks"] for row in table["rows"]) == 0
    # The failed provider attempt is a reservation, not a settled cost: the pair
    # records it as unknown and the delta cannot pretend both sides agree.
    for row in table["rows"]:
        assert row["secondary"]["charge_known"] is False
        assert row["secondary"]["charge_states"].get("uncertain", 0) == 1
        assert row["delta"]["charge_microusd"] is None
        # A real duration invariant, not a tautology.
        assert row["secondary"]["latency_ms_total"] >= row["secondary"]["latency_ms_max"]


@pytest.mark.parametrize("fault", ["disjoint", "duplicate", "different_count", "missing_id", "swapped"])
def test_action_coverage_cannot_replace_case_pairing(fault):
    rows = [{"action": action, "case_id": f"case-{i}"} for i, action in enumerate(ACTIONS)]
    candidate = [dict(row) for row in rows]
    if fault == "disjoint":
        candidate[0]["case_id"] = "unrelated"
    elif fault == "duplicate":
        rows.append(dict(rows[0]))
        candidate.append(dict(candidate[0]))
    elif fault == "different_count":
        candidate.append({**rows[0], "case_id": "another"})
    elif fault == "missing_id":
        del candidate[0]["case_id"]
    else:
        candidate[0]["case_id"], candidate[1]["case_id"] = candidate[1]["case_id"], candidate[0]["case_id"]
    table = compare(rows, candidate, primary_name="a", secondary_name="b", actions=ACTIONS)
    assert table["guard"]["complete"] is False
    with pytest.raises(ValueError, match="case"):
        require_complete(table)


def test_pairing_is_order_independent_and_checks_the_frozen_denominator():
    rows = [{"action": action, "case_key": f"case-{i}"} for i, action in enumerate(ACTIONS)]
    expected = [(row["action"], row["case_key"]) for row in rows]
    inputs = dict(primary_name="a", secondary_name="b", actions=ACTIONS)
    good = compare(rows, rows[::-1], expected_cases=expected, **inputs)
    require_complete(good)
    assert good["guard"]["paired_cases"] == len(rows)
    incomplete = compare(rows, rows, expected_cases=[*expected, (ACTIONS[0], "omitted")], **inputs)
    with pytest.raises(ValueError, match="case"):
        require_complete(incomplete)
    with pytest.raises(ValueError, match="case"):
        require_complete({"guard": {"complete": True}})  # unaudited legacy table


def test_a_table_missing_an_action_cannot_authorize_a_change(tmp_path: Path) -> None:
    client, created = make_client(tmp_path)
    rows = run_actions(client, created, "partial")
    table = compare(rows[:-1], rows, primary_name="a", secondary_name="b", actions=ACTIONS)
    assert table["guard"]["complete"] is False
    assert table["guard"]["missing_actions"] == [ACTIONS[-1]]
    with pytest.raises(ValueError):
        require_complete(table)


def test_the_default_table_covers_every_served_skill(tmp_path: Path) -> None:
    """B5: five actions' rows are not a complete table for a server that serves eight skills."""
    from axiom.paired import SERVED_SKILLS

    client, created = make_client(tmp_path)
    rows = run_actions(client, created, "default")
    table = compare(rows, rows, primary_name="a", secondary_name="b")
    assert table["actions"] == list(SERVED_SKILLS)
    assert table["guard"]["complete"] is False
    assert table["guard"]["missing_actions"] == ["audit", "stress", "teach-defend"]


def test_a_measure_for_an_unlisted_action_is_flagged_not_dropped(tmp_path: Path) -> None:
    client, created = make_client(tmp_path)
    rows = run_actions(client, created, "unlisted")
    extra = [*rows, {"action": "audit", "calls": 1, "attempted": True, "validated": True}]
    table = compare(extra, extra, primary_name="a", secondary_name="b", actions=ACTIONS)
    assert table["guard"]["unlisted_actions"] == ["audit"]
    assert table["guard"]["complete"] is False
    with pytest.raises(ValueError, match="audit"):
        require_complete(table)


def test_the_summary_keeps_attempt_validation_fallback_and_abstention_apart() -> None:
    rows = [
        {
            "action": "deconstruct",
            "valid_draft": True,
            "usable": True,
            "surviving_claims": 1,
            "attempted_citations": 2,
            "delivered_citations": 1,
            "rejected_citations": 1,
            "fallback": False,
            "latency_ms": 40,
            "charge_microusd": 10,
            "charge_state": "settled",
            "origin": "fixture",
        },
        {
            "action": "deconstruct",
            "valid_draft": False,
            "usable": False,
            "surviving_claims": 0,
            "attempted_citations": 1,
            "delivered_citations": 0,
            "rejected_citations": 0,
            "fallback": True,
            "latency_ms": 120,
            "charge_microusd": None,
            "charge_state": "zero",
            "origin": "template",
        },
    ]
    table = summarise(rows)
    row = table["deconstruct"]
    assert row["attempted_citations"] == 3
    assert row["validated_citations"] == 1
    assert row["fallbacks"] == 1
    assert row["abstentions"] == 1
    assert row["supported_outputs"] == 1
    assert row["useful"] == 1
    assert row["latency_ms_total"] == 160
    assert row["latency_ms_max"] == 120
    assert row["charge_known"] is False

def test_a_measure_object_counts_its_useful_property():
    """A dataclass property is not in __dict__; reading it there made every
    paired row report useful 0 even when the case was useful."""
    from axiom.evaluation import EvaluationMeasures

    measure = EvaluationMeasures(
        action="deconstruct",
        case_key="paired-object",
        valid_draft=True,
        validated=True,
        surviving_claims=1,
        attempted_citations=1,
        delivered_citations=1,
        criteria_met=["usable process"],
    )
    row = summarise([measure])["deconstruct"]
    assert row["calls"] == 1
    assert row["valid_drafts"] == 1
    assert row["useful"] == 1
    assert row["supported_outputs"] == 1


def test_the_paired_table_keeps_the_failure_stages():
    from axiom.paired import compare

    rows = [
        {
            "action": "deconstruct",
            "valid_draft": False,
            "usable": False,
            "surviving_claims": 0,
            "attempted_citations": 2,
            "delivered_citations": 0,
            "rejected_citations": 2,
            "fallback": True,
            "latency_ms": 10,
            "charge_microusd": None,
            "charge_state": "zero",
            "origin": "template",
            "parse_failures": 0,
            "schema_failures": 1,
            "reference_failures": 0,
        }
    ]
    table = compare(rows, rows, primary_name="a", secondary_name="b")
    assert table["rows"][0]["primary"]["parse_failures"] == 0
    assert table["rows"][0]["primary"]["schema_failures"] == 1
    assert table["rows"][0]["primary"]["reference_failures"] == 0

def test_paired_review_scope_rejects_a_different_arm_or_case_even_if_count_matches():
    from axiom.evaluation import CorpusError, paired_review_receipt, paired_review_sheet

    corpus = {"dataset": "demo", "version": 1, "cases": [
        {"id": "C1", "action": "rewire"}, {"id": "C2", "action": "rewire"},
    ]}
    config = {"primary": {"provider": "template"}, "secondary": {"provider": "fixture"}}
    sheet = paired_review_sheet(corpus, corpus["cases"], config)
    sheet["cases"][0]["reviewer_a"]["useful"] = "cannot_tell"
    for row in sheet["cases"]:
        row["reviewer_b"]["useful"] = True
    report = paired_review_receipt(corpus, corpus["cases"], config, sheet)
    assert report["status"] == "not_run"
    assert report["coverage"]["missing_slots"] == 1
    assert report["coverage"]["reviewers"]["reviewer_a"]["cannot_tell"] == 1
    sheet["cases"][1]["reviewer_a"]["useful"] = False
    report = paired_review_receipt(corpus, corpus["cases"], config, sheet)
    assert report["status"] == "descriptive_only"
    assert report["agreement"]["observed_agreement"] == 0
    with pytest.raises(CorpusError):
        paired_review_receipt(corpus, corpus["cases"], {**config, "secondary": {"provider": "another"}}, sheet)
    with pytest.raises(CorpusError):
        paired_review_receipt(corpus, list(reversed(corpus["cases"])), config, sheet)
    with pytest.raises(CorpusError):
        paired_review_receipt({**corpus, "version": 2}, corpus["cases"], config, sheet)


def test_the_paired_script_records_the_packet_allowlist(tmp_path):
    """A silent empty allowlist was the round-1 bug; the script now refuses it."""
    import json
    import subprocess
    import sys
    from pathlib import Path

    root = Path(__file__).resolve().parents[2]
    out = tmp_path / "paired.json"
    sheet = tmp_path / "blind.json"
    completed = subprocess.run(
        [sys.executable, str(root / "scripts" / "paired_eval.py"), "--out", str(out),
         "--write-review-sheet", str(sheet)],
        cwd=root,
        text=True,
        capture_output=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    table = json.loads(out.read_text(encoding="utf-8"))
    assert table["guard"]["complete"] is True
    labels = json.loads(sheet.read_text(encoding="utf-8"))
    assert labels["instrument"] == "axiom-usefulness/2"
    assert labels["paired_scope_sha256"] == table["human_review"]["paired_scope_sha256"]
    assert table["human_review"]["status"] == "not_run"
    assert table["human_review"]["coverage"]["missing_slots"] == 2 * table["corpus"]["cases"]
    assert "guard" not in labels and "config" not in labels and "rows" not in labels
    assert table["config"]["secondary"]["packet_fields"]
    assert table["config"]["secondary"]["max_output_tokens"] > 0
    # Every served skill (the five M5.3 actions plus audit, stress and
    # teach-defend) is paired, with at least two cases each and the condition
    # and citation denominators carried on the row.
    from axiom.paired import SERVED_SKILLS

    assert [row["action"] for row in table["rows"]] == list(SERVED_SKILLS)
    assert table["corpus"]["cases_by_action"].keys() == set(SERVED_SKILLS)
    for row in table["rows"]:
        assert row["primary"]["calls"] >= 2, row["action"]
        assert row["secondary"]["calls"] == row["primary"]["calls"]
        for key in (
            "attempted",
            "validated",
            "abstained",
            "claims_attempted",
            "conditions_offered",
            "conditions_preserved",
            "conditions_contradicted",
            "conditions_omitted",
        ):
            assert key in row["secondary"], key
    deconstruct = next(row for row in table["rows"] if row["action"] == "deconstruct")
    assert deconstruct["secondary"]["conditions_offered"] > 0
    assert deconstruct["secondary"]["conditions_preserved"] > 0
    assert deconstruct["secondary"]["attempted_citations"] > 0
    # The template baseline answered every case: the table keeps that apart.
    assert all(row["primary"]["fallbacks"] == row["primary"]["calls"] for row in table["rows"])
    assert all(row["secondary"]["fallbacks"] == 0 for row in table["rows"])


def test_abstained_with_valid_draft_counts_as_abstention():
    row = {
        "action": "audit",
        "valid_draft": True,
        "abstained": True,
        "fallback": False,
        "latency_ms": 12,
        "charge_microusd": None,
        "charge_state": "zero",
        "usable": True,
        "attempted_citations": 0,
        "delivered_citations": 0,
        "rejected_citations": 0,
        "surviving_claims": 1,
        "parse_failures": 0,
        "schema_failures": 0,
        "reference_failures": 0,
    }
    summary = summarise([row])["audit"]
    assert summary["valid_drafts"] == 1
    assert summary["abstentions"] == 1
