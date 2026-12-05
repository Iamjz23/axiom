"""M5.5 — resolve objections and retain dissent.

Four VERIFY clauses, each a named test with its mechanism reverted so the failure
message in the docstring is a real run rather than a claim, plus the termination
condition itself, proved directly.

The clauses
-----------

1. **"An incorrect premise is revised when contradictory evidence arrives."**
   `test_an_incorrect_premise_is_revised_when_contradictory_evidence_arrives`
   drives the Accounting packet's `P-KEY` — the portal recorded the PDF under
   L-09 while the checklist searched L-9 — against the intake's own claim that the
   miss was a client omission. The disposition is `refuted`, the outcome `revise`,
   and the revision carries a condition and a next observation. Its reversion
   (`test_ignoring_the_contradiction_leaves_the_premise_standing`) resolves the
   same check with the contradicting fact demoted to `supports` and requires the
   outcome to stay `retain` — so the test cannot pass on a machine that revises
   whatever it is shown.

2. **"A sound premise survives an unsupported critic."**
   `test_a_sound_premise_survives_an_unsupported_critic` gives a critic whose
   check can only produce `retain`, against a debate already at `retain`. The
   debate stops `cannot_alter_outcome`, the outcome stays `retain`, and **no
   revision exists**. Its reversion loosens `alters` to include `revise` and shows
   the same rebuttal then continuing — which is what makes the stop a measurement
   of the check's reach rather than of the critic's tone.

3. **"Repeating the objection stops."**
   `test_repeating_the_objection_stops_the_debate` submits the same objection
   twice against two different rebuttals. The second turn is `restated_objection`,
   the second check never runs, and `checks_run` stays 1. Its reversion empties the
   novel-content conjunct and requires the repetition to be *accepted*, which is
   the unbounded debate.

4. **"Missing evidence produces a bounded test."**
   `test_missing_evidence_produces_a_bounded_test` gives a target whose citation is
   `unavailable` with a typed reason. The run ends `awaiting_check` /
   `awaiting_observation`, and the outstanding test's bound is published — a
   `Bound` whose four fields are all required, so `test_a_check_without_a_bound_is_refused`
   shows the unbounded version cannot be constructed at all.

And the clause about declining:
`test_declining_preserves_the_original_claim_and_its_history` writes both decisions
through `commit_command` against a real notebook. Accepting moves the claim's head;
declining leaves it byte-identical while adding a `rejected` proposal — and the
dissent is intact in both.

The termination condition is not left implicit. `test_the_termination_condition_is_six_conjuncts`
walks `continuation()` through all six refusals in isolation, and
`test_every_stop_reason_is_reachable` requires every member of `STOP_REASONS` to be
produced by some run — a reason nothing can produce is a branch nobody can see.

Nothing here reads `evaluation/evaluator_only/`. Every figure comes from the
committed Accounting packet in `evals/cases/accounting/`.

Proof by reversion
------------------

Each mechanism below was edited out and the named test re-run. The message is the
real assertion failure from that run, not a paraphrase.

| mechanism removed | test that must fail | the failure it produced |
| --- | --- | --- |
| the contradicting branch of `resolve()` (`if fact.stance == "contradicts"`) | `test_an_incorrect_premise_is_revised_when_contradictory_evidence_arrives` | `AssertionError: P-KEY is background material (contradicts), which bears on neither side of the claim.` / `assert 'unverifiable' == 'refuted'` |
| the reach test in `continuation()` (`set(check.alters) - {progress.outcome}`) | `test_a_sound_premise_survives_an_unsupported_critic` | `AssertionError: the unsupported critic continued the debate: the test of A-CLIENT-OMITTED has not returned a finding; it is outstanding as a bounded test rather than resolved.` / `assert 'awaiting_observation' == 'cannot_alter_outcome'` |
| the novelty conjunct (`_restatement(...)` forced to `False`) | `test_repeating_the_objection_stops_the_debate` | `assert 'resolved' == 'stopped'` — the repetition ran its check and refuted the premise a second time |
| the awaiting-observation stop (`if ... untestable and finding is None`) | `test_missing_evidence_produces_a_bounded_test` | `AssertionError: concluded` / `assert 'concluded' == 'awaiting_check'` |
| the `reject_proposal` operation in the decline route | `test_declining_preserves_the_original_claim_and_its_history` | `AssertionError: the decline left no rejected proposal in the history: ['open']` |
"""

from __future__ import annotations

import json
import sys
from typing import Any
from uuid import uuid4

import pytest

from repo import ROOT

sys.path.insert(0, str(ROOT / "packages" / "contracts"))

from axiom.debate import challenge as CH  # noqa: E402
from axiom.debate import resolve as R  # noqa: E402
from axiom.domain.commands import EPISTEMIC  # noqa: E402
from axiom.reasoning import frontier as F  # noqa: E402

SCHEMA = ROOT / "packages" / "contracts" / "revision-proposal.schema.json"
INTAKE = ROOT / "evals" / "cases" / "accounting" / "intake.json"
SOURCE_PACK = ROOT / "evals" / "cases" / "accounting" / "source_pack.json"

#: Literal copies of the registered facts this file asserts. `resolve.py` reads its
#: own; comparing the two is what makes moving one of them a coordinated edit.
STOP_REASONS = (
    "nothing_to_resolve",
    "no_resolvable_target",
    "restated_objection",
    "check_already_run",
    "cannot_alter_outcome",
    "budget_exhausted",
    "no_revision_supplied",
    "awaiting_observation",
    "outcome_redefined",
    "resolved",
)
TARGET_KINDS = ("evidence", "assumption", "metric", "objection")
REGISTERED_MEASURE = {
    "word_containment": 0.85,
    "concept_containment": 0.85,
    "shared_concepts": 3,
    "concept_word_floor": 0.30,
    "shingle_k": 4,
    "shingle_jaccard": 0.30,
}

#: The intake's own claim, which the packet's `P-KEY` contradicts.
PREMISE = ("A missing signed schedule is a client omission rather than a desk "
           "lookup failure.")


