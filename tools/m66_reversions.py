"""Run M6.6's proof-by-reversion rows: mutate, run one test, record, restore.

Not part of the suite: this is the measurement the acceptance file's §Reversions
table records, executed rather than recalled. Each entry names the mechanism, the
test, and where in the source the mutation goes.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODULE = ROOT / "services" / "api" / "axiom" / "reasoning" / "decision_gate.py"
ORIGINAL = MODULE.read_text(encoding="utf-8")

REVERSIONS = [
    (
        "digest() is a constant",
        "test_the_baseline_digest_changes_when_a_figure_moves_so_the_comparison_bites",
        "    return json.dumps(graph.as_json(), sort_keys=True, separators=(\",\", \":\"))",
        "    return \"constant\"",
    ),
    (
        "the baseline digest is taken from the OBSERVED graph",
        "test_a_dated_observation_doubles_exception_time_and_reopens_the_decision",
        "    before = graph.figures\n    digest_before = digest(graph)",
        "    before = graph.figures\n    digest_before = digest(D.build(graph.scenario_id, graph_nodes(),\n"
        "        {**graph.values, observation.input_id: observation.typed()}))",
    ),
    (
        "Observation drops the date requirement",
        "test_an_undated_observation_cannot_be_constructed",
        "        _require(isinstance(self.observed_on, date),",
        "        _require(True or isinstance(self.observed_on, date),",
    ),
    (
        "recommend() falls back to the top-ranked alternative",
        "test_infeasible_capacity_yields_zero_launch_recommendations",
        "    winner = passing[0] if passing else None",
        "    winner = (passing[0] if passing\n              else (design.ranked()[0] if design.ranked() else None))",
    ),
    (
        "FieldBenefit carries a reading while unverified",
        "test_an_unverified_field_benefit_cannot_carry_a_reading",
        "            _require(self.observed is None,\n"
        "                     \"an unverified field benefit carries an observation; \"",
        "            _require(True,\n"
        "                     \"an unverified field benefit carries an observation; \"",
    ),
    (
        "reject() returns the proposal as the head",
        "test_accepting_moves_the_conclusion_and_declining_does_not",
        "            decision_id=self.decision_id, statement=self.statement,\n"
        "            state=\"rejected\", head_revision=self.head_revision,",
        "            decision_id=self.decision_id, statement=self.proposed_statement or self.statement,\n"
        "            state=\"rejected\", head_revision=self.head_revision,",
    ),
    (
        "an accepted decision needs no named acceptor",
        "test_an_accepted_decision_cannot_be_constructed_without_an_acceptor",
        "            _require(bool(self.accepted_by.strip()),\n"
        "                     f\"{self.decision_id}: an accepted conclusion names who \"",
        "            _require(True,\n"
        "                     f\"{self.decision_id}: an accepted conclusion names who \"",
    ),
    (
        "every computation is reported as having moved",
        "test_the_unchanged_control_branch_recomputes_nothing_and_reports_nothing_moved",
        "    moved = tuple(\n"
        "        figure.node_id for figure in recalc.figures\n"
        "        if not graph.figure(figure.node_id).same_as(figure))",
        "    moved = tuple(figure.node_id for figure in recalc.figures)",
    ),
]


def run(test: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "pytest",
         f"services/api/tests/acceptance/test_m6_6.py::{test}",
         "-q", "--no-header", "-x", "--tb=long"],
        cwd=ROOT, capture_output=True, text=True)


def summarise(output: str) -> str:
    """The assertion line the failure printed, and the E line under it."""
    lines = [line.rstrip() for line in output.splitlines()]
    picked = [line for line in lines if line.startswith("E   ")]
    if picked:
        return " | ".join(dict.fromkeys(picked))[:400]
    if "DID NOT RAISE" in output:
        return "DID NOT RAISE"
    tail = [line for line in lines if line.strip()][-3:]
    return " / ".join(tail)[:400]


def main() -> int:
    results = []
    try:
        for label, test, old, new in REVERSIONS:
            if old not in ORIGINAL:
                results.append((label, test, "PATTERN NOT FOUND", ""))
                continue
            MODULE.write_text(ORIGINAL.replace(old, new, 1), encoding="utf-8")
            finished = run(test)
            MODULE.write_text(ORIGINAL, encoding="utf-8")
            passed = finished.returncode == 0
            results.append((label, test, "PASSED (bad)" if passed else "failed",
                            summarise(finished.stdout + finished.stderr)))
    finally:
        MODULE.write_text(ORIGINAL, encoding="utf-8")
    for label, test, state, message in results:
        print(f"\n### {label}")
        print(f"  test:   {test}")
        print(f"  state:  {state}")
        print(f"  message: {message}")
    return 0 if all(state == "failed" for _, _, state, _ in results) else 1


if __name__ == "__main__":
    sys.exit(main())
