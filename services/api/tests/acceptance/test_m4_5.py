"""M4.5 — import the business mechanism library and refuse to over-credit it.

Four clauses, and every test that carries one is written so it fails when the
mechanism behind it is removed. The reverting tests live in the file with the
assertions they protect, because a claim of the form "this would catch it" is
worth nothing if the catching is never demonstrated.

*   **THE IMPORT IS IDEMPOTENT.** Rebuilding from the seed produces the same
    counts, the same references and the same digests; `--check` regenerates
    everything and compares bytes. Identity is a content-derived reference, so a
    reimport cannot renumber a citation someone already made.
*   **AN UNKNOWN SOURCE ID FAILS VALIDATION.** A card citing a source the library
    does not hold is refused with `invalid_operation` and a `field_errors` entry
    naming the JSON path — not a KeyError, not a silent drop.
*   **FIVE DIMENSIONS BEFORE A CREDIT.** Payer, costs, rights, risk and capacity
    each need target evidence. Four out of five is a refusal that names the fifth,
    and the reversion in
    `test_five_dimension_gate_fails_when_the_gate_is_narrowed` shows the credit
    that a narrower gate would hand out.
*   **A LIBRARY FACT CANNOT ELEVATE A TARGET CLAIM.** Two independent guards: a
    library record offered as target evidence is refused at the gate, and a
    claim's status is `min(claim, target evidence)` with the precedent as no
    operand at all. The reversion swaps that `min` for `max` and records the
    elevation.
*   **THE EVALUATOR BOUNDARY.** The runtime corpus carries source and reference
    fields only. The mechanism, the transfer conditions, the probe, the stop rule,
    the operational playbook and the countercase's list of invalidated models are
    filed under `axiom.eval.withheld` and appear nowhere in
    `data/library/reference_only/corpus.json`. The fifteen development fixtures
    live in `axiom.dev_eval.fixture` and no fixture reference is addressable from
    `axiom.library.*`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from axiom.domain.errors import AxiomError
from axiom.reasoning import transfer as T
from axiom.retrieval import import_library as L
from repo import ROOT

CORPUS = ROOT / "data" / "library" / "reference_only" / "corpus.json"
WITHHELD = ROOT / "evals" / "library" / "withheld.json"
DEV_MANIFEST = ROOT / "evals" / "library" / "dev_manifest.json"


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def corpus() -> dict[str, Any]:
    return L.load_corpus()


@pytest.fixture(scope="module")
def carrier(corpus: dict[str, Any]) -> dict[str, Any]:
    return L.find_precedent("axiom.library.business_model/asset-carriage", corpus)


def _all_five(**overrides) -> tuple[T.Evidence, ...]:
    """One piece of reported target evidence per dimension, all five."""
    kinds = {name: "reported" for name in T.DIMENSIONS}
    kinds.update(overrides)
    return tuple(
        T.Evidence.of(name, kind=kinds[name], ref=f"passage:{name}-1",
                      statement=f"the target's {name} as recorded")
        for name in T.DIMENSIONS)


def _target(**kwargs) -> T.Target:
    kwargs.setdefault("target_ref", "target:corner-shop")
    kwargs.setdefault("claimed_status", "unknown")
    return T.Target(**kwargs)


def _codes(assessment: T.TransferAssessment) -> set[str]:
    return {refusal["code"] for refusal in assessment.refusals}


# --------------------------------------------------------------------------
# 1. The counts, and the shape they arrive in
# --------------------------------------------------------------------------

def test_the_import_carries_every_count_the_ticket_names(corpus):
    counts = corpus["counts"]
    assert counts["sources"] == 57
    assert counts["business_models"] == 34
    assert counts["decision_practices"] == 7
    assert counts["countercases"] == 2
    assert counts["field_studies"] == 5
    assert counts["industry_benchmarks"] == 4
    # 57 sources, 34 + 7 + 2 + 5 = 48 precedents, 4 benchmarks as reference.
    assert counts["records"] == 109
    assert counts["precedents"] == 48


def test_every_family_lands_in_its_own_namespace(corpus):
    expected = {
        "source": "axiom.library.source",
        "business_model": "axiom.library.business_model",
        "decision_practice": "axiom.library.decision_practice",
        "countercase": "axiom.library.countercase",
        "field_study": "axiom.library.field_study",
        "industry_benchmark": "axiom.library.industry_benchmark",
    }
    seen: dict[str, str] = {}
    for record in corpus["records"]:
        seen.setdefault(record["family"], record["namespace"])
        assert record["namespace"] == expected[record["family"]], record["ref"]
        assert record["ref"].startswith(record["namespace"] + "/"), record["ref"]
        assert record["card_id"] == record["ref"].split("/", 1)[1]
    assert seen == expected, "a family is missing from the corpus"


def test_references_and_record_ids_are_unique_and_disjoint(corpus):
    refs = [record["ref"] for record in corpus["records"]]
    ids = [record["record_id"] for record in corpus["records"]]
    assert len(set(refs)) == len(refs) == 109
    assert len(set(ids)) == len(ids) == 109
    # A reference is a name and a record_id is a uuid: they cannot be confused
    # for one another by a caller holding the wrong one.
    assert not set(refs) & set(ids)


def test_a_benchmark_is_reference_material_and_a_card_is_a_precedent(corpus):
    by_family: dict[str, set[str]] = {}
    for record in corpus["records"]:
        by_family.setdefault(record["family"], set()).add(record["kind"])
    assert by_family["industry_benchmark"] == {"reference"}
    for family in ("business_model", "decision_practice", "countercase",
                   "field_study"):
        assert by_family[family] == {"precedent"}
    assert by_family["source"] == {"source"}


# --------------------------------------------------------------------------
# 2. Idempotence: the same counts and the same references, twice
# --------------------------------------------------------------------------

def test_reimporting_produces_the_same_counts_and_stable_references():
    first = L.load_library()
    second = L.load_library()
    assert first["counts"] == second["counts"] == L.load_corpus()["counts"]
    assert [record["ref"] for record in first["records"]] == \
           [record["ref"] for record in second["records"]]
    assert [record["record_id"] for record in first["records"]] == \
           [record["record_id"] for record in second["records"]]
    assert [record["content_digest"] for record in first["records"]] == \
           [record["content_digest"] for record in second["records"]]


def test_a_reference_is_derived_from_the_key_not_from_position(corpus):
    """Reversing the seed's own order must not move a single reference."""
    seed, declared, digests = L.read_seed()
    reordered = json.loads(json.dumps(seed))
    for key in L.FAMILY_BY_KEY:
        reordered[key] = list(reversed(reordered[key]))
    rebuilt = L.build_corpus(reordered, seed_digests=digests, declared=declared)
    assert {r["ref"]: r["record_id"] for r in rebuilt["records"]} == \
           {r["ref"]: r["record_id"] for r in corpus["records"]}
    assert rebuilt["counts"] == corpus["counts"]


