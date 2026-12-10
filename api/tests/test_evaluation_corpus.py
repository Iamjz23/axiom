"""EVAL-1/EVAL-2 corpus: the frozen validation set and its sealed sibling.

`docs/v4/EVALUATION-MEASURES.md` reports the summary row a provider must beat;
this module holds the corpus that produces it to the contract the instrument
claims. The two datasets are data (fixtures/evaluation/*.json), so the checks
here are about the corpus, not about a prompt:

* both datasets satisfy the dataset shape, and the exclusion policy is a datum
  (a sealed industry or period never appears on the development side);
* every condition the queue names is present in the validation corpus, runs
  through the real routes, and earns the outcome the case declares;
* a source's unit of work survives the route rather than being reported as a
  number the template echoed.

The sealed corpus is validated structurally and never executed here: the human
gate in `evaluation.HUMAN_GATE_STEPS` says it is re-run only after the blind
labels are frozen, and a test run is not that event.
"""

from __future__ import annotations

import json
from pathlib import Path

from axiom import evaluation
from tests.corpus_harness import CaseRun, run_case

ROOT = Path(__file__).resolve().parents[2]
CORPUS = ROOT / "fixtures" / "evaluation"

VALIDATION = json.loads((CORPUS / "validation.json").read_text(encoding="utf-8"))
SEALED = json.loads((CORPUS / "sealed_test.json").read_text(encoding="utf-8"))
HELD_OUT = json.loads((CORPUS / "held_out.json").read_text(encoding="utf-8"))
CASES = VALIDATION["cases"]

#: Every expectation key a case may declare. An unknown key is a corpus typo,
#: not a silently ignored assertion.
EXPECTATIONS = frozenset(
    {
        "outcome",
        "useful",
        "valid_draft",
        "validated",
        "valid_abstention",
        "delivered_citations",
        "rejected_citations",
        "claims_supported_min",
        "citations_excerpt_ids",
        "citation_rejection_reasons",
        "warnings_contain",
        "warnings_exclude",
        "withheld_field",
        "packet_forbids",
        "evidence_state",
        "abstention_reason_min_words",
        "steps_at_least",
        "conditions_offered",
        "hold_count",
        "release_count_min",
        "findings_min",
        "family",
        "phase",
        "criteria_contain",
        "criteria_missing_max",
    }
)


def _measure(run: CaseRun) -> evaluation.EvaluationMeasures:
    assert run.status == 200, (run.case["id"], run.body)
    assert run.measures is not None
    return run.measures


def _assert_case(run: CaseRun) -> None:
    """One corpus case, checked against the outcome it declares."""
    where = run.case["id"]
    expect = run.case["expect"]
    assert not set(expect) - EXPECTATIONS, f"{where}: unknown expectation key(s)"
    body = run.body
    payload = body["payload"]
    measures = _measure(run)

    if "outcome" in expect:
        assert body["outcome"] == expect["outcome"], where
    for key in ("useful", "valid_draft", "validated", "valid_abstention"):
        if key in expect:
            got = getattr(measures, key)
            assert got is expect[key], (where, key, got)
    if "delivered_citations" in expect:
        assert measures.delivered_citations == expect["delivered_citations"], where
    if "rejected_citations" in expect:
        assert measures.rejected_citations == expect["rejected_citations"], where
    if "claims_supported_min" in expect:
        assert measures.claims_supported >= expect["claims_supported_min"], where
    if "citations_excerpt_ids" in expect:
        assert [citation["excerpt_id"] for citation in payload.get("citations", [])] == (
            expect["citations_excerpt_ids"]
        ), where
    if "citation_rejection_reasons" in expect:
        assert sorted(
            {item["reason"] for item in measures.citation_rejections}
        ) == expect["citation_rejection_reasons"], where
    if "warnings_contain" in expect:
        for fragment in expect["warnings_contain"]:
            assert any(fragment in warning for warning in body["warnings"]), (where, fragment)
    if "warnings_exclude" in expect:
        rendered = json.dumps(body["warnings"])
        for fragment in expect["warnings_exclude"]:
            assert fragment not in rendered, (where, fragment)
    if "withheld_field" in expect:
        node_id, _, field = expect["withheld_field"].partition(".")
        assert node_id and field
        assert run.provider_packets, f"{where}: the fixture packet was not captured"
        for packet in run.provider_packets:
            node = next(node for node in packet["nodes"] if node["id"] == node_id)
            for forbidden in expect.get("packet_forbids", []):
                assert forbidden not in node["data"], (where, forbidden)
    if "evidence_state" in expect:
        assert body["reason"]["evidence_state"] == expect["evidence_state"], where
    if "abstention_reason_min_words" in expect:
        assert (
            len(measures.abstention_reason.split())
            >= expect["abstention_reason_min_words"]
        ), where
    if "steps_at_least" in expect:
        assert len(payload["steps"]) >= expect["steps_at_least"], where
    if "conditions_offered" in expect:
        assert measures.conditions_offered == expect["conditions_offered"], where
    if "hold_count" in expect:
        assert payload["hold_count"] == expect["hold_count"], where
    if "release_count_min" in expect:
        assert payload["release_count"] >= expect["release_count_min"], where
    if "findings_min" in expect:
        assert len(payload["findings"]) >= expect["findings_min"], where
    if "family" in expect:
        assert payload["family"] == expect["family"], where
    if "phase" in expect:
        assert payload["phase"] == expect["phase"], where
    if "criteria_contain" in expect:
        for criterion in expect["criteria_contain"]:
            assert criterion in measures.criteria_met, (where, criterion)
    if "criteria_missing_max" in expect:
        assert len(measures.criteria_missing) <= expect["criteria_missing_max"], where