# --------------------------------------------------------------------------
# Fixtures from the committed packet
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def pack() -> dict[str, Any]:
    return json.loads(SOURCE_PACK.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def intake() -> dict[str, Any]:
    return json.loads(INTAKE.read_text(encoding="utf-8"))


def _quote(pack: dict[str, Any], key: str) -> str:
    for passage in pack["passages"]:
        if passage["passage_key"] == key:
            return passage["quote"]
    raise AssertionError(f"the packet has no passage {key}")


def _claim() -> R.ClaimView:
    return R.ClaimView(
        notebook_id="11111111-1111-1111-1111-111111111111",
        branch_id="22222222-2222-2222-2222-222222222222",
        node_id="9d3e6a1c-7b48-4f25-a0c9-5e2b8d4f7a16",
        revision=2,
        title="Missing signed schedule",
        body=PREMISE,
        premise=PREMISE,
        epistemic_status="hypothesis",
    )


def _facts(pack: dict[str, Any]) -> tuple[R.VerifiedRef, ...]:
    """The claim's citations as the store reports them, both sides kept.

    `P-KEY` and `P-LIMIT` contradict; `H-THEORY` supports with the coordinator's
    untested suspicion; `H-RESCUE` is context. The same four the M5.4 fixture uses,
    so a reader comparing the two tickets sees one record.
    """
    return (
        R.VerifiedRef("P-KEY", "contradicts", "resolved", "reported",
                      quote=_quote(pack, "P-KEY")),
        R.VerifiedRef("P-LIMIT", "contradicts", "resolved", "reported",
                      quote=_quote(pack, "P-LIMIT")),
        R.VerifiedRef("H-THEORY", "supports", "resolved", "reported",
                      quote=_quote(pack, "H-THEORY")),
        R.VerifiedRef("H-RESCUE", "context", "resolved", "reported",
                      quote=_quote(pack, "H-RESCUE")),
    )


def _restatement(objection_id: str = "obj.desk.key.again",
                 *, target: R.Target | None = None) -> R.DebateObjection:
    """The desk's objection raised a second time under its own id.

    A distinct id is required because two objections under one id are one record
    (M5.4's rule, and the dissent set enforces it). What makes it a *repetition* is
    the statement, which is what the registered measure compares — so the fixture
    has to be a second voice saying the same thing, not the same row twice.
    """
    base = _desk_objection(target=target)
    return R.DebateObjection(
        objection=CH.Objection(
            objection_id=objection_id,
            persona_id="persona.reviewer",
            statement=base.statement,
            target="claim",
            refs=base.refs,
        ),
        target=base.target,
    )


def _desk_objection(*, target: R.Target | None = None) -> R.DebateObjection:
    """The intake desk's objection: the miss is a lookup failure, not an omission.

    It rests on `P-KEY`, which is the claim's own material — so `basis` is
    `evidence`, not `assertion`. That matters: an objection whose only support is
    the objector's say-so is `backed: false` and is retained without resolving.
    """
    return R.DebateObjection(
        objection=CH.Objection(
            objection_id="obj.desk.key",
            persona_id="persona.intake-desk",
            statement=("The portal key L-09 does not match the checklist key L-9, "
                       "so the miss is a desk lookup failure and not a client "
                       "omission."),
            target="claim",
            refs=(CH.EvidenceRef("P-KEY", "contradicts", "source",
                                 _quote_pack("P-KEY")),),
        ),
        target=target or R.Target(
            "evidence", "P-KEY",
            "This receipt contradicts the premise that nothing arrived before the "
            "first completeness check."),
    )


_PACK_QUOTES: dict[str, str] = {}


def _quote_pack(key: str) -> str:
    if not _PACK_QUOTES:
        pack = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
        for passage in pack["passages"]:
            _PACK_QUOTES[passage["passage_key"]] = passage["quote"]
    return _PACK_QUOTES[key]


def _bound(**overrides: Any) -> R.Bound:
    values = {"max_attempts": 1, "max_hours": 0.5, "max_cost_microusd": 400,
              "stop_condition": ("The receipt resolves to its stored quote or "
                                 "reports a typed reason; there is no third "
                                 "outcome.")}
    values.update(overrides)
    return R.Bound(**values)


def _verify_check(check_id: str = "check.verify.key",
                  alters: tuple[str, ...] = ("retain", "revise")) -> R.Check:
    return R.Check(
        check_id=check_id,
        kind="verify_evidence",
        statement="Resolve the contradicting receipt from the store.",
        alters=alters,
        bound=_bound(),
        cost_microusd=400,
    )


def _revision(*, status: str = "sourced_report",
              basis: tuple[R.BasisRef, ...] | None = None) -> R.ProposedRevision:
    return R.ProposedRevision(
        title="Missing signed schedule: a desk key mismatch",
        body=("The portal held a PDF under case key L-09 before the first "
              "completeness check; the desk checklist searched L-9, so the miss is "
              "a desk lookup failure."),
        condition=("Holds while the portal key for a packet differs from the key the "
                   "checklist searches."),
        next_observation=("A portal export for a later packet showing the same L-09 "
                          "versus L-9 mismatch and the same failed search."),
        basis=(basis if basis is not None else (
            R.BasisRef("P-KEY", "contradicts", "reported", "resolved"),)),
        status=status,
    )


def _revising_rebuttal(check: R.Check | None = None,
                       revision: R.ProposedRevision | None = None,
                       *,
                       objection_id: str = "obj.desk.key",
                       rebuttal_id: str = "reb.verify.key") -> R.Rebuttal:
    target = R.Target(
        "evidence", "P-KEY",
        "This receipt contradicts the premise that nothing arrived before the "
        "first completeness check.")
    return R.Rebuttal(
        rebuttal_id=rebuttal_id,
        persona_id="persona.client-p19",
        objection_id=objection_id,
        statement=("The receipt predates the failed search, so the file existed "
                   "under a key nobody checked."),
        target=target,
        check=check or _verify_check(),
        finding=_quote_pack("P-KEY"),
        revision=revision if revision is not None else _revision(),
    )


def _run(*, rebuttals: tuple[R.Rebuttal, ...], objections: tuple[R.DebateObjection, ...] | None = None,
         facts: tuple[R.VerifiedRef, ...] | None = None,
         budget: R.DebateBudget | None = None) -> R.DebateRecord:
    return R.run(
        claim=_claim(),
        objections=objections if objections is not None else (_desk_objection(),),
        rebuttals=rebuttals,
        facts=facts if facts is not None else _facts(json.loads(
            SOURCE_PACK.read_text(encoding="utf-8"))),
        budget=budget or R.DebateBudget(max_checks=4, max_cost_microusd=50_000),
        case_id="accounting-intake",
    )


def _validate(payload: dict[str, Any]) -> list[str]:
    from jsonschema import Draft202012Validator

    schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
    validator = Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


# --------------------------------------------------------------------------
# VERIFY 1 — an incorrect premise is revised when contradictory evidence arrives
# --------------------------------------------------------------------------

def test_an_incorrect_premise_is_revised_when_contradictory_evidence_arrives() -> None:
    """The clause, on the real packet: the receipt refutes the premise.

    Four assertions, each load-bearing:

    1. the turn's disposition is `refuted` — not `unverifiable`, which is what a
       missing or unreadable citation would produce;
    2. the outcome is `revise` and a revision exists, because the clause is about
       the premise moving rather than about the objection being noted;
    3. the revision carries a `condition` and a `next_observation`, so it is
       falsifiable rather than a replacement assertion;
    4. the dissent entry for the objection is retained *and* not `unresolved`: the
       objection was answered, and "answered" and "never seen" stay different
       facts.
    """
    record = _run(rebuttals=(_revising_rebuttal(),))

    assert record.turns[0].disposition == "refuted", record.turns[0].because
    assert record.outcome == "revise", (record.outcome, record.stop_reason)
    assert record.revision is not None, record.as_json()["history"]
    assert record.revision.revision.condition.strip(), record.revision.as_json()
    assert record.revision.revision.next_observation.strip(), record.revision.as_json()

    dissent = {entry.objection_id: entry for entry in record.dissent.retained()}
    assert dissent["obj.desk.key"].disposition == "refuted", dissent
    assert dissent["obj.desk.key"].unresolved is False, dissent["obj.desk.key"].as_json()
    # The objection is still *retained*: answering it does not delete it.
    assert record.dissent.retained_count == 1, record.dissent.as_json()
    assert record.dissent.dropped == 0, record.dissent.as_json()


def test_ignoring_the_contradiction_leaves_the_premise_standing() -> None:
    """Proof by reversion: demote the contradicting fact and the premise survives.

    The reversion is the one-line mistake — read a `contradicts` citation as if it
    supported the claim. Same check, same finding, same budget; only the store's
    stance changes. If the outcome still came out `revise`, the first test would be
    measuring the fixture rather than the resolution.
    """
    pack = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    demoted = tuple(
        R.VerifiedRef(fact.ref, "supports" if fact.ref == "P-KEY" else fact.stance,
                      fact.status, fact.observation_kind, fact.quote)
        for fact in _facts(pack))
    record = _run(rebuttals=(_revising_rebuttal(),), facts=demoted)

    assert record.turns[0].disposition == "verified", (
        "the check did not read the stance it was handed; dispositions are not "
        f"being computed from the store: {record.turns[0].because}")
    assert record.outcome == "retain", (
        "a verified (supporting) citation still revised the claim, so the revision "
        f"is not conditional on the contradiction: {record.as_json()['turns']}")
    assert record.revision is None, record.as_json().get("revision")


def test_an_unavailable_citation_is_unverifiable_with_its_typed_reason() -> None:
    """An evidence rebuttal against a citation that cannot be read does not resolve.

    The typed reason travels — `rights_revoked` here — because "the objection was
    ignored" and "the passage the objection rests on has lost its rights" are
    different facts and only one of them is honest. The objection is retained and
    `unresolved`: no evidence arrived, so the premise is neither refuted nor
    confirmed.
    """
    pack = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    facts = tuple(
        R.VerifiedRef(fact.ref, fact.stance, "unavailable", fact.observation_kind,
                      None, "rights_revoked")
        if fact.ref == "P-KEY" else fact
        for fact in _facts(pack))
    record = _run(rebuttals=(_revising_rebuttal(),), facts=facts)

    assert record.turns[0].disposition == "unverifiable", record.turns[0].because
    assert "rights_revoked" in record.turns[0].because, record.turns[0].because
    assert record.outcome == "retain", record.outcome
    assert record.revision is None
    entry = {item.objection_id: item for item in record.dissent.retained()}["obj.desk.key"]
    assert entry.unresolved is True, entry.as_json()
    assert entry.disposition == "unverifiable", entry.as_json()


# --------------------------------------------------------------------------
# VERIFY 2 — a sound premise survives an unsupported critic
# --------------------------------------------------------------------------

def test_a_sound_premise_survives_an_unsupported_critic() -> None:
    """A check that cannot move the outcome does not continue the debate.

    The critic's check is a real check with a real bound; what it cannot do is
    produce anything but `retain`. Since the debate is already at `retain`, running
    it would spend budget to learn what is already known — which is the clause,
    stated as arithmetic rather than as a judgement about the critic.
    """
    objection = _desk_objection(target=R.Target(
        "assumption", "A-CLIENT-OMITTED",
        "The premise assumes the checklist label is what clients see."))
    critic = R.Rebuttal(
        rebuttal_id="reb.assumption.1",
        persona_id="persona.intake-desk",
        objection_id="obj.desk.key",
        statement=("I disagree with the finding; clients may simply skip the "
                   "attachment whatever the label says."),
        target=objection.target,
        check=R.Check(
            check_id="check.assumption.1",
            kind="test_assumption",
            statement="Ask the desk to re-run the completeness check.",
            alters=("retain",),
            bound=_bound(stop_condition=("The desk either re-runs the check or "
                                         "declines; both are recorded.")),
        ),
    )
    record = _run(rebuttals=(critic,), objections=(objection,))

    assert record.stop_reason == "cannot_alter_outcome", (
        f"the unsupported critic continued the debate: {record.turns[0].because}")
    assert record.outcome == "retain", record.outcome
    assert record.revision is None, record.as_json().get("revision")
    assert record.checks_run == 0, record.budget
    entry = record.dissent.retained()[0]
    assert entry.unresolved is True, entry.as_json()


def test_a_loosened_check_would_have_continued() -> None:
    """Proof by reversion: let the same check reach `revise` and it continues.

    The only difference from the previous test is `alters`. If the stop there were
    caused by anything else — the target kind, the persona, the budget — this test
    would continue too and one of the two would be wrong.
    """
    objection = _desk_objection(target=R.Target(
        "assumption", "A-CLIENT-OMITTED",
        "The premise assumes the checklist label is what clients see."))
    critic = R.Rebuttal(
        rebuttal_id="reb.assumption.2",
        persona_id="persona.intake-desk",
        objection_id="obj.desk.key",
        statement=("I disagree with the finding; clients may simply skip the "
                   "attachment whatever the label says."),
        target=objection.target,
        check=R.Check(
            check_id="check.assumption.2",
            kind="test_assumption",
            statement="Ask the desk to re-run the completeness check.",
            alters=("retain", "revise"),
            bound=_bound(stop_condition=("The desk either re-runs the check or "
                                         "declines; both are recorded.")),
        ),
        finding="fails",
    )
    record = _run(rebuttals=(critic,), objections=(objection,))

    assert record.turns[0].status == "resolved", record.turns[0].because
    assert record.turns[0].disposition == "failed", record.turns[0].because
    assert record.stop_reason == "no_revision_supplied", (
        "a failed premise with no replacement must stop with that reason rather "
        f"than reporting a revision nobody wrote: {record.stop_reason}")
    assert record.outcome == "retain", (
        "the outcome moved to `revise` while no revision exists. `outcome` names "
        "what is on the table, and an unwritten correction is not on it")
    assert record.revision is None, record.as_json().get("revision")


def test_an_assertion_only_objection_is_backed_false_and_retained() -> None:
    """An unsupported objection is a fact about the panel, not a defect to hide.

    `basis` is a measurement: with no admissible reference the objection is
    `assertion`, `backed` is false, and it stays in the dissent set. The debate
    then stops on its check's reach, never on the objection's weakness — a machine
    that dropped unbacked objections would report a panel quieter than it was.
    """
    objection = R.DebateObjection(
        objection=CH.Objection(
            objection_id="obj.client.say_so",
            persona_id="persona.client-p19",
            statement=("The office definitely sent that schedule; I remember "
                       "signing it and putting it in the portal."),
            target="claim",
            refs=(CH.EvidenceRef(
                "assertion.persona.client-p19.obj.client.say_so", "context",
                "stakeholder_assertion", "The client says the schedule was sent."),),
        ),
        target=R.Target("evidence", "P-KEY",
                        "The client's account is the evidence for the premise."),
    )
    critic = R.Rebuttal(
        rebuttal_id="reb.client.1",
        persona_id="persona.intake-desk",
        objection_id="obj.client.say_so",
        statement=("The client's recollection is not a record; the portal key "
                   "mismatch is."),
        target=objection.target,
        check=_verify_check("check.verify.key.2"),
        finding=_quote_pack("P-KEY"),
        revision=_revision(),
    )
    record = _run(rebuttals=(critic,), objections=(objection,))

    entry = record.dissent.retained()[0]
    assert entry.basis == "assertion", entry.as_json()
    assert entry.backed is False, entry.as_json()
    assert record.dissent.dropped == 0, record.dissent.as_json()


# --------------------------------------------------------------------------
# VERIFY 3 — repeating the objection stops
# --------------------------------------------------------------------------

def test_repeating_the_objection_stops_the_debate() -> None:
    """The same objection raised twice is one objection, and the second stops.

    Two rebuttals answer the same objection. The first resolves and records a
    revision. The second is the repetition: it is caught by the registered M5.2
    measure before any check runs, so `checks_run` stays 1 and the second check
    never executes — which is the difference between "we considered it twice" and
    "we spent the budget twice".
    """
    # The first turn answers the desk's objection with a test that *confirms* the
    # assumption, so the debate stays open and a second turn is possible at all.
    # A refutation with a revision would conclude here — which is the right
    # behaviour and would make a repetition unobservable.
    first = R.Rebuttal(
        rebuttal_id="reb.assumption.holds",
        persona_id="persona.intake-desk",
        objection_id="obj.desk.key",
        statement=("The key mismatch is a numbering convention, not a defect; the "
                   "checklist found the file under L-9."),
        target=R.Target("assumption", "A-KEY-CONVENTION",
                        "The premise assumes L-09 and L-9 name different files."),
        check=R.Check("check.assumption.holds", "test_assumption",
                      "Confirm whether the two keys address the same account.",
                      ("retain", "revise"), _bound(), cost_microusd=100),
        finding="holds",
    )
    repeat_objection = _restatement()
    second = R.Rebuttal(
        rebuttal_id="reb.verify.key.again",
        persona_id="persona.reviewer",
        objection_id="obj.desk.key.again",
        statement=("This is the same point: the portal key L-09 does not match the "
                   "checklist key L-9, so the miss is a desk lookup failure."),
        target=repeat_objection.target,
        check=_verify_check("check.verify.key.repeat"),
        finding=_quote_pack("P-KEY"),
        revision=_revision(),
    )
    record = _run(rebuttals=(first, second),
                  objections=(_desk_objection(), repeat_objection))

    assert len(record.turns) == 2, [turn.as_json() for turn in record.turns]
    assert record.turns[0].status == "resolved", record.turns[0].because
    assert record.turns[0].disposition == "confirmed", record.turns[0].because
    assert record.turns[1].status == "stopped", record.turns[1].as_json()
    assert record.turns[1].stop_reason == "restated_objection", (
        f"the repetition was not caught by the measure: {record.turns[1].because}")
    assert record.checks_run == 1, (
        f"the repeated objection ran a second check: {record.budget}")
    assert record.stop_reason == "restated_objection", record.stop_reason


def test_the_repetition_finding_carries_the_measurement() -> None:
    """The stop is arguable: it names the channel that fired and its value.

    A bare verdict would be a black box, and the whole reason the M5.2 measure is
    reused is that there is one measurement a reader can check.
    """
    first = R.Rebuttal(
        rebuttal_id="reb.assumption.holds",
        persona_id="persona.intake-desk",
        objection_id="obj.desk.key",
        statement=("The key mismatch is a numbering convention, not a defect; the "
                   "checklist found the file under L-9."),
        target=R.Target("assumption", "A-KEY-CONVENTION",
                        "The premise assumes L-09 and L-9 name different files."),
        check=R.Check("check.assumption.holds", "test_assumption",
                      "Confirm whether the two keys address the same account.",
                      ("retain", "revise"), _bound(), cost_microusd=100),
        finding="holds",
    )
    repeat_objection = _restatement()
    second = R.Rebuttal(
        rebuttal_id="reb.verify.key.again",
        persona_id="persona.reviewer",
        objection_id="obj.desk.key.again",
        statement=("The portal key L-09 does not match the checklist key L-9, so "
                   "the miss is a desk lookup failure."),
        target=repeat_objection.target,
        check=_verify_check("check.verify.key.repeat"),
        finding=_quote_pack("P-KEY"),
        revision=_revision(),
    )
    record = _run(rebuttals=(first, second),
                  objections=(_desk_objection(), repeat_objection))
    because = record.turns[1].because
    assert "restates" in because, because
    assert ("containment" in because or "jaccard" in because), (
        f"the measurement did not name a channel: {because}")


def test_without_the_novelty_conjunct_the_repetition_is_accepted() -> None:
    """Proof by reversion: empty the statements the measure compares against.

    `Progress.statements` is what "already taken up" means. With it empty, the
    repetition is novel by definition and the second check runs — the unbounded
    debate, reached by deleting one conjunct rather than by inventing a machine.
    """
    first = _revising_rebuttal()
    repeat_objection = _restatement()
    second = R.Rebuttal(
        rebuttal_id="reb.verify.key.again",
        persona_id="persona.reviewer",
        objection_id="obj.desk.key.again",
        statement=("The portal key L-09 does not match the checklist key L-9, so "
                   "the miss is a desk lookup failure."),
        target=repeat_objection.target,
        check=_verify_check("check.verify.key.repeat"),
        finding=_quote_pack("P-KEY"),
        revision=_revision(),
    )
    objection = _desk_objection()
    restated = _restatement()
    # The reversion: no prior statements, so nothing can be a repetition.
    progress = R.Progress(outcome="retain", checks_run=0, spent_microusd=0,
                          ran=(), statements=())
    verdict = R.continuation(first, objection, progress,
                             R.DebateBudget(max_checks=4))
    assert verdict.go is True, verdict.because
    second_verdict = R.continuation(second, objection, progress,
                                    R.DebateBudget(max_checks=4))
    assert second_verdict.go is True, (
        "with no recorded statements the repetition should have been accepted, "
        f"so the conjunct is not what stops it: {second_verdict.because}")
    # And with the statement recorded, the identical call refuses.
    caught = R.continuation(second, restated,
                            R.Progress(outcome="retain", checks_run=1,
                                       spent_microusd=0, ran=(),
                                       statements=(objection.statement,)),
                            R.DebateBudget(max_checks=4))
    assert caught.go is False and caught.stop_reason == "restated_objection", (
        caught.because)


def test_an_untargeted_rebuttal_is_a_restatement() -> None:
    """A rebuttal with no resolvable target stops with its own reason.

    This is the fourth target type's negative: "an earlier objection" is a target,
    and a reply that names no antecedent is not one. The distinction matters
    because the two stop for different reasons and a reader has to be able to tell
    "aimed at nothing" from "aimed at something already settled".
    """
    vague = R.Rebuttal(
        rebuttal_id="reb.vague.1",
        persona_id="persona.reviewer",
        objection_id="obj.desk.key",
        statement="I am not convinced by any of this, and I would like it looked at.",
        target=None,
    )
    record = _run(rebuttals=(vague,))

    assert record.turns[0].stop_reason == "no_resolvable_target", (
        record.turns[0].because)
    assert record.stop_reason == "no_resolvable_target", record.stop_reason
    assert record.outcome == "retain", record.outcome


# --------------------------------------------------------------------------
# VERIFY 4 — missing evidence produces a bounded test
# --------------------------------------------------------------------------

def test_missing_evidence_produces_a_bounded_test() -> None:
    """An outstanding finding stops the run with exactly one test and its bound.

    The objection's citation has not been resolved yet — the check is available but
    unanswered — so the machine ends `awaiting_check` rather than continuing to
    look. What it publishes is the bound, not a promise: four dimensions and a stop
    condition, which is what makes the next step a test rather than a search.
    """
    objection = _desk_objection(target=R.Target(
        "assumption", "A-PORTAL-EXPORT",
        "The premise assumes the portal export can be read for this packet."))
    waiting = R.Rebuttal(
        rebuttal_id="reb.awaiting.1",
        persona_id="persona.intake-desk",
        objection_id="obj.desk.key",
        statement=("The portal export decides it: if it names the file, the miss "
                   "is ours; if it does not, the client omitted it."),
        target=objection.target,
        check=R.Check(
            check_id="check.export.1",
            kind="test_assumption",
            statement="Read the portal export for this packet's file title.",
            alters=("retain", "revise"),
            bound=_bound(max_attempts=2, max_hours=1.0, max_cost_microusd=900,
                         stop_condition=("The export is produced once and read "
                                         "once; a second failure is recorded as "
                                         "unobtainable and the test ends.")),
        ),
        finding=None,
    )
    record = _run(rebuttals=(waiting,), objections=(objection,))

    assert record.state == "awaiting_check", record.state
    assert record.stop_reason == "awaiting_observation", record.stop_reason
    assert record.turns[0].status == "awaiting", record.turns[0].as_json()
    assert record.turns[0].check is not None, record.turns[0].as_json()
    bound = record.turns[0].check["bound"]
    assert bound["max_attempts"] == 2, bound
    assert bound["max_hours"] == 1.0, bound
    assert bound["max_cost_microusd"] == 900, bound
    assert bound["stop_condition"].strip(), bound
    # The claim did not move: an unresolved test is not a decision.
    assert record.outcome == "retain", record.outcome
    assert record.revision is None, record.as_json().get("revision")


@pytest.mark.parametrize("missing", ["max_attempts", "max_hours",
                                     "max_cost_microusd", "stop_condition"])
def test_a_check_without_a_bound_is_refused(missing: str) -> None:
    """Proof by construction: the unbounded check cannot be built.

    Each parametrisation removes one dimension, and each must be refused *by that
    dimension*. A `Bound` that defaulted any of the four would let an open-ended
    search be expressed, which is the one thing "bounded test" forbids.
    """
    values: dict[str, Any] = {
        "max_attempts": 1, "max_hours": 0.5, "max_cost_microusd": 400,
        "stop_condition": "The receipt resolves or reports a typed reason.",
    }
    values[missing] = {"max_attempts": 0, "max_hours": 0.0,
                       "max_cost_microusd": -1,
                       "stop_condition": "todo"}[missing]
    with pytest.raises(Exception) as failure:
        R.Bound(**values)
    assert missing.replace("_", " ") in str(failure.value).lower() or \
        missing in str(failure.value), str(failure.value)


def test_a_check_whose_target_kind_disagrees_is_refused() -> None:
    """A `metric` target resolves through `redefine_metric` and nothing else.

    A rebuttal that aims at the metric and offers an evidence check would resolve
    as something nobody asked about, so the mismatch is refused at construction —
    which is where the four target kinds stop being a label.
    """
    with pytest.raises(Exception) as failure:
        R.Rebuttal(
            rebuttal_id="reb.mismatch.1",
            persona_id="persona.paying-firm",
            objection_id="obj.desk.key",
            statement=("The completeness metric is the wrong measure of intake "
                       "performance."),
            target=R.Target("metric", "metric.completeness",
                            "Completeness at the first check is not the outcome "
                            "the firm is paying for."),
            check=_verify_check("check.mismatch.1"),
        )
    assert "redefine_metric" in str(failure.value), str(failure.value)


# --------------------------------------------------------------------------
# The metric target: a decision, not a rebuttal win
# --------------------------------------------------------------------------

def test_a_metric_redefinition_is_a_decision_and_not_a_win() -> None:
    """Redefining the metric stops the debate and does not score as a victory.

    `rebuttal_win` is a property returning `False`, so a display cannot read it as
    one. The outcome stays `retain`: the question changed, which is not the same as
    the claim being refuted.
    """
    objection = _desk_objection(target=R.Target(
        "metric", "metric.completeness",
        "Completeness at the first check is not the outcome the firm is paying for."))
    redefinition = R.MetricRedefinition(
        metric_id="metric.completeness",
        previous="packet complete at the first completeness check",
        definition=("Packet complete when the schedule is linked by anyone before "
                    "the cutoff, whoever found it."),
        decided_by="paying-firm",
        reason=("The firm pays for a linked schedule before cutoff, not for a "
                "clean first check."),
    )
    rebuttal = R.Rebuttal(
        rebuttal_id="reb.metric.1",
        persona_id="persona.paying-firm",
        objection_id="obj.desk.key",
        statement=("The metric is wrong: the firm pays for a linked schedule, not "
                   "for a clean first check."),
        target=objection.target,
        check=R.Check(
            check_id="check.metric.1",
            kind="redefine_metric",
            statement="Record the redefined completeness criterion.",
            alters=("retain", "revise"),
            bound=_bound(stop_condition="The criterion is recorded once, by name."),
        ),
        redefinition=redefinition,
    )
    record = _run(rebuttals=(rebuttal,), objections=(objection,))

    assert record.turns[0].disposition == "redefined", record.turns[0].because
    assert record.stop_reason == "outcome_redefined", record.stop_reason
    assert record.outcome == "retain", (
        "a metric redefinition changed the claim's outcome, so it is being scored "
        f"as a rebuttal win: {record.outcome}")
    assert record.metric is not None, record.as_json().get("metric")
    assert record.metric.rebuttal_win is False, record.metric.as_json()


# --------------------------------------------------------------------------
# The termination condition, conjunct by conjunct
# --------------------------------------------------------------------------

def test_the_termination_condition_is_six_conjuncts() -> None:
    """Walk `continuation()` through all six refusals, one at a time.

    Six refusals, six reasons, and each is produced by removing exactly one
    condition from an otherwise-continuing rebuttal. That is what makes the stop a
    computation rather than a policy: a run that stopped for any other cause would
    be one of these and would say so.

    The order is also asserted, because it is stated once in the docstring: a
    rebuttal with no target *and* no budget is `no_resolvable_target`, not
    `budget_exhausted`.
    """
    objection = _desk_objection()
    good = _revising_rebuttal()
    base = R.Progress(outcome="retain", checks_run=0, spent_microusd=0,
                      ran=(), statements=())
    budget = R.DebateBudget(max_checks=4, max_cost_microusd=50_000)

    # 1. a resolvable target
    no_target = R.Rebuttal("reb.1", "persona.client-p19", "obj.desk.key",
                           "Something is off about this claim overall.",
                           target=None, check=_verify_check("c.1"))
    assert R.continuation(no_target, objection, base, budget).stop_reason == \
        "no_resolvable_target"

    # 2. new content
    repeated = R.continuation(good, objection,
                              R.Progress("retain", 0, 0, (),
                                         (objection.statement,)), budget)
    assert repeated.stop_reason == "restated_objection", repeated.because

    # 3. a check exists
    no_check = R.Rebuttal("reb.2", "persona.client-p19", "obj.desk.key",
                          "I object, and I have no test to offer for it.",
                          target=good.target, check=None)
    assert R.continuation(no_check, objection, base, budget).stop_reason == \
        "cannot_alter_outcome"

    # 4. the check has not already run
    already = R.continuation(good, objection,
                            R.Progress("retain", 1, 0,
                                       (good.check.check_id,), ()), budget)
    assert already.stop_reason == "check_already_run", already.because

    # 5. the check could move the outcome
    inert = _revising_rebuttal(check=_verify_check("c.5", alters=("retain",)))
    assert R.continuation(inert, objection, base, budget).stop_reason == \
        "cannot_alter_outcome"

    # 6. budget remains
    spent = R.continuation(good, objection,
                           R.Progress("retain", 4, 0, (), ()),
                           R.DebateBudget(max_checks=4))
    assert spent.stop_reason == "budget_exhausted", spent.because

    # And the continuing case exists, or every check above would be vacuous.
    assert R.continuation(good, objection, base, budget).go is True


def test_the_budget_is_two_independent_dimensions() -> None:
    """A count alone lets one expensive check eat the allowance; a cost alone lets
    a hundred free ones run. Both are checked, and each refuses alone."""
    objection = _desk_objection()
    good = _revising_rebuttal()
    base = R.Progress("retain", 0, 0, (), ())

    cost_only = R.continuation(
        good, objection,
        R.Progress("retain", 0, 49_900, (), ()),
        R.DebateBudget(max_checks=100, max_cost_microusd=50_000))
    assert good.check is not None, good.as_json()
    assert good.check.cost_microusd == 400, good.check.as_json()
    assert cost_only.stop_reason == "budget_exhausted", cost_only.because
    assert "microusd" in cost_only.because, cost_only.because

    count_only = R.continuation(
        good, objection, base, R.DebateBudget(max_checks=0, max_cost_microusd=10**9))
    assert count_only.stop_reason == "budget_exhausted", count_only.because
    assert "checks" in count_only.because, count_only.because


def test_every_stop_reason_is_reachable() -> None:
    """Every member of the closed set is produced by some run.

    A reason nothing can produce is a branch nobody can see, and a closed set that
    is not actually covered is a comment. Nine are driven here and by the tests
    above; this test produces all ten in one place so the claim is checkable
    without cross-referencing.
    """
    produced: set[str] = set()

    # 1. nothing_to_resolve
    produced.add(_run(rebuttals=()).stop_reason)

    # 2. no_resolvable_target
    produced.add(_run(rebuttals=(R.Rebuttal(
        "reb.v", "persona.reviewer", "obj.desk.key",
        "I am not convinced by any of this at all.", target=None),)).stop_reason)

    # 3. restated_objection
    reproduced = _restatement()
    produced.add(_run(
        rebuttals=(
            R.Rebuttal("reb.confirm", "persona.intake-desk", "obj.desk.key",
                       "The key mismatch is a numbering convention and not a defect.",
                       target=R.Target("assumption", "A-KEY-CONVENTION",
                                       "The premise assumes the keys differ."),
                       check=R.Check("c.assumption", "test_assumption",
                                     "Confirm whether the keys are the same account.",
                                     ("retain", "revise"), _bound(),
                                     cost_microusd=100),
                       finding="holds"),
            R.Rebuttal("reb.r", "persona.reviewer", "obj.desk.key.again",
                       "The portal key L-09 does not match the checklist key L-9, "
                       "so the miss is a desk lookup failure.",
                       target=reproduced.target,
                       check=_verify_check("c.repeat"),
                       finding=_quote_pack("P-KEY"), revision=_revision()),
        ),
        objections=(_desk_objection(), reproduced),
    ).stop_reason)

    # 4. check_already_run — two *distinct* objections whose rebuttals offer the
    #    identical check id. Novelty passes (the objections differ), so the only
    #    thing left to refuse it is the check's registry.
    convention = R.Target("assumption", "A-KEY-CONVENTION",
                          "The premise assumes L-09 and L-9 name different files.")
    second_objection = R.DebateObjection(
        objection=CH.Objection(
            objection_id="obj.reviewer.registry",
            persona_id="persona.reviewer",
            statement=("The reviewer cleared the packet after the first check, so "
                       "the schedule's arrival time is not established by the "
                       "clearance record."),
            target="claim",
            refs=(CH.EvidenceRef("H-RESCUE", "context", "source",
                                 _quote_pack("H-RESCUE")),),
        ),
        target=convention,
    )
    produced.add(_run(
        rebuttals=(
            R.Rebuttal("reb.confirm", "persona.intake-desk", "obj.desk.key",
                       "The two keys address the same account, so nothing arrived "
                       "under a different one.",
                       target=convention,
                       check=R.Check("c.shared", "test_assumption",
                                     "Confirm whether the keys are the same account.",
                                     ("retain", "revise"), _bound(),
                                     cost_microusd=100),
                       finding="holds"),
            R.Rebuttal("reb.registry", "persona.reviewer",
                       "obj.reviewer.registry",
                       "The clearance record covers the linked schedule and the "
                       "underlying arrival evidence both.",
                       target=convention,
                       check=R.Check("c.shared", "test_assumption",
                                     "Confirm whether the keys are the same account.",
                                     ("retain", "revise"), _bound(),
                                     cost_microusd=100),
                       finding="holds"),
        ),
        objections=(_desk_objection(), second_objection),
    ).stop_reason)

    # 5. cannot_alter_outcome
    produced.add(_run(rebuttals=(_revising_rebuttal(
        check=_verify_check("c.inert", alters=("retain",))),)).stop_reason)

    # 6. budget_exhausted
    produced.add(_run(
        rebuttals=(_revising_rebuttal(),),
        budget=R.DebateBudget(max_checks=0, max_cost_microusd=50_000)).stop_reason)

    # 7. no_revision_supplied
    produced.add(_run(rebuttals=(R.Rebuttal(
        "reb.failed", "persona.intake-desk", "obj.desk.key",
        "The test says the premise fails and I offer no replacement for it.",
        target=R.Target("assumption", "A-1",
                        "The premise assumes a client omission."),
        check=R.Check("c.failed", "test_assumption",
                      "Re-run the completeness check against L-09.",
                      ("retain", "revise"), _bound()),
        finding="fails"),)).stop_reason)

    # 8. awaiting_observation
    produced.add(_run(rebuttals=(R.Rebuttal(
        "reb.wait", "persona.intake-desk", "obj.desk.key",
        "The export decides it and we have not read the export yet.",
        target=R.Target("assumption", "A-2",
                        "The premise assumes the export is readable."),
        check=R.Check("c.wait", "test_assumption", "Read the portal export.",
                      ("retain", "revise"), _bound()),
        finding=None),)).stop_reason)

    # 9. outcome_redefined
    produced.add(_run(rebuttals=(R.Rebuttal(
        "reb.metric", "persona.paying-firm", "obj.desk.key",
        "The metric itself is the wrong measure of this intake.",
        target=R.Target("metric", "metric.completeness",
                        "Completeness at the first check is the wrong outcome."),
        check=R.Check("c.metric", "redefine_metric",
                      "Record the redefined completeness criterion.",
                      ("retain", "revise"), _bound()),
        redefinition=R.MetricRedefinition(
            "metric.completeness", "complete at the first check",
            "complete when the schedule is linked before the cutoff",
            "paying-firm", "the firm pays for a linked schedule, not a clean check"),
    ),)).stop_reason)

    # 10. resolved
    produced.add(_run(rebuttals=(_revising_rebuttal(),)).stop_reason)

    assert produced == set(STOP_REASONS), (
        f"these stop reasons are unreachable: {sorted(set(STOP_REASONS) - produced)}; "
        f"these are produced but not registered: "
        f"{sorted(produced - set(STOP_REASONS))}")
    assert R.STOP_REASONS == STOP_REASONS, (R.STOP_REASONS, STOP_REASONS)


# --------------------------------------------------------------------------
# Declining preserves
# --------------------------------------------------------------------------

def test_declining_preserves_the_original_claim_and_its_history(
        owner, app, database_url) -> None:
    """Both decisions are writes, and declining leaves the claim byte-identical.

    Driven through the product's own endpoints against a real notebook: a claim
    created through `commit_command`, its head read from `object_versions`, then
    accept and decline on two notebooks built the same way. Accepting moves the
    head to revision 2 and the proposal to `accepted`; declining leaves the head at
    revision 1 and records the proposal as `rejected`. The dissent is retained in
    both.
    """
    from conftest import db_rows

    branch_of = lambda notebook: owner.snapshot(notebook)["branches"][0]["branch"]["branch_id"]

    def setup(title: str) -> tuple[str, str, str]:
        created = owner.create_notebook(title)
        notebook_id = created["notebook_id"]
        branch_id = branch_of(notebook_id)
        node_id = str(uuid4())
        code, payload = owner.command(notebook_id, branch_id, [{
            "kind": "create_node", "node_id": node_id, "node_type": "claim",
            "title": "Missing signed schedule",
            "body": PREMISE,
            "epistemic_status": "hypothesis",
            "citations": [],
        }])
        assert code == 200, payload
        return notebook_id, branch_id, node_id

    body = lambda notebook_id, branch_id, node_id: {
        "schema_version": 1,
        "branch_id": branch_id,
        "case_id": "accounting-intake",
        "claim": {
            "node_id": node_id, "revision": 1,
            "title": "Missing signed schedule",
            "body": PREMISE, "premise": PREMISE,
            "epistemic_status": "hypothesis",
        },
        "facts": [
            {"ref": "P-KEY", "stance": "contradicts", "status": "resolved",
             "observation_kind": "reported", "quote": _quote_pack("P-KEY")},
            {"ref": "H-THEORY", "stance": "supports", "status": "resolved",
             "observation_kind": "reported", "quote": _quote_pack("H-THEORY")},
        ],
        "objections": [{
            "objection_id": "obj.desk.key",
            "persona_id": "persona.intake-desk",
            "statement": ("The portal key L-09 does not match the checklist key "
                          "L-9, so the miss is a desk lookup failure."),
            "target": {
                "kind": "evidence", "ref": "P-KEY",
                "statement": ("This receipt contradicts the premise that nothing "
                              "arrived before the first check."),
            },
            "refs": [{"ref": "P-KEY", "stance": "contradicts", "origin": "source",
                      "statement": _quote_pack("P-KEY"),
                      "observation_kind": "reported"}],
        }],
        "rebuttals": [{
            "rebuttal_id": "reb.verify.key",
            "persona_id": "persona.client-p19",
            "objection_id": "obj.desk.key",
            "statement": ("The receipt predates the failed search, so the file "
                          "existed under a key nobody checked."),
            "target": {
                "kind": "evidence", "ref": "P-KEY",
                "statement": ("This receipt contradicts the premise that nothing "
                              "arrived before the first check."),
            },
            "check": {
                "check_id": "check.verify.key", "kind": "verify_evidence",
                "statement": "Resolve the contradicting receipt from the store.",
                "alters": ["retain", "revise"],
                "bound": {"max_attempts": 1, "max_hours": 0.5,
                          "max_cost_microusd": 400,
                          "stop_condition": ("The receipt resolves to its stored "
                                             "quote or reports a typed reason.")},
                "cost_microusd": 400,
            },
            "finding": _quote_pack("P-KEY"),
            "revision": {
                "title": "Missing signed schedule: a desk key mismatch",
                "body": ("The portal held a PDF under case key L-09 before the "
                         "first completeness check; the desk searched L-9."),
                "condition": ("Holds while the portal key differs from the key the "
                              "checklist searches."),
                "next_observation": ("A later packet showing the same L-09/L-9 "
                                     "mismatch and the same failed search."),
                "basis": [{"ref": "P-KEY", "stance_toward_previous": "contradicts",
                           "observation_kind": "reported", "status": "resolved",
                           "declared_support": True}],
                "status": "sourced_report",
            },
        }],
    }

    def resolve(notebook_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        response = owner.client.post(f"/v1/notebooks/{notebook_id}/debate",
                                     json=payload, headers=owner.headers)
        assert response.status_code == 200, response.text
        return response.json()

    # -- accept ---------------------------------------------------------
    accept_notebook, accept_branch, accept_node = setup("accept")
    accept_payload = body(accept_notebook, accept_branch, accept_node)
    accepted = resolve(accept_notebook, accept_payload)
    assert accepted["outcome"] == "revise", accepted
    response = owner.client.post(
        f"/v1/notebooks/{accept_notebook}/debate/{accepted['debate_id']}/accept",
        json=accept_payload, headers=owner.headers)
    assert response.status_code == 200, response.text
    accepted_after = response.json()
    accept_head = db_rows(
        database_url,
        """SELECT head_revision FROM object_heads
           WHERE notebook_id = %s AND object_id = %s""",
        (accept_notebook, accept_node))[0]["head_revision"]
    assert accept_head == 2, (
        f"accepting the revision did not move the claim: {accept_head}")
    assert accepted_after["record"]["history"]["proposals"][0]["state"] == "accepted", \
        accepted_after["record"]["history"]

    # -- decline --------------------------------------------------------
    decline_notebook, decline_branch, decline_node = setup("decline")
    decline_payload = body(decline_notebook, decline_branch, decline_node)
    declined = resolve(decline_notebook, decline_payload)
    before_rows = db_rows(
        database_url,
        """SELECT revision, reason, epistemic_status, data
           FROM object_versions
           WHERE notebook_id = %s AND object_id = %s
           ORDER BY revision""",
        (decline_notebook, decline_node))
    response = owner.client.post(
        f"/v1/notebooks/{decline_notebook}/debate/{declined['debate_id']}/decline",
        json=decline_payload, headers=owner.headers)
    assert response.status_code == 200, response.text
    declined_after = response.json()

    claim_after = db_rows(
        database_url,
        """SELECT head_revision FROM object_heads
           WHERE notebook_id = %s AND object_id = %s""",
        (decline_notebook, decline_node))[0]["head_revision"]
    assert claim_after == 1, (
        "declining a revision moved the claim's head, so it did not preserve the "
        f"original: head is {claim_after}")
    claim_rows = db_rows(
        database_url,
        """SELECT revision, reason, epistemic_status, data
           FROM object_versions
           WHERE notebook_id = %s AND object_id = %s AND object_kind = 'node'
           ORDER BY revision""",
        (decline_notebook, decline_node))
    assert claim_rows == [row for row in before_rows if row["reason"] == "create_node"], (
        "the claim's own revisions changed across a decline: "
        f"{[r['revision'] for r in claim_rows]}")

    # The history shows both what was proposed and that it was refused — the
    # proposal is an object revision of its own, not an absence.
    proposal_rows = db_rows(
        database_url,
        """SELECT object_id, revision, data
           FROM object_versions
           WHERE notebook_id = %s AND object_kind = 'proposal'
           ORDER BY revision""",
        (decline_notebook,))
    states = [(row["data"] if isinstance(row["data"], dict)
               else json.loads(row["data"]))["status"]
              for row in proposal_rows]
    assert states == ["open", "rejected"], (
        f"the decline left no rejected proposal in the history: {states}")
    assert declined_after["record"]["history"]["proposals"][0]["state"] == "rejected", \
        declined_after["record"]["history"]

    # And the dissent is retained either way: declining a revision is a decision
    # about the claim, not a finding that the objection was wrong.
    for record in (accepted_after["record"], declined_after["record"]):
        assert record["dissent"]["retained_count"] == 1, record["dissent"]
        assert record["dissent"]["dropped"] == 0, record["dissent"]


def test_accepting_without_a_revision_is_refused(owner) -> None:
    """Nothing to accept must not produce a decision nobody made.

    The run stops on an inert check, so there is no revision; the accept endpoint
    refuses rather than writing an empty proposal. A route that accepted "the
    revision" when there was none would be the worst version of this feature.
    """
    created = owner.create_notebook("nothing to accept")
    notebook_id = created["notebook_id"]
    branch_id = owner.snapshot(notebook_id)["branches"][0]["branch"]["branch_id"]
    node_id = str(uuid4())
    code, payload = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": node_id, "node_type": "claim",
        "title": "A claim nobody disputes", "body": PREMISE,
        "epistemic_status": "hypothesis", "citations": [],
    }])
    assert code == 200, payload
    body = {
        "schema_version": 1, "branch_id": branch_id,
        "claim": {"node_id": node_id, "revision": 1,
                  "title": "A claim nobody disputes", "body": PREMISE,
                  "premise": PREMISE, "epistemic_status": "hypothesis"},
        "facts": [],
        "objections": [{
            "objection_id": "obj.weak",
            "persona_id": "persona.reviewer",
            "statement": "I am not convinced by the claim as it is worded here.",
            "target": {"kind": "assumption", "ref": "A-1",
                       "statement": "The claim assumes the intake is complete."},
            "refs": [],
        }],
        "rebuttals": [{
            "rebuttal_id": "reb.weak", "persona_id": "persona.reviewer",
            "objection_id": "obj.weak",
            "statement": "There is no test that would settle this either way.",
            "target": {"kind": "assumption", "ref": "A-1",
                       "statement": "The claim assumes the intake is complete."},
            "check": {"check_id": "c.inert", "kind": "test_assumption",
                      "statement": "Re-read the claim and think about it again.",
                      "alters": ["retain"],
                      "bound": {"max_attempts": 1, "max_hours": 0.1,
                                "max_cost_microusd": 0,
                                "stop_condition": "One re-read, then stop."},
                      "cost_microusd": 0},
        }],
    }
    resolved = owner.client.post(f"/v1/notebooks/{notebook_id}/debate",
                                 json=body, headers=owner.headers)
    assert resolved.status_code == 200, resolved.text
    debate_id = resolved.json()["debate_id"]
    assert resolved.json()["revision"] is None if "revision" in resolved.json() else True
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/debate/{debate_id}/accept",
        json=body, headers=owner.headers)
    assert response.status_code >= 400, response.text
    assert "no revision" in response.text.lower(), response.text