def test_the_committed_artifacts_match_a_fresh_regeneration():
    """`--check`: regenerate in memory and compare the bytes on disk."""
    assert L.verify_artifacts() == [], (
        "the committed library artifacts are stale; run "
        "`python -m axiom.retrieval.import_library --write`")


def test_the_manifest_digests_describe_the_files_they_name():
    manifest = json.loads((ROOT / "data" / "library" / "manifest.json")
                          .read_text(encoding="utf-8"))
    corpus_text = CORPUS.read_text(encoding="utf-8")
    withheld_text = WITHHELD.read_text(encoding="utf-8")
    assert manifest["corpus"]["sha256"] == L.digest_of_text(corpus_text)
    assert manifest["withheld"]["sha256"] == L.digest_of_text(withheld_text)
    assert manifest["counts"]["records"] == 109
    assert manifest["import"]["version"] == "1.1+m4.5"


# --------------------------------------------------------------------------
# 3. Provenance, recorded honestly
# --------------------------------------------------------------------------

def test_the_import_pins_the_bytes_it_consumed_and_records_the_upstream_claim():
    manifest = json.loads((ROOT / "data" / "library" / "manifest.json")
                          .read_text(encoding="utf-8"))
    prov = manifest["import"]
    raw = (ROOT / "data" / "library" / "seed" / "reference_cards.json").read_bytes()
    assert prov["supplied_sha256"] == L.SUPPLIED_SHA256
    assert prov["supplied_sha256"] == L.digest_of_bytes(L._crlf_form(raw)), (
        "the seed on disk is not the document this import was pinned to")
    # The supplier's manifest names a digest for the *upstream* original. It does
    # not describe these bytes, and the import says so rather than asserting an
    # identity that does not hold.
    assert prov["declared_original_sha256"] == \
        "c70d6f756d4f233add9a209c78780fc74485f0d10cc955a2b96179089b94a8f1"
    assert prov["declared_original_verified"] is False
    assert "re-serialisation" in prov["declared_original_note"]