def test_the_frozen_corpora_keep_their_declared_contract() -> None:
    # validate_dataset raises CorpusError with every problem it finds.
    assert evaluation.validate_dataset(VALIDATION, expected_kind="validation") == []
    assert evaluation.validate_dataset(SEALED, expected_kind="sealed_test") == []
    # No original case may appear on both sides, and a variant stays with its
    # original, so the sealed number is not a rehearsal of the development one.
    assert evaluation.validate_split(VALIDATION, SEALED) == []

    policy = VALIDATION["exclusion_policy"]
    sealed_industries = {name.lower() for name in policy["sealed_industries"]}
    sealed_periods = set(policy["sealed_periods"])
    # The exclusion covers every development-side corpus, not only validation.
    for case in [*VALIDATION["cases"], *HELD_OUT["cases"], *HELD_OUT["measured_cases"]]:
        surface = " ".join(
            str(case.get(key) or "") for key in ("industry", "topic", "title")
        ).lower()
        for sealed in sealed_industries:
            assert sealed not in surface, (case["id"], sealed, surface)
        if "period" in case:
            assert case["period"] not in sealed_periods, case["id"]
    assert any(
        case["industry"].lower() in sealed_industries for case in SEALED["cases"]
    )
    assert evaluation.dataset_digest(VALIDATION) != evaluation.dataset_digest(SEALED)
    counts = evaluation.condition_counts(VALIDATION["cases"])
    assert set(counts) == set(evaluation.CONDITIONS)
    assert sum(counts.values()) == len(VALIDATION["cases"])


def test_each_held_out_condition_is_present_and_scored(tmp_path: Path) -> None:
    conditions = {case["condition"] for case in CASES}
    assert conditions == set(evaluation.CONDITIONS)

    scored: list[evaluation.EvaluationMeasures] = []
    for case in CASES:
        run = run_case(case, tmp_path / case["id"])
        _assert_case(run)
        scored.append(_measure(run))

    row = evaluation.summarise(scored)
    assert row["cases"] == len(CASES)
    assert row["attempted"] == len(CASES)
    # Two cases deliberately cite an excerpt they were not issued (one names the
    # wrong excerpt, one names none when two would match): each is one rejected
    # claim and one reference-stage failure, never a schema or parse failure.
    assert row["rejected_citations"] == 2
    assert row["unsupported_claims"] == 2
    assert row["reference_failures"] == 2
    assert row["parse_failures"] == 0
    assert row["schema_failures"] == 0
    assert row["attempted_citations"] >= row["delivered_citations"]
    # The two abstentions are counted apart from the fallbacks and the drafts.
    assert row["abstained"] == 2
    assert row["valid_abstentions"] == 2
    assert row["fallbacks"] == 0
    assert set(row["by_action"]).issuperset({case["action"] for case in CASES})


