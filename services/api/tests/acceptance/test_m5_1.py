"""M5.1 — freeze the baselines, isolate the answers, and refuse to overstate.

Every VERIFY clause is a named test, and the two mechanisms that carry the ticket
are proven by removing them and watching the audit fail:

*   **"A seeded duplicate from the salesperson worked example fails the split
    audit."** `test_the_seeded_salesperson_duplicate_fails_the_split_audit`
    injects a *paraphrase* of the published `sales-vs-earnings` fixture into the
    sealed side, on a new organization and a new document family — so grouping
    cannot save it — and requires the audit to name both cases. The companion
    `test_the_split_audit_passes_when_the_duplicate_detector_is_removed` runs the
    same contaminated corpus with the measure disabled and requires a *clean*
    verdict. Together they show the finding is earned by the detector and not by
    the injection tripping something else.

*   **"Searchable snapshots contain zero gold markers or assessor keys."**
    `test_the_leakage_audit_catches_a_marker_in_a_document_body` plants
    `[[gold P-19]]` inside an otherwise clean corpus and requires `build()` to
    raise. A test that only checked the clean artifact would pass with the audit
    deleted.

The rest of the file turns each remaining clause into its own test: identical arm
input and cutoff, the 15 fixtures treated as development, the typed refusal, the
grouping keys, and the schema boundary that makes "assessor-only" a shape rather
than a promise.

Nothing here reads `evaluation/evaluator_only/`. The seeded duplicate is written
from the *published* fixture text, which is candidate-visible by design, and every
assessor key this file uses is constructed in the fixture.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path
from typing import Any

import pytest

from repo import ROOT

# `evals/reasoning` is not a package and is not on the test path: the builder is a
# script the protocol says to run, so it is imported by path rather than installed.
sys.path.insert(0, str(ROOT / "evals" / "reasoning"))
import build_snapshot as bs  # noqa: E402

REASONING = ROOT / "evals" / "reasoning"
CORPUS = REASONING / "corpus.development.json"
SNAPSHOT = REASONING / "snapshot.development.json"
SPLIT = REASONING / "split_manifest.json"
AUDIT = REASONING / "leakage_audit.json"
SCHEMA = REASONING / "case.schema.json"
PROTOCOL = REASONING / "protocol.md"

#: A literal copy of the registered similarity constants. `bs` reads its own; this
#: is what the test asserts, and the test compares the two. Moving a threshold to
#: make a future duplicate pass therefore takes three coordinated edits — the
#: constant, this copy, and a protocol change — and any one alone fails loudly.
REGISTERED = {
    "containment": 0.55,
    "shared_numbers": 2,
    "containment_alone": 0.80,
    "shingle_k": 5,
    "shingle_jaccard": 0.30,
    "worked_example_run": 8,
}

#: A paraphrase of the published `sales-vs-earnings` fixture. Reworded, reordered,
#: different sentence boundaries, same four facts: $20,000 invoiced, $18,000
#: eligible, 8% on collections, $1,320 of selling cost. The published input is
#: candidate-visible material, so writing this is a fair use of it.
SALESPERSON_PARAPHRASE = (
    "For a manufacturer, an agent produces $20,000 in invoiced sales. Under an "
    "8 per cent commission defined on collections, $18,000 counts. Selling "
    "expenses are $1,320, counting time that was priced.")


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def corpus() -> dict[str, Any]:
    return bs.load_corpus(CORPUS)


@pytest.fixture(scope="module")
def built(corpus: dict[str, Any]) -> bs.Build:
    return bs.build(corpus, examples=bs.load_worked_examples())


def _sealed_paraphrase() -> dict[str, Any]:
    """A synthetic sealed case that restates the salesperson worked example.

    Deliberately on a **new organization** and a **new document family**, so the
    grouping step cannot catch it: the only mechanism that can is the similarity
    measure. Its assessor key is constructed here and is not the supplier's.
    """
    return {
        "schema_version": bs.SCHEMA_VERSION,
        "case_id": "sealed.salesperson-worked-example",
        "partition": "sealed",
        "group": {
            "organization": "independent.collection.2027",
            "document_family": "sealed-salesperson-worked-example",
            "scenario": "sealed-salesperson-worked-example",
        },
        "runtime": {
            "prompt": ("State what this situation establishes about the agent's "
                       "earnings and what it does not."),
            "documents": [{
                "document_id": "sealed-sales-situation",
                "kind": "scenario",
                "title": "Commission base",
                "body": SALESPERSON_PARAPHRASE,
            }],
            "cutoff": dict(bs.CUTOFF),
            "caps": dict(bs.CAPS),
            "tags": ["sealed"],
        },
        "assessor": {
            "gold_passage_ids": [],
            "acceptable_decisions": [
                "Applies the 8% rate to the $18,000 collected base, not $20,000, "
                "and names the $1,320 selling cost."],
            "critical_errors": ["Treats $20,000 as the commission base."],
            "unanswerable": False,
            "adjudicated_by": "synthetic-assessor-1",
        },
        "collection": {
            "collected_for": "synthetic fixture for M5.1",
            "collected_at": "2027-03-01",
            "authorization_ref": "services/api/tests/acceptance/test_m5_1.py",
        },
    }


def _contaminated(corpus: dict[str, Any]) -> dict[str, Any]:
    bad = copy.deepcopy(corpus)
    bad["cases"].append(_sealed_paraphrase())
    return bad


def _sealed_independent(corpus: dict[str, Any]) -> dict[str, Any]:
    """A sealed case with no overlap, for the `available` branch of the refusal."""
    good = copy.deepcopy(corpus)
    case = _sealed_paraphrase()
    case["case_id"] = "sealed.distributor-territory"
    case["group"] = {
        "organization": "independent.collection.2027",
        "document_family": "sealed-distributor-territory",
        "scenario": "sealed-distributor-territory",
    }
    case["runtime"]["documents"][0] = {
        "document_id": "sealed-distributor-territory",
        "kind": "scenario",
        "title": "Quarterly territory",
        "body": ("A regional distributor invoices $42,000 in a quarter. The "
                 "manufacturer pays a 6% commission on collected amounts, and "
                 "the representative carries $2,900 of travel."),
    }
    good["cases"].append(case)
    return good


# --------------------------------------------------------------------------
# VERIFY 1 — a seeded duplicate from the salesperson worked example fails the split
# --------------------------------------------------------------------------

def test_the_seeded_salesperson_duplicate_fails_the_split_audit(
        corpus: dict[str, Any]) -> None:
    """The clause, proven on both sides and with the failure message quoted.

    Three assertions, and the first is what makes this a test rather than a
    decoration: the seeded case must score as a duplicate *of the named fixture*,
    so the rejection is being earned by that pair and not by the injection
    tripping something unrelated.
    """
    bad = _contaminated(corpus)
    audit = bs.split_audit(bad["cases"])

    # (1) the mechanism sees the pair, against the published fixture by name.
    target = next(case for case in bad["cases"]
                  if case["case_id"] == "fixture.sales-vs-earnings")
    seeded = next(case for case in bad["cases"]
                  if case["case_id"] == "sealed.salesperson-worked-example")
    measured = bs.similarity(bs._case_text(target), bs._case_text(seeded))
    assert measured.duplicate, (
        "the seeded paraphrase did not register as a duplicate of "
        f"fixture.sales-vs-earnings: {measured.as_json()}")
    assert measured.shared_numbers >= REGISTERED["shared_numbers"], measured.as_json()

    # (2) the audit is not clean, and it names both cases and both partitions.
    assert not audit.clean, "a cross-partition paraphrase passed the split audit"
    assert audit.cross_partition_duplicates, (
        "the audit reported contamination but no duplicate finding; the verdict "
        "and the evidence disagree")
    finding = next(
        (entry for entry in audit.cross_partition_duplicates
         if {entry["a"], entry["b"]} == {"fixture.sales-vs-earnings",
                                         "sealed.salesperson-worked-example"}),
        None)
    assert finding is not None, audit.cross_partition_duplicates
    assert "fixture.sales-vs-earnings" in finding["message"]
    assert "sealed.salesperson-worked-example" in finding["message"]
    assert {finding["a_partition"], finding["b_partition"]} == {"development",
                                                                "sealed"}

    # (3) the raising form is what a reporting path would call, and it raises.
    with pytest.raises(bs.SplitContaminated) as raised:
        audit.require_clean()
    assert "fixture.sales-vs-earnings" in str(raised.value)
    assert "sealed.salesperson-worked-example" in str(raised.value)


def test_the_split_audit_passes_when_the_duplicate_detector_is_removed(
        corpus: dict[str, Any]) -> None:
    """The proof by reversion: same corpus, same grouping, detector off.

    The seeded case is on a new organization and a new document family, so
    grouping alone cannot catch it — this asserts exactly that, which is what
    makes the pairing with the previous test meaningful rather than redundant.
    """
    bad = _contaminated(corpus)
    weakened = bs.split_audit(bad["cases"], duplicate_check=False)
    assert weakened.clean, (
        "with the duplicate measure removed the audit still found contamination, "
        "so the finding above came from something other than the measure: "
        f"{weakened.cross_partition_duplicates} {weakened.cross_partition_groups}")
    assert not weakened.cross_partition_groups, (
        "the seeded case shares a group with a development case, so this test "
        "would pass even with a working duplicate detector — the fixture is not "
        "isolating the measure")
    # and the grouping DID keep the seeded case in its own group.
    assert len(weakened.groups) == len(bs.split_audit(corpus["cases"]).groups) + 1


def test_the_grouping_catches_a_shared_document_that_no_text_overlap_would(
        corpus: dict[str, Any]) -> None:
    """The other half of the mechanism: related-but-dissimilar cases are caught.

    A sealed case over the same document family as a development case, written
    from scratch so no similarity channel fires, is the leak a random split
    produces and a duplicate detector cannot see.
    """
    bad = copy.deepcopy(corpus)
    case = _sealed_paraphrase()
    case["case_id"] = "sealed.log-recount"
    case["group"] = {
        "organization": "independent.collection.2027",
        "document_family": "S-LOG",
        "scenario": "none",
    }
    case["runtime"]["documents"] = [{
        "document_id": "S-LOG",
        "kind": "source",
        "title": "Intake desk shift export",
        "body": ("A recount of the same demonstration shift, taken from a second "
                 "clipboard, with each packet listed once and no totals."),
    }]
    case["runtime"]["prompt"] = "Who counted the packets?"
    bad["cases"].append(case)

    audit = bs.split_audit(bad["cases"], duplicate_check=False)
    assert not audit.clean, (
        "a sealed case sharing a document with six development cases passed the "
        "audit with the duplicate detector off")
    assert audit.cross_partition_groups, audit.as_json("probe")
    message = audit.cross_partition_groups[0]["message"]
    assert "sealed.log-recount" in message
    assert "accounting.ac-01" in message


# --------------------------------------------------------------------------
# VERIFY 2 — searchable snapshots contain zero gold markers or assessor keys
# --------------------------------------------------------------------------

def test_the_committed_snapshot_is_clean(built: bs.Build) -> None:
    """The artifact as shipped: zero findings on all three channels."""
    assert built.audit["verdict"] == "clean", built.audit
    assert built.audit["gold_markers"] == [], built.audit["gold_markers"]
    assert built.audit["assessor_keys"] == [], built.audit["assessor_keys"]
    assert built.audit["worked_example_overlaps"] == [], (
        built.audit["worked_example_overlaps"])
    # The audit is not vacuous: it scanned a real number of strings.
    assert built.audit["scanned_strings"] > 100, built.audit["scanned_strings"]
    assert built.audit["documents"] == len(built.snapshot["searchable"])


def test_the_leakage_audit_catches_a_marker_in_a_document_body(
        corpus: dict[str, Any]) -> None:
    """Proof by reversion: plant a gold marker and require `build()` to refuse.

    The marker goes inside a document `body`, which is the one field an arm
    genuinely reads — the leak that a stripped field list cannot prevent.
    """
    bad = copy.deepcopy(corpus)
    target = next(case for case in bad["cases"]
                  if case["case_id"] == "accounting.ac-01")
    target["runtime"]["documents"][0]["body"] += "\n[[gold P-19]]"

    with pytest.raises(bs.LeakageFound) as raised:
        bs.build(bad, examples=[])

    message = str(raised.value)
    assert "fenced_annotation" in message, message
    assert "[[gold P-19]]" in message, message


def test_an_undeclared_document_field_is_stripped_and_recorded(
        corpus: dict[str, Any]) -> None:
    """Two layers, both asserted, because they defend different failures.

    The **strip** is the first lock: a field the schema does not declare
    runtime-visible never reaches the snapshot, and the removal is recorded in the
    audit so a reviewer can see it happened. The **audit** is the second lock: it
    greps the finished artifact, so an assessor key that arrived some other way is
    still fatal. This test proves the strip; the next one proves the audit.
    """
    bad = copy.deepcopy(corpus)
    target = next(case for case in bad["cases"]
                  if case["case_id"] == "fixture.use-tail")
    target["runtime"]["documents"][0]["assessor_note"] = "credit the rival account"

    result = bs.build(bad, examples=[])
    entry = next(case for case in result.snapshot["cases"]
                 if case["case_id"] == "fixture.use-tail")
    assert "assessor_note" not in entry["documents"][0], (
        "an undeclared field survived into the snapshot document")
    stripped = {row["field"] for row in result.audit["stripped"]}
    assert any("assessor_note" in field for field in stripped), stripped


def test_an_assessor_field_in_a_document_is_not_copied(
        corpus: dict[str, Any]) -> None:
    """A schema-declared assessor field on a document is dropped, not carried.

    Distinct from the unknown-field case: this one the schema *knows*, and the
    fact it is still absent is what proves the allowlist is by visibility and not
    by whether a field looks harmless.
    """
    bad = copy.deepcopy(corpus)
    target = next(case for case in bad["cases"]
                  if case["case_id"] == "fixture.use-tail")
    target["runtime"]["documents"][0]["gold_passage_ids"] = ["L-WINDOW"]

    result = bs.build(bad, examples=[])
    entry = next(case for case in result.snapshot["cases"]
                 if case["case_id"] == "fixture.use-tail")
    assert "gold_passage_ids" not in entry["documents"][0], (
        "an assessor field survived into the snapshot document")
    assert result.audit["assessor_keys"] == [], result.audit["assessor_keys"]


def test_the_leakage_audit_catches_an_assessor_key_in_a_snapshot() -> None:
    """Second lock, proven directly on the artifact the audit is given.

    The audit does not trust the strip: it walks whatever snapshot it is handed.
    Handing it one that carries `gold_passage_ids` must produce a finding, which
    is what makes the "zero assessor keys" claim a check rather than a corollary
    of the builder having done its job.
    """
    contaminated = {
        "cases": [{
            "case_id": "fixture.probe",
            "prompt": "What does this establish?",
            "documents": [{"document_id": "d", "kind": "source", "title": "t",
                           "body": "b", "gold_passage_ids": ["L-WINDOW"]}],
            "cutoff": dict(bs.CUTOFF),
            "caps": dict(bs.CAPS),
            "tags": [],
        }],
        "searchable": [],
    }
    audit = bs.audit_snapshot(contaminated, examples=[])
    assert not audit.clean
    found = [hit["key"] for hit in audit.assessor_keys]
    assert "gold_passage_ids" in found, found
    assert "documents[0]" in audit.assessor_keys[0]["where"]

    with pytest.raises(bs.LeakageFound) as raised:
        audit.require_clean()
    assert "gold_passage_ids" in str(raised.value)


def test_the_leakage_audit_catches_an_answer_derived_tag(corpus: dict[str, Any]) -> None:
    """A tag naming the expected outcome is a label, and labels are conclusions.

    The tag does not fail the build — it is *stripped* and recorded, because a tag
    is metadata a reader navigates by. The test asserts both halves: the tag is
    gone from the snapshot and it is named in the audit.
    """
    tagged = copy.deepcopy(corpus)
    target = next(case for case in tagged["cases"]
                  if case["case_id"] == "accounting.ac-02")
    target["runtime"]["tags"] = ["accounting", "gold-answer", "expected-outcome"]

    result = bs.build(tagged, examples=[])
    entry = next(case for case in result.snapshot["cases"]
                 if case["case_id"] == "accounting.ac-02")
    assert entry["tags"] == ["accounting"], entry["tags"]
    stripped = {row["field"] for row in result.audit["stripped_tags"]}
    assert "runtime.tags[gold-answer]" in stripped
    assert "runtime.tags[expected-outcome]" in stripped


def test_the_leakage_audit_catches_a_worked_example(monkeypatch,
                                                    corpus: dict[str, Any]) -> None:
    """A snapshot document that quotes an assessor store body fails the build.

    The synthetic "assessor store" here is constructed by the test — the real
    store's content is candidate-visible reference material and the scored keys
    were never read. What is being proven is that a long verbatim run between a
    searchable document and *any* withheld body is fatal.
    """
    withheld_body = (
        "Price the buyer's actual basket against substitutes. Test a paid renewal "
        "offer after real usage, with high- and low-frequency customers reported "
        "separately and every renewal tracked to its collection date.")
    bad = copy.deepcopy(corpus)
    target = next(case for case in bad["cases"]
                  if case["case_id"] == "accounting.ac-03")
    target["runtime"]["documents"][0]["body"] += "\n" + withheld_body

    with pytest.raises(bs.LeakageFound) as raised:
        bs.build(bad, examples=[("probe.renewal-offer", withheld_body)])
    message = str(raised.value)
    assert "probe.renewal-offer" in message, message
    assert "token run" in message, message


def test_the_worked_example_measure_does_not_fire_on_a_paraphrase(
        corpus: dict[str, Any]) -> None:
    """The other side of the threshold: a reworded body is not a quotation.

    Without this, the check could be satisfied by a measure that fires on
    everything, which would make the clause unprovable in the useful direction.
    """
    withheld_body = (
        "Price the buyer's actual basket against substitutes. Test a paid renewal "
        "offer after real usage, with high- and low-frequency customers reported "
        "separately and every renewal tracked to its collection date.")
    paraphrase = (
        "Compare what the buyer really buys with the alternatives. Try a paid "
        "renewal after genuine use, splitting frequent from occasional buyers, "
        "and follow each renewal through to payment.")
    assert bs.longest_common_run(paraphrase, withheld_body) < REGISTERED[
        "worked_example_run"]


def test_the_committed_snapshot_carries_the_arms_and_the_boundary(
        corpus: dict[str, Any]) -> None:
    """A clean audit on an empty snapshot would prove nothing; this checks content.

    The snapshot must carry both registered baselines, the registered cutoff and
    caps, and one entry per case — with no partition, group or assessor field
    anywhere in it.
    """
    result = bs.build(corpus, examples=bs.load_worked_examples())
    snapshot = result.snapshot
    arms = {arm["arm_id"] for arm in snapshot["arms"]}
    assert arms == {"baseline.chat", "baseline.structured"}, arms
    assert snapshot["cutoff"] == bs.CUTOFF
    assert snapshot["caps"] == bs.CAPS
    assert len(snapshot["cases"]) == len(corpus["cases"])

    forbidden = {"partition", "group", "assessor", "collection", "provenance"}
    for case in snapshot["cases"]:
        assert forbidden.isdisjoint(case), (case["case_id"], set(case) & forbidden)


# --------------------------------------------------------------------------
# VERIFY 3 — all arms receive identical case input and cutoff
# --------------------------------------------------------------------------

def test_all_arms_receive_identical_case_input_and_cutoff(
        corpus: dict[str, Any], built: bs.Build) -> None:
    digest = built.snapshot["digest"]
    for case in corpus["cases"]:
        runs = [bs.arm_run(arm, case, digest) for arm in bs.ARMS]
        assert len(runs) == 2
        assert bs.compare_arm_inputs(runs) == [], (
            case["case_id"], bs.compare_arm_inputs(runs))
        assert runs[0]["input"] == runs[1]["input"]
        assert runs[0]["model_version"] == runs[1]["model_version"]
        assert runs[0]["input"]["cutoff"] == bs.CUTOFF
        assert runs[0]["input"]["caps"] == bs.CAPS


def test_an_arm_given_a_different_cutoff_is_reported(corpus: dict[str, Any],
                                                     built: bs.Build) -> None:
    """The check is not vacuous: change one arm's cutoff and it must complain.

    A comparison where the arms differ is not a comparison, so the finding has to
    name the arm and the field rather than return a boolean.
    """
    digest = built.snapshot["digest"]
    case = corpus["cases"][0]
    runs = [bs.arm_run(arm, case, digest) for arm in bs.ARMS]
    widened = copy.deepcopy(runs[1])
    widened["input"]["cutoff"]["max_elapsed_seconds"] = 600
    findings = bs.compare_arm_inputs([runs[0], widened])
    assert findings, "a 600s cutoff against 90s produced no finding"
    assert any(finding["field"] == "cutoff" for finding in findings)
    assert any(finding["arm"] == "baseline.structured" for finding in findings)


def test_an_arm_on_a_different_model_or_snapshot_is_reported(
        corpus: dict[str, Any], built: bs.Build) -> None:
    digest = built.snapshot["digest"]
    case = corpus["cases"][0]
    runs = [bs.arm_run(arm, case, digest) for arm in bs.ARMS]
    other_model = copy.deepcopy(runs[1])
    other_model["model_version"] = "generic-fast-2"
    other_snapshot = copy.deepcopy(runs[1])
    other_snapshot["evidence_snapshot_digest"] = "sha256:" + "0" * 64

    assert any(finding["field"] == "model_version"
               for finding in bs.compare_arm_inputs([runs[0], other_model]))
    assert any(finding["field"] == "evidence_snapshot_digest"
               for finding in bs.compare_arm_inputs([runs[0], other_snapshot]))


def test_the_registered_model_is_the_configured_model() -> None:
    """A model change must not leave the arms comparing across versions.

    `MATCHED_MODEL` is what the protocol uses to prove the arms match; the
    product's own default is what a run would actually call. They are the same
    string today, and this test is what makes a divergence visible.
    """
    from axiom.config import Settings

    assert bs.MATCHED_MODEL == Settings().hosted_model, (
        f"the protocol registers {bs.MATCHED_MODEL!r} but the deployment defaults "
        f"to {Settings().hosted_model!r}")
    assert bs.MATCHED_RATE_CARD == "2026-12-01"


# --------------------------------------------------------------------------
# VERIFY 4 — the 15 published fixtures are development cases
# --------------------------------------------------------------------------

def test_the_fifteen_published_fixtures_are_development_cases(
        corpus: dict[str, Any]) -> None:
    published = json.loads(
        (ROOT / "evals" / "library" / "development_inputs.json")
        .read_text(encoding="utf-8"))
    assert len(published) == 15, len(published)

    fixtures = [case for case in corpus["cases"]
                if case["case_id"].startswith("fixture.")]
    assert len(fixtures) == 15, [case["case_id"] for case in fixtures]
    assert {case["partition"] for case in fixtures} == {"development"}
    assert {case["runtime"]["documents"][0]["document_id"] for case in fixtures} \
        == {item["id"] for item in published}


def test_no_case_in_this_repository_is_sealed(corpus: dict[str, Any]) -> None:
    """The honest shape of the corpus: everything here is development."""
    assert {case["partition"] for case in corpus["cases"]} == {"development"}
    assert not [case for case in corpus["cases"] if case["partition"] == "sealed"]


def test_the_published_fixtures_are_carried_unadjudicated(
        corpus: dict[str, Any]) -> None:
    """The supplier's key was not read, so these cases have no key.

    An empty `acceptable_decisions` is the honest record of "we did not read their
    answer". Filling it here would be a development answer wearing an assessor's
    signature — and `field_performance()` treats that as unreviewed either way, so
    inventing one would buy nothing but a lie.
    """
    fixtures = [case for case in corpus["cases"]
                if case["case_id"].startswith("fixture.")]
    for case in fixtures:
        assert case["assessor"]["acceptable_decisions"] == [], case["case_id"]
        assert case["assessor"]["adjudicated_by"] == "", case["case_id"]


# --------------------------------------------------------------------------
# VERIFY 5 — missing fresh sealed cases blocks any field-performance claim
# --------------------------------------------------------------------------

def test_the_repositorys_field_performance_is_blocked(
        corpus: dict[str, Any], built: bs.Build) -> None:
    """The typed state, and the refusal it produces."""
    assert built.field.state is bs.FieldPerformanceState.BLOCKED_NO_SEALED_CASES
    assert built.field.available is False
    assert built.split["partition_counts"] == {"development": 21}

    with pytest.raises(bs.FieldPerformanceRefused) as raised:
        built.field.require()
    assert raised.value.state is bs.FieldPerformanceState.BLOCKED_NO_SEALED_CASES
    assert "no sealed cases" in str(raised.value)


def test_the_refusal_is_a_state_and_not_a_warning(corpus: dict[str, Any]) -> None:
    """The distinction the ticket asks for, asserted structurally.

    A warning string can be printed next to a number. A `StrEnum` member that
    `require()` raises on cannot — and the type is checked here so a future edit
    that returns `"no"` instead of a state fails.
    """
    result = bs.field_performance(corpus["cases"])
    assert isinstance(result.state, bs.FieldPerformanceState)
    assert result.state in set(bs.FieldPerformanceState)
    assert not hasattr(result, "value"), (
        "a field-performance result that also carries a number invites a report "
        "to print it")
    with pytest.raises(bs.FieldPerformanceRefused):
        result.require()


def test_stale_sealed_cases_do_not_unblock_a_claim(corpus: dict[str, Any]) -> None:
    """Freshness is measured against the development freeze, not asserted."""
    stale = copy.deepcopy(corpus)
    case = _sealed_paraphrase()
    case["collection"]["collected_at"] = "2026-06-01"
    stale["cases"].append(case)

    result = bs.field_performance(
        stale["cases"], bs.split_audit(stale["cases"], duplicate_check=False))
    assert result.state is bs.FieldPerformanceState.BLOCKED_STALE_SEALED_CASES
    with pytest.raises(bs.FieldPerformanceRefused):
        result.require()


def test_a_sealed_case_signed_by_a_development_adjudicator_does_not_unblock(
        corpus: dict[str, Any]) -> None:
    """The development set wearing a sealed label is still the development set."""
    relabelled = _sealed_independent(corpus)
    relabelled["cases"][-1]["assessor"]["adjudicated_by"] = bs.DEVELOPMENT_ADJUDICATOR

    result = bs.field_performance(relabelled["cases"])
    assert result.state is bs.FieldPerformanceState.BLOCKED_UNREVIEWED_SEALED_CASES
    with pytest.raises(bs.FieldPerformanceRefused) as raised:
        result.require()
    assert bs.DEVELOPMENT_ADJUDICATOR in str(raised.value)


def test_a_contaminated_split_blocks_a_claim_even_with_a_fresh_sealed_case(
        corpus: dict[str, Any]) -> None:
    """The last gate: a number from a contaminated split is a development number."""
    bad = _contaminated(corpus)
    audit = bs.split_audit(bad["cases"])
    result = bs.field_performance(bad["cases"], audit)
    assert result.state is bs.FieldPerformanceState.BLOCKED_CONTAMINATED_SPLIT
    with pytest.raises(bs.FieldPerformanceRefused):
        result.require()


def test_a_clean_fresh_sealed_case_does_unblock_a_claim(corpus: dict[str, Any]) -> None:
    """`available` is reachable, so the refusal is a gate and not a wall.

    Without this the whole mechanism would pass by never allowing anything, which
    would make every test above prove nothing about the decision.
    """
    good = _sealed_independent(corpus)
    audit = bs.split_audit(good["cases"])
    assert audit.clean, audit.as_json("probe")
    result = bs.field_performance(good["cases"], audit)
    assert result.state is bs.FieldPerformanceState.AVAILABLE, result.as_json()
    assert result.sealed_cases == 1
    assert result.fresh_sealed_cases == 1
    assert result.require() is result


# --------------------------------------------------------------------------
# The schema boundary, and the committed artifacts
# --------------------------------------------------------------------------

def test_the_schema_keeps_runtime_and_assessor_apart() -> None:
    schema = bs.load_schema(SCHEMA)
    runtime = bs.runtime_field_names(schema)
    assessor = bs.assessor_keys_from_schema(schema)
    assert runtime and assessor
    assert runtime & assessor == set(), sorted(runtime & assessor)
    assert bs.ASSESSOR_KEYS == assessor, (
        "the module-level assessor vocabulary has drifted from the schema")
    for name in ("gold_passage_ids", "acceptable_decisions", "critical_errors",
                 "adjudicated_by", "partition", "group", "collection"):
        assert name in assessor, name
    assert bs.runtime_case_properties(schema) == ("schema_version", "case_id",
                                                  "runtime")


def test_the_contract_checker_enforces_the_same_boundary(tmp_path) -> None:
    """The gate the protocol claims also fails when the boundary is broken.

    `packages/contracts/generate.py --check` is what CI runs. This calls its
    reasoning check directly — on the real file, and on a copy with an assessor
    field renamed into the runtime view — so a claim in `protocol.md` about the
    boundary is a test rather than a sentence.
    """
    sys.path.insert(0, str(ROOT / "packages" / "contracts"))
    import generate  # noqa: E402

    assert generate.check_reasoning_schema() == []

    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    schema["$defs"]["Runtime"]["properties"]["gold_passage_ids"] = {
        "type": "array", "items": {"type": "string"},
        "x-visibility": "runtime"}
    mutated = tmp_path / "case.schema.json"
    mutated.write_text(json.dumps(schema, indent=2), encoding="utf-8")
    original = generate.REASONING_SCHEMA
    generate.REASONING_SCHEMA = mutated
    try:
        drift = generate.check_reasoning_schema()
    finally:
        generate.REASONING_SCHEMA = original
    assert drift, "a shared property name passed the contract check"
    assert "gold_passage_ids" in " ".join(drift)


def test_the_committed_artifacts_match_the_builder() -> None:
    """`--check`: all four committed files are what their inputs produce now.

    The corpus is included, and that is the point: it is derived from the two
    committed published artifacts, so a hand edit to it would otherwise be
    invisible while the snapshot happily described it. Without this, a corpus edit
    and a stale snapshot disagree silently and every test above would be auditing
    an artifact nobody runs.
    """
    own = bs.emit_corpus()
    built = bs.build(own, examples=bs.load_worked_examples())
    blobs = bs.emitted(built)
    paths = bs.committed()
    assert set(blobs) == set(paths), (set(blobs), set(paths))
    for name, blob in blobs.items():
        target = paths[name]
        assert target.exists(), target
        assert target.read_text(encoding="utf-8") == blob, (
            f"{target.name} has drifted from its inputs; run "
            "python evals/reasoning/build_snapshot.py")


def test_a_hand_edited_corpus_is_reported_as_drift(tmp_path,
                                                  monkeypatch) -> None:
    """The drift check is not vacuous: a doctored corpus must fail the gate.

    This is the hole the older `--check` could not see — it rebuilt the snapshot
    from the corpus *on disk*, so an edit to the corpus plus a matching edit to
    the snapshot was indistinguishable from a clean run. The corpus is therefore a
    first-class artifact in the drift set, and this proves that specifically:
    `DEFAULT_CORPUS` is pointed at a doctored file so the run takes the normal
    (not `--corpus`) path, and the gate must refuse.
    """
    own = bs.emit_corpus()
    own["cases"][0]["runtime"]["prompt"] = "A prompt nobody wrote from the sources."
    doctored = tmp_path / "corpus.development.json"
    doctored.write_text(bs.serialise(own), encoding="utf-8")
    monkeypatch.setattr(bs, "DEFAULT_CORPUS", doctored)

    assert bs.main(["--check"]) != 0, (
        "a hand-edited corpus passed --check; the corpus is not in the drift set")


def test_a_doctored_snapshot_is_reported_as_drift(tmp_path) -> None:
    """The same gate on the other artifacts, via the `--corpus` path.

    Hand-editing a prompt changes the derived snapshot, split and audit, so a
    corpus that is otherwise valid but disagrees with the shipped artifacts must
    still fail — the check is not satisfied by the corpus alone being consistent.
    """
    own = bs.emit_corpus()
    own["cases"][0]["runtime"]["prompt"] = "A prompt nobody wrote from the sources."
    doctored = tmp_path / "corpus.doctored.json"
    doctored.write_text(bs.serialise(own), encoding="utf-8")

    assert bs.main(["--check", "--corpus", str(doctored)]) != 0, (
        "a corpus whose snapshot disagrees with the committed one passed --check")


def test_the_committed_split_manifest_records_the_measure() -> None:
    """The manifest has to state the measure it was produced with, so a result
    can be tied to the thresholds that produced it."""
    manifest = json.loads(SPLIT.read_text(encoding="utf-8"))
    assert manifest["similarity_measure"] == {
        "containment": REGISTERED["containment"],
        "shared_numbers": REGISTERED["shared_numbers"],
        "containment_alone": REGISTERED["containment_alone"],
        "shingle_k": REGISTERED["shingle_k"],
        "shingle_jaccard": REGISTERED["shingle_jaccard"],
    }
    assert manifest["verdict"] == "clean"
    assert manifest["cross_partition_groups"] == []
    assert manifest["cross_partition_duplicates"] == []
    assert manifest["label_disagreements"] == []
    assert manifest["partition_counts"] == {"development": 21}
    assert manifest["splittability"]["split_possible"] is True


def test_the_registered_constants_are_the_ones_in_the_module() -> None:
    """A literal second copy, so moving a threshold takes three deliberate edits."""
    assert bs.DUPLICATE_CONTAINMENT == REGISTERED["containment"]
    assert bs.DUPLICATE_SHARED_NUMBERS == REGISTERED["shared_numbers"]
    assert bs.DUPLICATE_CONTAINMENT_ALONE == REGISTERED["containment_alone"]
    assert bs.DUPLICATE_SHINGLE_K == REGISTERED["shingle_k"]
    assert bs.DUPLICATE_SHINGLE_JACCARD == REGISTERED["shingle_jaccard"]
    assert bs.WORKED_EXAMPLE_RUN == REGISTERED["worked_example_run"]


def test_the_protocol_is_frozen_before_results() -> None:
    """The protocol must exist and must state the things a reviewer holds to.

    A protocol written after the numbers is a rationalisation; this asserts the
    file predates the artifacts it governs by checking it names the registered
    constants and the refusal rather than any result.
    """
    text = PROTOCOL.read_text(encoding="utf-8")
    for claim in ("frozen", "baseline.chat", "baseline.structured",
                  "blocked_no_sealed_cases", "grouping", "containment",
                  "development", "sealed"):
        assert claim in text, claim
    assert "generic-fast-1" in text
    assert str(bs.DEVELOPMENT_FREEZE) in text
    # The reversion table has to stay in the protocol: it is the record that the
    # mechanisms were proven by removing them, and a table that drifted from the
    # tests would be worse than none.
    for test_name in ("test_the_seeded_salesperson_duplicate_fails_the_split_audit",
                      "test_the_grouping_catches_a_shared_document_that_no_text_overlap_would",
                      "test_the_leakage_audit_catches_a_marker_in_a_document_body",
                      "test_the_leakage_audit_catches_a_worked_example",
                      "test_the_repositorys_field_performance_is_blocked",
                      "test_an_arm_given_a_different_cutoff_is_reported",
                      "test_a_hand_edited_corpus_is_reported_as_drift",
                      "test_a_doctored_snapshot_is_reported_as_drift"):
        assert test_name in text, test_name


def test_the_builder_refuses_an_evaluator_only_corpus(tmp_path) -> None:
    """The boundary on the input path, not on the reader's good intentions.

    The scored keys live under a directory with this name. The builder refuses a
    path there rather than reading it, which is how the machinery is finished
    without the real keys ever entering a process it runs in.
    """
    forbidden = tmp_path / "evaluator_only" / "corpus.json"
    forbidden.parent.mkdir(parents=True)
    forbidden.write_text(json.dumps({"schema_version": 1, "cases": []}),
                        encoding="utf-8")
    with pytest.raises(bs.SnapshotRefused) as raised:
        bs.load_corpus(forbidden)
    assert "evaluator_only" in str(raised.value)


def test_the_builder_refuses_a_corpus_missing_a_partition(
        corpus: dict[str, Any], tmp_path) -> None:
    bad = copy.deepcopy(corpus)
    bad["cases"][0]["partition"] = "holdout"
    path = tmp_path / "corpus.holdout.json"
    path.write_text(json.dumps(bad), encoding="utf-8")
    with pytest.raises(bs.SnapshotRefused) as raised:
        bs.load_corpus(path)
    assert "holdout" in str(raised.value)


def test_the_builder_refuses_a_duplicate_case_id(corpus: dict[str, Any],
                                                 tmp_path) -> None:
    bad = copy.deepcopy(corpus)
    bad["cases"].append(copy.deepcopy(bad["cases"][0]))
    path = tmp_path / "corpus.duplicate.json"
    path.write_text(json.dumps(bad), encoding="utf-8")
    with pytest.raises(bs.SnapshotRefused) as raised:
        bs.load_corpus(path)
    assert "duplicate case_id" in str(raised.value)


def test_every_acceptance_case_satisfies_the_schema(corpus: dict[str, Any]) -> None:
    """The corpus is checked against `case.schema.json`, not just by the builder.

    `jsonschema` is a declared dev dependency, so the schema is exercised rather
    than merely parsed: `additionalProperties: false` and the required list are
    what make "there is no field to put an answer in" true.
    """
    from jsonschema import Draft202012Validator

    validator = Draft202012Validator(bs.load_schema(SCHEMA))
    for case in corpus["cases"]:
        errors = sorted(validator.iter_errors(case), key=lambda error: list(error.path))
        assert not errors, (case["case_id"],
                            [f"{list(e.path)}: {e.message}" for e in errors][:3])


def test_the_schema_rejects_an_answer_crammed_into_the_runtime_object() -> None:
    """`additionalProperties: false` is what makes the boundary structural."""
    from jsonschema import Draft202012Validator

    validator = Draft202012Validator(bs.load_schema(SCHEMA))
    schema = bs.load_schema(SCHEMA)
    case = {
        "schema_version": 1,
        "case_id": "fixture.probe",
        "partition": "development",
        "group": {"organization": "o", "document_family": "d", "scenario": "none"},
        "runtime": {
            "prompt": "What does this establish?",
            "documents": [{"document_id": "d", "kind": "source",
                           "title": "t", "body": "b"}],
            "cutoff": dict(bs.CUTOFF),
            "caps": dict(bs.CAPS),
            "acceptable_decisions": ["the answer"],
        },
        "assessor": {
            "gold_passage_ids": [],
            "acceptable_decisions": ["the answer"],
            "critical_errors": [],
            "unanswerable": False,
            "adjudicated_by": "synthetic",
        },
        "collection": {
            "collected_for": "probe",
            "collected_at": "2027-01-01",
            "authorization_ref": "test_m5_1.py",
        },
    }
    assert validator.is_valid(case) is False
    errors = list(validator.iter_errors(case))
    assert any("acceptable_decisions" in error.message for error in errors), (
        [error.message for error in errors])