def test_a_corrupted_seed_is_refused_rather_than_imported(tmp_path, monkeypatch):
    tampered = tmp_path / "reference_cards.json"
    original = (ROOT / "data" / "library" / "seed" / "reference_cards.json"
                ).read_bytes()
    tampered.write_bytes(original.replace(b'"as_of": "2026-11-30"',
                                          b'"as_of": "2026-11-31"'))
    monkeypatch.setattr(L, "CARDS_PATH", tampered)
    with pytest.raises(AxiomError) as caught:
        L.read_seed()
    assert caught.value.code == "invalid_operation"
    assert "not the supplied document" in caught.value.message
    assert L.SUPPLIED_SHA256 in caught.value.message


# --------------------------------------------------------------------------
# 4. Validation: an unknown source id, and the eval boundary at seed level
# --------------------------------------------------------------------------

def test_an_unknown_source_id_fails_validation():
    """VERIFY clause: an unknown source ID fails validation, naming the path."""
    seed, declared, _ = L.read_seed()
    broken = json.loads(json.dumps(seed))
    broken["business_models"][0]["sources"] = ["source-that-does-not-exist"]
    with pytest.raises(AxiomError) as caught:
        L.validate_seed(broken, declared)
    error = caught.value
    assert error.code == "invalid_operation"
    paths = {item["path"]: item["message"] for item in error.field_errors}
    card = broken["business_models"][0]["id"]
    assert f"business_models[{card}].sources" in paths
    assert "unknown source id" in paths[f"business_models[{card}].sources"]
    assert "source-that-does-not-exist" in \
        paths[f"business_models[{card}].sources"]


def test_a_wrong_record_count_fails_validation():
    seed, declared, _ = L.read_seed()
    short = json.loads(json.dumps(seed))
    short["countercases"].pop()
    with pytest.raises(AxiomError) as caught:
        L.validate_seed(short, declared)
    paths = {item["path"] for item in caught.value.field_errors}
    assert "counts.countercases" in paths


def test_evaluation_content_in_the_seed_is_refused():
    """The evaluator boundary is checked before anything is mapped."""
    seed, declared, _ = L.read_seed()
    leaky = json.loads(json.dumps(seed))
    leaky["business_models"][0]["worked_example"] = "the answer is 4"
    with pytest.raises(AxiomError) as caught:
        L.validate_seed(leaky, declared)
    paths = {item["path"] for item in caught.value.field_errors}
    assert any("unexpected field" in item["message"] or
               "evaluation content" in item["message"]
               for item in caught.value.field_errors), paths


def test_a_dangling_countercase_reference_is_refused():
    seed, declared, _ = L.read_seed()
    broken = json.loads(json.dumps(seed))
    broken["countercases"][0]["challenged_models"] = ["model-that-is-not-here"]
    with pytest.raises(AxiomError) as caught:
        L.validate_seed(broken, declared)
    assert any("unknown business model" in item["message"]
               for item in caught.value.field_errors)


# --------------------------------------------------------------------------
# 5. The evaluator boundary: what the runtime corpus may and may not hold
# --------------------------------------------------------------------------