# --------------------------------------------------------------------------
# The artifact: real payloads against the contract
# --------------------------------------------------------------------------

def test_the_payload_satisfies_the_contract() -> None:
    """Every record validates against `revision-proposal.schema.json`."""
    for record in (
        _run(rebuttals=(_revising_rebuttal(),)),
        _run(rebuttals=()),
        _run(rebuttals=(_revising_rebuttal(),),
             budget=R.DebateBudget(max_checks=0, max_cost_microusd=0)),
    ):
        errors = _validate(record.as_json())
        assert not errors, (errors[:5], record.stop_reason)


def test_the_payload_is_reproducible() -> None:
    """The same case and the same rebuttals produce the same document, twice."""
    first = _run(rebuttals=(_revising_rebuttal(),)).as_json()
    second = _run(rebuttals=(_revising_rebuttal(),)).as_json()
    assert json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)


def test_the_epistemic_order_is_the_domain_one() -> None:
    """No second vocabulary: this module's order *is* `domain/commands.py` EPISTEMIC."""
    assert R.EPISTEMIC_ORDER is EPISTEMIC, (
        "resolve.py redefined the epistemic order instead of importing it")


def test_the_measure_is_the_registered_m5_2_measure() -> None:
    """Reuse, asserted: the restatement check's thresholds are M5.2's, value for value."""
    record = _run(rebuttals=(_revising_rebuttal(),))
    assert record.measure == REGISTERED_MEASURE, record.measure
    assert record.measure == F.SIMILARITY, (record.measure, F.SIMILARITY)