def test_unit_of_work_is_preserved_through_the_route(tmp_path: Path) -> None:
    """D-58: the fixture never echoed unitOfWork, so preservation was unmeasured.

    A source reports the branch's own unit; the deconstruct route must carry it
    back and the instrument must score it as preserved, not merely offered.
    """
    case = next(case for case in CASES if case["id"] == "v-conflicting-source")
    run = run_case(case, tmp_path / "unit-of-work")
    measures = _measure(run)
    assert measures.conditions_offered == 1
    assert measures.preserved_conditions == 1
    assert measures.dropped_conditions == []
    assert run.body["payload"]["unit_label"] == "packet"


def test_a_conflicting_source_asks_which_version_is_in_force(tmp_path: Path) -> None:
    """The conflict case must not silently choose one of two contradictory notes."""
    case = next(case for case in CASES if case["id"] == "v-conflicting-source")
    run = run_case(case, tmp_path / "conflict")
    _assert_case(run)
    payload = run.body["payload"]
    quotes = [citation["quote"] for citation in payload["citations"]]
    for expected in case["conflict_check"]:
        assert expected in quotes, (expected, quotes)
    question = payload["open_question"].lower()
    assert question.startswith("which")
    assert "effective date" in question
    assert "in force" in question


def test_conflict_detection_needs_two_sources_not_only_two_numbers():
    """Two complementary numbers in one source are not a version conflict."""
    from axiom import fixtures

    same_source = {
        "spans": [
            {"source_id": "src-1", "quote": "four minutes on a clean packet"},
            {"source_id": "src-1", "quote": "twelve minutes on a clean packet"},
        ]
    }
    assert fixtures._conflicting_quotes(same_source) is None
    two_sources = {
        "spans": [
            {"source_id": "src-1", "quote": "four minutes on a clean packet"},
            {"source_id": "src-2", "quote": "twelve minutes on a clean packet"},
        ]
    }
    assert fixtures._conflicting_quotes(two_sources) == (
        "four minutes on a clean packet",
        "twelve minutes on a clean packet",
    )
    two_versions = {
        "spans": [
            {"source_id": "src-1", "source_version_id": "v1", "quote": "four minutes on a clean packet"},
            {"source_id": "src-1", "source_version_id": "v2", "quote": "twelve minutes on a clean packet"},
        ]
    }
    assert fixtures._conflicting_quotes(two_versions) is not None


def test_a_receipt_carries_the_dataset_policy_settings_and_window(tmp_path: Path) -> None:
    """EVAL-2: a score without its dataset version, policy, settings, N and
    window is not a measurement."""
    case = next(case for case in CASES if case["id"] == "v-conflicting-source")
    run = run_case(case, tmp_path / "receipt")
    sheet = evaluation.label_sheet(VALIDATION)
    assert sheet["status"] == "not_run"
    assert sheet["agreement"] is None
    # An empty reviewer slot is not agreement: kappa is None, never zero.
    assert evaluation.score_agreement(sheet) is None

    receipt = evaluation.build_receipt(
        [_measure(run)],
        VALIDATION,
        window_start="2026-12-10T00:00:00Z",
        window_end="2026-12-10T01:00:00Z",
        settings=VALIDATION["settings"],
        human_gate={"status": sheet["status"], "agreement": sheet["agreement"]},
    )
    assert receipt["dataset"]["name"] == VALIDATION["dataset"]
    assert receipt["dataset"]["version"] == VALIDATION["version"]
    assert receipt["dataset"]["digest"] == evaluation.dataset_digest(VALIDATION)
    assert receipt["exclusion_policy"] == VALIDATION["exclusion_policy"]
    assert receipt["settings"] == VALIDATION["settings"]
    assert receipt["window"] == {
        "start": "2026-12-10T00:00:00Z",
        "end": "2026-12-10T01:00:00Z",
    }
    assert receipt["n"] == 1
    assert receipt["human_gate"] == {"status": "not_run", "agreement": None}
    assert receipt["table"]["deconstruct"]["cases"] == 1