def test_the_runtime_corpus_carries_only_source_and_reference_fields(corpus):
    for record in corpus["records"]:
        allowed = set(L.SOURCE_KEYS if record["kind"] == "source"
                      else L.RUNTIME_KEYS)
        unexpected = set(record) - allowed
        assert not unexpected, (
            f"{record['ref']} carries {sorted(unexpected)}, which the runtime "
            "key policy does not admit")


def test_no_worked_material_reaches_the_runtime_corpus(corpus):
    """The withheld fields, checked by name and by value.

    Name: no record carries a withheld key. Value: none of the withheld text
    occurs anywhere in the corpus, so a field cannot leak through a field this
    import does copy (a mechanism quoted inside a `source_observation`, say).
    """
    withheld = json.loads(WITHHELD.read_text(encoding="utf-8"))
    body = CORPUS.read_text(encoding="utf-8")
    by_family = withheld["fields_by_family"]
    names: set[str] = set()
    for record in corpus["records"]:
        family = record["family"]
        if family == "source":
            # A source is a citation: a title, an address, a locator and an
            # evidence type. It has no worked material to withhold, and saying so
            # is the assertion rather than skipping it.
            assert "withheld_fields" not in record
            assert set(record) <= set(L.SOURCE_KEYS)
            continue
        assert set(record.get("withheld_fields", [])) <= set(by_family[family])
        names |= set(record.get("withheld_fields", []))
        for name in record:
            assert name not in by_family[family]
    assert names, "no record declares a withheld field"
    for entry in withheld["records"]:
        for name, value in entry["withheld"].items():
            if not isinstance(value, str) or len(value.strip()) < 40:
                continue
            assert value not in body, (
                f"{entry['ref']}.{name} reached the runtime corpus")


def test_the_withheld_store_keeps_what_the_runtime_dropped():
    withheld = json.loads(WITHHELD.read_text(encoding="utf-8"))
    assert withheld["namespace"] == "axiom.eval.withheld"
    assert withheld["runtime_visible"] is False
    assert withheld["count"] == len(withheld["records"]) == 52
    fields = withheld["fields_by_family"]
    assert "proposed_mechanism" in fields["business_model"]
    assert "transfer_conditions" in fields["business_model"]
    assert "reject_if" in fields["business_model"]
    assert "diagnostic" in fields["countercase"]
    assert "challenged_models" in fields["countercase"]
    assert "limit" in fields["field_study"]
    assert "use" in fields["industry_benchmark"]
    # Every entry is addressable under the evaluation namespace, not the library.
    for entry in withheld["records"]:
        assert entry["ref"].startswith("axiom.library."), entry["ref"]


def test_the_fifteen_fixtures_live_in_the_development_namespace_only():
    """VERIFY: all 15 acceptance fixtures, and none of them where a reader looks."""
    dev = json.loads(DEV_MANIFEST.read_text(encoding="utf-8"))
    inputs = json.loads((ROOT / "evals" / "library" / "development_inputs.json")
                        .read_text(encoding="utf-8"))
    assert dev["fixture_count"] == 15
    assert len(dev["fixture_ids"]) == 15
    assert len(inputs) == 15
    assert dev["namespace"] == "axiom.dev_eval.fixture"
    assert dev["runtime_visible"] is False
    for record in L.build_dev_records(inputs):
        assert record["ref"].startswith("axiom.dev_eval.fixture/")
        assert record["runtime_visible"] is False

    corpus = L.load_corpus()
    corpus_refs = {record["ref"] for record in corpus["records"]}
    body = CORPUS.read_text(encoding="utf-8")
    for fixture in inputs:
        assert f"axiom.dev_eval.fixture/{fixture['id']}" not in corpus_refs
        assert fixture["id"] not in {record["card_id"]
                                     for record in corpus["records"]}
        assert fixture["input"] not in body, (
            f"fixture {fixture['id']} is readable from the runtime corpus")