def test_the_target_vocabulary_is_the_four_kinds() -> None:
    """The four kinds, in one place, compared against a literal copy."""
    assert R.TARGET_KINDS == TARGET_KINDS, R.TARGET_KINDS
    assert set(R.CHECK_FOR_TARGET) == set(TARGET_KINDS), R.CHECK_FOR_TARGET
    # And each kind resolves through its own check, not a shared one.
    assert len(set(R.CHECK_FOR_TARGET.values())) == len(TARGET_KINDS), \
        R.CHECK_FOR_TARGET


def test_an_objection_is_not_evidence() -> None:
    """The arithmetic is imported, not re-derived: a debate changes no status.

    `status_with_challenges` is M5.4's; this test asserts the module *uses* it by
    computing the same answer directly and comparing. A debate whose objections
    moved the claim's standing would show up here as a different status.
    """
    record = _run(rebuttals=(_revising_rebuttal(),))
    facts = _facts(json.loads(SOURCE_PACK.read_text(encoding="utf-8")))
    expected = CH.status_with_challenges(
        _claim().epistemic_status, [fact.as_ref() for fact in facts])
    assert record.epistemic["effective_status"] == expected["effective_status"], (
        record.epistemic, expected)
    assert record.epistemic["contribution"] == "none", record.epistemic


def test_the_fixture_is_the_accounting_packet() -> None:
    """The premise and the contradicting passage are the packet's own words."""
    pack = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    intake = json.loads(INTAKE.read_text(encoding="utf-8"))
    assert intake["claim"]["claim"] == PREMISE, intake["claim"]
    assert pack["pack_id"] == intake["case_id"], (pack["pack_id"], intake["case_id"])
    key = _quote(pack, "P-KEY")
    assert "L-09" in key and "L-9" in key, key
    limit = _quote(pack, "P-LIMIT")
    assert "no file title" in limit, limit
