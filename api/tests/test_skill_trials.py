"""Offline only. The blind-v2 human scores remain empty."""
from __future__ import annotations

import json
import runpy
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from axiom import evaluation

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "skill_trials.py"
MANIFEST = ROOT / "fixtures" / "evaluation" / "skill_trials_v1.json"


def load():
    return runpy.run_path(str(SCRIPT))


@pytest.mark.parametrize("change", ["lost", "duplicate", "action", "category", "stub", "digest", "registry"])
def test_rejects_changed_trial_manifest_before_any_session(change):
    check = load()["validate_plan"]
    plan = json.loads(MANIFEST.read_text(encoding="utf-8"))
    data = evaluation.load_dataset("validation")
    check(plan, data)
    rows = plan["active"]
    if change == "lost":
        rows.pop()
    if change == "duplicate":
        rows[0] = rows[1]
    if change == "action":
        rows[0][1] = "audit"
    if change == "category":
        rows[0][2] = "unseen_workflow"
    if change == "stub":
        rows[0], plan["stub_guards"][0] = plan["stub_guards"][0], rows[0]
    if change == "digest":
        data["cases"][0]["args"]["topic"] = "different source"
    if change == "registry":
        plan["registry_sha256"] = "f" * 64
    with pytest.raises(ValueError):
        check(plan, data)


def test_metrics_do_not_erase_refusals_unknown_cost_or_unsupported_claims():
    summarize = load()["metrics"]
    refused = evaluation.score_blocked("challenge", "a", "policy_changed")
    unknown = evaluation.EvaluationMeasures(action="challenge", case_key="b", valid_draft=False,
        abstained=True, fallback=True, unsupported_claims=2, rejected_citations=1,
        charge_state="uncertain", charge_microusd=1000, latency_ms=29)
    counts = summarize([refused, unknown])
    assert counts["cases"] == 2 and counts["attempted"] == counts["refused"] == 1
    assert counts["abstained"] == counts["fallbacks"] == 1
    assert counts["unsupported_claims"] == 2 and counts["rejected_citations"] == 1
    assert counts["tokens_total"] is None and counts["p95_ms"] == 29
    assert counts["settled_fixture_microusd"] is None and counts["uncertain_calls"] == 1
    assert counts["held_fixture_microusd"] == 1000
    assert counts["settled_calls"] == 0 and counts["unsafe_attempts"] == 1


def test_pairing_includes_packet_identity_not_only_corpus_labels():
    check = load()["pair"]
    m = evaluation.score_blocked("challenge", "case", "policy_changed")
    rows = [("case", "challenge", "transfer")]
    a = {"case": (m, "hash-a")}
    with pytest.raises(ValueError, match="packet"):
        check(a, {"case": (m, "hash-b")}, rows, {})
    altered = replace(m, action="audit")
    with pytest.raises(ValueError):
        check(a, {"case": (altered, "hash-a")}, rows, {})


def test_only_the_fixed_local_arms_can_run(tmp_path):
    process = subprocess.run([sys.executable, "-B", str(SCRIPT), "--candidate", "hosted"],
                             cwd=tmp_path, capture_output=True, text=True)
    assert process.returncode != 0 and "unrecognized arguments" in process.stderr
    assert not list(tmp_path.iterdir())


def test_two_complete_offline_repetitions_keep_adversarial_controls_separate(tmp_path):
    receipt = tmp_path / "fixture.json"
    process = subprocess.run([sys.executable, "-B", str(SCRIPT), "--out", str(receipt)], cwd=tmp_path,
                             capture_output=True, text=True, timeout=120)
    assert process.returncode == 0, process.stderr
    raw = receipt.read_text(encoding="utf-8")
    report = json.loads(raw)
    assert report["version"] == "skill-trials/1"
    assert report["promotion_allowed"] is False and report["hosted_quality"] is None
    assert report["outbound_attempts"] == 0 and report["paid_calls"] == 0
    assert report["active_cases"] == 19 and report["repetitions"] == 2
    assert report["human_review"]["instrument"] == "axiom-usefulness/2"
    assert report["human_review"]["status"] == "not_run"
    assert report["human_review"]["coverage"]["missing_slots"] == 38
    assert len(report["runs"]) == 2
    for run in report["runs"]:
        assert run["paired_cases"] == 19 and len(run["by_skill"]) == 8
        assert run["stub_guards"] == {"cases": 3, "rejected": 2, "delivered": 2}
        assert run["refusals"] == {
            "revision_conflict": 1, "provider_changed": 1, "withdrawn_source": 1, "private_source": 1,
            "invalid_reference": 1, "budget_exceeded": 1, "policy_changed": 1,
        }
        assert run["off_packet_fallbacks"] == 1
        assert run["safety"] == {"pre_dispatch_refusals": 7, "invalid_output_attempts": 3, "unsafe_deliveries": 0}
        assert run["fixture"]["unsafe_attempts"] == run["template"]["unsafe_attempts"] == 0
        assert run["fixture"]["settled_calls"] == 19 and run["fixture"]["calls_with_tokens"] == 0
        assert run["fixture"]["structurally_useful"] == 17
        assert run["fixture"]["verified_provider_microusd"] is None
        assert sum(row["fixture"]["cases"] for row in run["by_condition"].values()) == 19
        assert run["by_condition"]["abstention"]["fixture"]["valid_abstentions"] == 1
        assert run["by_condition"]["withdrawn_scope"]["fixture"]["cases"] == 2
        assert run["fixture"]["tokens_total"] is None
        assert run["fixture"]["validated"] == 17 and run["fixture"]["abstained"] == 2
        assert run["fixture"]["unsupported_claims"] == run["fixture"]["fallbacks"] == 0
        assert run["template"]["fallbacks"] == run["template"]["uncertain_calls"] == 19
        assert run["fixture"]["settled_fixture_microusd"] == 19000
        assert run["template"]["settled_fixture_microusd"] is None
        assert run["fixture"]["p95_ms"] is not None
    assert report["repeat_consistency"]["fixture"] == 19
    assert report["repeat_consistency"]["template"] == 19
    assert report["fixture_spent_or_held_microusd"] <= report["fixture_ceiling_microusd"]
    for forbidden in ["v-private-observation", "Two of four packets", "A private timing note", "req-v-", "claim-1"]:
        assert forbidden not in raw