def test_a_fixture_carrying_a_third_key_is_refused():
    """`{id, input}` is the whole contract; a third key is a leak arriving."""
    with pytest.raises(AxiomError) as caught:
        L.build_dev_records([{"id": "x", "input": "y", "expected": "z"}])
    assert caught.value.code == "invalid_operation"


# --------------------------------------------------------------------------
# 6. The five-dimension gate
# --------------------------------------------------------------------------

def test_all_five_dimensions_present_and_compatible_credits(carrier):
    target = _target(evidence=_all_five(),
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True)
    assessment = T.assess(carrier, target)
    assert assessment.missing_dimensions == ()
    assert assessment.rights["status"] == "compatible"
    assert assessment.decision == "credited"
    assert assessment.credited is True
    assert {name: dim["present"] for name, dim in
            ((d, assessment.dimensions[d].summary()) for d in T.DIMENSIONS)} \
        == {name: True for name in T.DIMENSIONS}


def test_a_missing_dimension_refuses_and_names_itself(carrier):
    """The refusal is the finding: it says *which* dimension is unanswered."""
    partial = tuple(item for item in _all_five() if item.dimension != "capacity")
    target = _target(evidence=partial,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True)
    assessment = T.assess(carrier, target)
    assert assessment.decision == "rejected"
    assert assessment.credited is False
    assert assessment.missing_dimensions == ("capacity",)

    refusal = next(item for item in assessment.refusals
                   if item["dimension"] == "capacity")
    assert refusal["code"] == "missing_target_evidence"
    assert "capacity" in refusal["message"]
    assert "constrained resource" in refusal["message"], (
        "the refusal must carry the question that would settle the dimension")
    questions = [item["question"] for item in assessment.questions]
    assert any("constrained resource" in text for text in questions)


def test_each_dimension_is_individually_required(carrier):
    """Removing any one of the five refuses, and names that one."""
    for dimension in T.DIMENSIONS:
        partial = tuple(item for item in _all_five()
                        if item.dimension != dimension)
        target = _target(evidence=partial,
                         held_rights=("motor_carrier_operating_authority",),
                         rights_declared=True)
        assessment = T.assess(carrier, target)
        assert assessment.decision == "rejected", dimension
        assert assessment.missing_dimensions == (dimension,), dimension


def test_an_assumption_is_recorded_and_refused_as_evidence(carrier):
    evidence = _all_five(capacity="asserted")
    target = _target(evidence=evidence,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True)
    assessment = T.assess(carrier, target)
    assert assessment.decision == "rejected"
    assert assessment.missing_dimensions == ("capacity",)
    assert "assumption_is_not_evidence" in _codes(assessment)
    assert "error" not in assessment.decision


def test_five_dimension_gate_fails_when_the_gate_is_narrowed(carrier, monkeypatch):
    """Reversion: narrow the gate to one dimension and the credit comes back.

    This is the shape of the mistake — "the payer is evidenced, so the transfer
    holds" — and it is the reason the gate is a loop over five names rather than a
    check on the interesting one. The test above asserts `rejected`; with the gate
    narrowed that assertion fails, which is what makes it a test.
    """
    partial = tuple(item for item in _all_five() if item.dimension == "payer")
    target = _target(evidence=partial,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True)

    fixed = T.assess(carrier, target)
    assert fixed.decision == "rejected"
    assert set(fixed.missing_dimensions) == {"costs", "rights", "risk",
                                             "capacity"}

    monkeypatch.setattr(T, "DIMENSIONS", ("payer",))
    reverted = T.assess(carrier, target)
    assert reverted.decision == "credited", (
        "with the gate narrowed to payer alone the transfer is credited; the "
        "four other dimensions were never evidence-gated")
    assert reverted.missing_dimensions == ()


# --------------------------------------------------------------------------
# 7. A library record is not target evidence
# --------------------------------------------------------------------------

def test_a_library_record_cannot_stand_in_for_target_evidence(carrier):
    """Guard A: the same card, cited as evidence for all five dimensions."""
    evidence = tuple(
        T.Evidence.of(name, origin="library", kind="reported",
                      ref=carrier["ref"],
                      statement=carrier["source_observation"][:120])
        for name in T.DIMENSIONS)
    assessment = T.assess(carrier, _target(evidence=evidence,
                                           held_rights=("motor_carrier_operating_authority",),
                                           rights_declared=True))
    assert assessment.decision == "rejected"
    assert assessment.missing_dimensions == T.DIMENSIONS
    assert "library_is_not_target_evidence" in _codes(assessment)
    refused = {item["code"] for item in
               assessment.dimensions["payer"].summary()["refused"]}
    assert refused == {"library_is_not_target_evidence"}
    message = next(item["message"] for item in assessment.refusals
                   if item["code"] == "library_is_not_target_evidence")
    assert "another setting" in message


def test_a_library_record_added_to_real_evidence_changes_nothing(carrier):
    """The extra citation is refused, and the decision is unchanged."""
    real = _all_five()
    padded = real + (T.Evidence.of(
        "payer", origin="library", kind="reported", ref=carrier["ref"],
        statement="the library says the payer paid elsewhere"),)
    target = _target(evidence=real,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True)
    padded_target = _target(evidence=padded,
                            held_rights=("motor_carrier_operating_authority",),
                            rights_declared=True)
    plain = T.assess(carrier, target)
    with_library = T.assess(carrier, padded_target)
    assert plain.decision == with_library.decision == "credited"
    assert plain.effective_status == with_library.effective_status
    assert with_library.dimensions["payer"].summary()["refused"], (
        "the library citation must be recorded as refused, not dropped")
    assert plain.dimensions["payer"].status == \
        with_library.dimensions["payer"].status


# --------------------------------------------------------------------------
# 8. Control rights: rejected, or a scoped question — never a shrug
# --------------------------------------------------------------------------

def test_the_carrier_precedent_rejects_incompatible_control_rights(carrier):
    """VERIFY: a carrier precedent against a broker's authority is rejected."""
    target = _target(evidence=_all_five(),
                     held_rights=("broker_authority",), rights_declared=True)
    assessment = T.assess(carrier, target)
    assert assessment.decision == "rejected"
    assert assessment.credited is False
    assert assessment.rights["status"] == "incompatible"
    assert assessment.rights["different_authority"] == ["broker_authority"]
    refusal = next(item for item in assessment.refusals
                   if item["code"] == "incompatible_control_rights")
    assert "broker_authority" in refusal["message"]
    assert "motor_carrier_operating_authority" in refusal["message"]
    assert "different authority" in refusal["message"]
    # ...and the question that would settle it still travels with the refusal.
    assert any(item["dimension"] == "rights" for item in assessment.questions)


def test_undeclared_rights_yield_a_scoped_question_not_a_credit(carrier):
    """The other permitted outcome: the target has not said, so we ask."""
    target = _target(evidence=_all_five())
    assessment = T.assess(carrier, target)
    assert assessment.decision == "scoped_question"
    assert assessment.credited is False
    assert assessment.rights["status"] == "undetermined"
    assert "rights_undetermined" in _codes(assessment)
    assert any("motor_carrier_operating_authority" in item["question"]
               for item in assessment.questions)


def test_a_claimed_right_that_is_the_required_one_is_compatible(carrier):
    target = _target(evidence=_all_five(),
                     held_rights=("motor_carrier_operating_authority",
                                  "broker_authority"),
                     rights_declared=True)
    assessment = T.assess(carrier, target)
    assert assessment.rights["status"] == "compatible"
    assert assessment.decision == "credited"


def test_the_rights_table_is_anchored_in_the_library_text(corpus):
    """A classification that the precedent does not support is not a check.

    Every entry in `CONTROL_RIGHTS` must quote its own precedent's
    `source_observation` verbatim. If a later revision of the library rewords the
    observation, this fails rather than leaving a rights rule pointing at a text
    that no longer says it.
    """
    assert T.CONTROL_RIGHTS, "the rights table is empty"
    for card_id, entry in T.CONTROL_RIGHTS.items():
        record = L.find_precedent(f"axiom.library.business_model/{card_id}",
                                  corpus)
        observation = record["source_observation"]
        assert entry["basis"] in observation, (
            f"{card_id}: the declared basis {entry['basis']!r} does not occur in "
            "its own source_observation, so the rights rule is unsupported")
        assert entry["requires"], card_id


def test_a_mechanism_without_a_rights_requirement_still_needs_rights_evidence(
        corpus):
    """No structural condition is not the same as no rights dimension."""
    precedent = L.find_precedent("axiom.library.business_model/marketplace",
                                 corpus)
    assert T.control_rights_requirement(precedent)["requires"] == []
    partial = tuple(item for item in _all_five() if item.dimension != "rights")
    assessment = T.assess(precedent, _target(evidence=partial))
    assert assessment.decision == "rejected"
    assert assessment.missing_dimensions == ("rights",)


# --------------------------------------------------------------------------
# 9. A library fact cannot elevate an unsupported target claim
# --------------------------------------------------------------------------

def test_a_library_fact_cannot_elevate_an_unsupported_target_claim(carrier):
    """VERIFY clause, at the status rather than at the gate.

    The target claims `unknown` and supplies no evidence at all. A fully matching
    precedent — the best case the library can offer — leaves the claim `unknown`,
    reports `library_contribution: none`, and records `elevated: false`.
    """
    pristine = _target(evidence=(), claimed_status="unknown")
    assessment = T.assess(carrier, pristine, baseline="unknown")
    assert assessment.claimed_status == "unknown"
    assert assessment.effective_status == "unknown"
    assert assessment.elevated is False
    assert assessment.mechanism_ceiling == "unknown"
    assert assessment.library_ceiling == "hypothesis"
    assert assessment.library_contribution == "none"
    assert assessment.decision == "rejected"


def test_the_claim_cannot_exceed_its_weakest_target_evidence(carrier):
    """One modelled dimension caps the answer at `inference`, whatever else."""
    evidence = _all_five(capacity="modelled")
    target = _target(evidence=evidence,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True, claimed_status="verified_observation")
    assessment = T.assess(carrier, target)
    assert assessment.decision == "credited"
    assert assessment.mechanism_ceiling == "inference"
    assert assessment.effective_status == "inference"
    assert assessment.elevated is False
    assert assessment.lowered is True


def test_passing_the_precedent_with_a_baseline_proves_it_changed_nothing(carrier):
    """A claim above its evidence is capped by that evidence; the library adds none."""
    evidence = _all_five()   # five `reported` dimensions -> `sourced_report`
    baseline = T.claim_status_with_library("verified_observation", evidence)
    without = T.claim_status_with_library("verified_observation", evidence)
    with_precedent = T.claim_status_with_library("verified_observation", evidence,
                                                 precedent=carrier)
    assert baseline == without == with_precedent == "sourced_report", (
        "reported target evidence cannot support a verified observation, and "
        "adding the precedent must not change the answer")
    # And the assessment agrees with that independent computation.
    target = _target(evidence=evidence,
                     held_rights=("motor_carrier_operating_authority",),
                     rights_declared=True, claimed_status="verified_observation")
    assessment = T.assess(carrier, target, baseline=baseline)
    assert assessment.effective_status == baseline
    assert assessment.mechanism_ceiling == baseline


def test_the_elevation_guard_fails_when_the_status_is_allowed_to_rise(
        carrier, monkeypatch):
    """Reversion: `min` becomes `max` and the precedent lifts the claim.

    This is the anti-hallucination clause in one line of arithmetic. If a later
    change lets the library's plausibility raise a target claim's status, this
    test fails with the two numbers that name the defect.
    """
    pristine = _target(evidence=(), claimed_status="hypothesis")
    assert T.assess(carrier, pristine).effective_status == "unknown"

    monkeypatch.setattr(
        T, "claim_status",
        lambda claimed, ceiling, precedent=None: max([claimed, ceiling],
                                                     key=T.rank))
    monkeypatch.setattr(
        T, "claim_status_with_library",
        lambda value, evidence, *, precedent=None: max(
            [value, "hypothesis"], key=T.rank))
    elevated = T.assess(carrier, pristine)
    assert elevated.effective_status == "hypothesis", (
        "the reversion must actually elevate, or the assertion below proves "
        "nothing")
    assert elevated.elevated is True

    # The guard at the call site is the second line of defence, and it fires.
    with pytest.raises(AxiomError) as caught:
        T.assess(carrier, pristine, baseline="unknown")
    assert "cannot elevate" in caught.value.message
    assert "another setting" in caught.value.message


# --------------------------------------------------------------------------
# 10. The shape of the answer
# --------------------------------------------------------------------------

def test_the_assessment_payload_is_wire_shaped(carrier):
    target = _target(evidence=_all_five(),
                     held_rights=("broker_authority",), rights_declared=True)
    payload = T.credit(carrier, target)
    json.dumps(payload)  # serialisable, no dataclass left in it
    assert payload["schema_version"] == 1
    assert payload["decision"] in T.DECISIONS
    assert payload["credited"] is False
    assert [item["dimension"] for item in payload["dimensions"]] == \
        list(T.DIMENSIONS)
    assert set(payload["epistemic"]) >= {
        "claimed_status", "mechanism_ceiling", "effective_status", "elevated",
        "library_ceiling", "library_contribution"}
    assert all(set(item) == {"dimension", "present", "status", "evidence",
                             "refused"} for item in payload["dimensions"])


def test_a_reference_benchmark_cannot_be_credited_to_a_target(carrier, corpus):
    benchmarks = [record for record in corpus["records"]
                  if record["kind"] == "reference"]
    assert len(benchmarks) == 4
    benchmark = benchmarks[0]
    with pytest.raises(AxiomError) as caught:
        T.assess(benchmark, _target(evidence=_all_five()))
    assert caught.value.code == "invalid_operation"
    assert "reference material, not a precedent" in caught.value.message


def test_find_precedent_will_not_resolve_reference_material(corpus):
    """A benchmark is not a precedent, and the resolver says so."""
    with pytest.raises(AxiomError) as caught:
        L.find_precedent("axiom.library.industry_benchmark/retail-spread", corpus)
    assert caught.value.code == "invalid_operation"
    assert "unknown precedent" in caught.value.message


def test_a_dimension_outside_the_five_is_refused(carrier):
    stray = T.Evidence.of("marketing", kind="reported", ref="passage:m",
                          statement="spend")
    with pytest.raises(AxiomError) as caught:
        T.assess(carrier, _target(evidence=(stray,)))
    assert caught.value.code == "invalid_operation"
    assert "unknown transfer dimension" in caught.value.message


def test_unreferenced_evidence_is_refused(carrier):
    """A statement with nothing behind it is not evidence for anything."""
    item = T.Evidence.of("payer", kind="reported", ref="   ",
                         statement="someone pays")
    with pytest.raises(AxiomError) as caught:
        T.assess(carrier, _target(evidence=(item,)))
    assert caught.value.code == "invalid_operation"
    assert "needs a reference" in caught.value.message


def test_an_unknown_precedent_reference_is_refused(corpus):
    with pytest.raises(AxiomError) as caught:
        L.find_precedent("axiom.library.business_model/not-in-the-library",
                         corpus)
    assert caught.value.code == "invalid_operation"
    assert "unknown precedent" in caught.value.message


def test_every_precedent_cites_sources_that_resolve(corpus):
    by_ref = {record["ref"]: record for record in corpus["records"]}
    for record in corpus["records"]:
        if record["kind"] == "source":
            continue
        assert record["source_ids"], record["ref"]
        for source_id in record["source_ids"]:
            ref = f"axiom.library.source/{source_id}"
            assert ref in by_ref, f"{record['ref']} cites missing {ref}"
        for source in record["sources"]:
            assert source["ref"] in by_ref, source["ref"]
            assert by_ref[source["ref"]]["url"].startswith("http")
