"""M5.2 — operators become frontier proposals, and a question with no value stays out.

Every VERIFY clause is a named test, and the two mechanisms that carry the ticket
are proven by removing them and watching the test fail with a real message:

*   **"A synonym of an open question is deduplicated."**
    `test_a_paraphrase_of_the_open_question_is_deduplicated` admits the open
    question, then a paraphrase written from the same published material, and
    requires the second to come back `duplicate` naming the first. The companion
    `test_the_duplicate_survives_when_the_concept_channel_is_removed` runs the
    *same* pair with the concept channel disabled and requires it **not** to be a
    duplicate — so the finding is earned by that channel and not by the pair
    tripping something else. A third test reverts the word floor and shows the
    over-firing it prevents.

*   **"A question offering no decision or learning value stays out of the active
    queue."** Two tests, one per rejection: every rival selects one action
    (`rejected_no_decision_value`) and every rival predicts one observation
    (`rejected_no_learning_value`). `test_the_rejections_are_not_a_ranking`
    re-admits the same proposal with the offending rival corrected and requires it
    to become `active`, which is what makes the rejection a decision rather than a
    function that always says no.

The remaining clauses are their own tests: the Accounting paid-exception-time
question names the decision it can flip, a blocked proposal is still recorded,
evidence and authority are two different visible failures, a pin survives a
duplicate, and a pinned node takes its claim off the table.

Nothing here reads `evaluation/evaluator_only/`. Every record is built from the
committed Accounting packet in `evals/cases/accounting/`, which is the published
material the ticket names.
"""

from __future__ import annotations

import copy
import json
import sys
from typing import Any

import pytest

from repo import ROOT

sys.path.insert(0, str(ROOT / "packages" / "contracts"))

import accounting_frontier as AF  # noqa: E402
from axiom.reasoning import frontier as F  # noqa: E402
from axiom.reasoning import operators as O  # noqa: E402

SCHEMA = ROOT / "packages" / "contracts" / "frontier-item.schema.json"
FIXTURE = ROOT / AF.FIXTURE_PATH

#: A literal copy of the registered similarity constants. `F` reads its own;
#: this is what the test asserts, and the test compares the two. Moving a
#: threshold to make a future duplicate pass therefore takes three coordinated
#: edits — the constant, this copy, and a documented reason — and any one alone
#: fails loudly.
REGISTERED = {
    "word_containment": 0.85,
    "concept_containment": 0.85,
    "shared_concepts": 3,
    "concept_word_floor": 0.30,
    "shingle_k": 4,
    "shingle_jaccard": 0.30,
}

#: Nine paraphrases of the Accounting open question, each written by substituting
#: a synonym from the registered lexicon ("who decides" -> "whose call",
#: "uploaded" -> "arrived"/"came in"/"supplied"). They are paraphrases by
#: construction, and the measured range is recorded in `frontier.py`.
PARAPHRASES: tuple[str, ...] = (
    "Who has the authority to declare a client packet complete, and what proof "
    "establishes that the missing signed schedule was uploaded?",
    "Which role is authorised to sign off a packet as complete, and which record "
    "would show whether the signed schedule arrived at all?",
    "Whose call is it that a packet is complete, and how would we know if the "
    "absent signed schedule had been sent?",
    "Which person may mark an intake packet complete, and what documentation "
    "settles whether the missing signed schedule ever came in?",
    "Who authorises a client packet as complete, and what evidence shows the "
    "missing signed schedule was received?",
    "Who is allowed to call a client packet finished, and what would establish "
    "that the missing signed schedule was ever sent in?",
    "Which authority determines completeness of an intake packet, and what "
    "evidence would settle if the signed schedule had ever been uploaded?",
    "Who signs off that a client packet is done, and what record tells us whether "
    "the missing signed schedule came in?",
    "What makes a packet complete and whose decision is that, and what evidence "
    "shows the signed schedule was ever supplied?",
)

#: Nineteen unrelated questions over the same packet and its neighbourhood. These
#: share documents, entities and sometimes topics with the open question — which
#: is why they are the honest negative set: a measure that fires on them is a
#: measure that treats "same packet" as "same question".
UNRELATED: tuple[str, ...] = (
    "What is the unit cost at fifty units, and what happens to it at zero units?",
    "Should the reviewer checks be replaced immediately, and what would make that decision revisited?",
    "How many reviewer minutes exactly exhaust the weekly amount left after costs?",
    "Which labor minutes on P17 and P19 are comparable, and what is not recorded?",
    "Was the uploaded PDF the signed schedule, and what distinguishes the two explanations?",
    "Does the demonstration shift establish anything about commercial demand?",
    "Why did the desk record eight minutes on P19 when eighteen were recorded by other staff?",
    "How many packets were accepted at the first completeness check versus at final review?",
    "Is the checklist label unclear, and who would know if clients skip the attachment?",
    "What is the break-even batch size when setup is five hundred and material is ten?",
    "Which passages support the claim that P20 was still waiting at cutoff?",
    "Should we hire a second reviewer for the afternoon shift?",
    "Which client supplied the schedule and when did they send it?",
    "What commission rate applies to collected amounts rather than invoiced sales?",
    "Who counted the packets on the second clipboard recount?",
    "Does the portal export contain an upload history for P20?",
    "What evidence would tell us the checklist itself caused the missing attachment?",
    "Who authorises overtime for the intake desk on a Friday?",
    "What is our capacity if we add a reviewer and keep the same deadline?",
)


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def fixture() -> dict[str, Any]:
    return AF.load(ROOT)


@pytest.fixture(scope="module")
def records(fixture: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return AF.records_by_clause(fixture)


@pytest.fixture(scope="module")
def board(fixture: dict[str, Any]) -> tuple[F.Frontier, dict[str, F.FrontierItem]]:
    return AF.build_frontier(fixture)


def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: dict[str, Any]) -> list[str]:
    from jsonschema import Draft202012Validator

    validator = Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _probe_proposal(*, question: str, evidence_needs: tuple[F.EvidenceNeed, ...],
                    operator_id: str = "decompose",
                    kind: str = "passage") -> F.Proposal:
    """A minimal well-formed proposal, for probing one mechanism in isolation."""
    operator = O.get(operator_id)
    kinds = {str(required) for required in operator.evidence_required}
    needs = list(evidence_needs)
    if str(kind) not in kinds:
        needs.append(F.need(
            "probe-evidence", kind,
            "The record this probe reads, so the operator's requirement is met.",
            "the committed Accounting packet", obtainable="yes", authority="held"))
    for required in sorted(kinds):
        if not any(str(need.kind) == required for need in needs):
            needs.append(F.need(
                f"probe-{required}", required,
                f"A {required} the probe operator requires to be applied at all.",
                "the committed Accounting packet", obtainable="yes",
                authority="held"))
    options = (F.DecisionOption("do_a", "Act on the first finding."),
               F.DecisionOption("do_b", "Act on the second finding."))
    return F.Proposal(
        question=question,
        operator_id=operator_id,
        target=F.Target(notebook_id="n" * 8 + "-0000-0000-0000-000000000000",
                        branch_id="b" * 8 + "-0000-0000-0000-000000000000",
                        node_id="c" * 8 + "-0000-0000-0000-000000000000",
                        revision=1,
                        claim="A probe claim, used to exercise one mechanism.",
                        epistemic_status="hypothesis"),
        objective="Exercise one mechanism of the frontier in isolation.",
        decision=F.Decision("probe-decision",
                            "Choose one of two actions, which the probe's rivals select.",
                            options, True),
        rival_outcomes=(
            F.RivalOutcome("first", "The first finding holds, so the first action follows.",
                           "do_a", "Observation A, which would establish the first finding."),
            F.RivalOutcome("second", "The second finding holds, so the second action follows.",
                           "do_b", "Observation B, which would establish the second finding."),
        ),
        evidence_needs=tuple(needs),
        effort=F.effort(1.0, "One export read, already in the packet.",
                        "Read the export's first row."),
        reopen_condition="A later export contradicts what the first one records.",
    )


# --------------------------------------------------------------------------
# VERIFY 1 — the Accounting question names the decision it can flip
# --------------------------------------------------------------------------

def test_the_paid_exception_time_question_names_the_decision_it_can_flip(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """The clause, on the real packet rather than on an invented scenario.

    Three assertions, and each is what makes the next one meaningful:

    1. the item is in the **active** queue, so it is a proposal the notebook would
       actually pursue;
    2. it names a decision, and the rivals select **different** options — so a
       finding could flip it (`keep_checks` if the rescue is dear, `replace_now`
       if it is cheap);
    3. the decision is stated in the item's own fields, not inferred from the
       question text: `decision.options` and each rival's `then_option` resolve.
    """
    _, admitted = board
    item = admitted["paid-exception-time"]

    assert item.state is F.FrontierState.ACTIVE, item.reason
    assert item.proposal.target.revision == 4
    assert item.proposal.target.node_id

    options = {option.option_id for option in item.proposal.decision.options}
    selected = {rival.then_option for rival in item.proposal.rival_outcomes}
    assert len(options) >= 2, options
    assert selected <= options, (selected, options)
    assert len(selected) >= 2, (
        "the exception-time question's rivals all select one option, so learning "
        f"any of them would change nothing: {selected}")

    # The decision is the reviewer-replacement one, and the rivals are the two
    # readings of what a rescue costs.
    assert item.proposal.decision.decision_id == "reviewer-replacement"
    assert {"replace_now", "keep_checks", "reversible_trial"} == options
    learnt = " ".join(rival.if_learned for rival in item.proposal.rival_outcomes)
    assert "eight" in learnt or "eighteen" in learnt, learnt
    assert "twenty-six" in learnt, learnt


def test_every_rival_names_the_observation_that_would_produce_it(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """A rival without an observation is a wish. All of them carry one."""
    _, admitted = board
    for clause, item in admitted.items():
        for rival in item.proposal.rival_outcomes:
            assert rival.observation.strip(), (clause, rival.outcome_id)
            assert len(rival.observation.strip()) >= 8, (clause, rival.observation)
            assert len(rival.if_learned.strip()) >= 8, (clause, rival.if_learned)


def test_the_fixture_payloads_satisfy_the_contract(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Every record validates against the schema, not just against the code.

    `additionalProperties: false` and the required list are what make the schema a
    contract: a payload that grew a field the contract does not declare fails
    here rather than surviving into a consumer that never sees it.
    """
    _, admitted = board
    for clause, item in admitted.items():
        errors = _validate(item.to_payload())
        assert not errors, (clause, errors[:3])


# --------------------------------------------------------------------------
# VERIFY 2 — a synonym of an open question is deduplicated
# --------------------------------------------------------------------------

def test_a_paraphrase_of_the_open_question_is_deduplicated(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """The clause: a real paraphrase, admitted second, comes back a duplicate.

    The first assertion is what makes this a test of the measure rather than of
    the fixture: the pair must actually score as a duplicate, so the rejection is
    earned by that measurement and not by the record arriving in the wrong order.
    """
    board_object, admitted = board
    original = admitted["open-question"]
    paraphrase = admitted["duplicate-paraphrase"]

    measured = F.similarity(paraphrase.question, original.question)
    assert measured.duplicate, (
        "the paraphrase did not register as a duplicate of the open question: "
        f"{measured.as_json()}")
    assert measured.shared_concepts >= REGISTERED["shared_concepts"], measured.as_json()

    assert original.state is F.FrontierState.ACTIVE, original.reason
    assert paraphrase.state is F.FrontierState.DUPLICATE, paraphrase.reason
    assert paraphrase.duplicate_of == original.frontier_id, (
        paraphrase.duplicate_of, original.frontier_id)
    assert paraphrase.matched is not None
    assert original.frontier_id in paraphrase.reason

    # ...and it is out of the active queue, while the original stays in it.
    active = {item.frontier_id for item in board_object.active_queue()}
    assert original.frontier_id in active
    assert paraphrase.frontier_id not in active
    inactive = {item.frontier_id for item in board_object.inactive()}
    assert paraphrase.frontier_id in inactive


def test_every_paraphrase_is_caught_and_no_unrelated_question_fires(
        fixture: dict[str, Any]) -> None:
    """The measure's separation, measured rather than asserted.

    Nine paraphrases must all fire; 19 unrelated questions over the same packet —
    and the 5 distinct in-packet questions — must not. The counts are printed in
    the assertion message so a failure reports the number, not a verdict.
    """
    open_question = fixture["open_question"]
    caught = [text for text in PARAPHRASES
              if F.similarity(open_question, text).duplicate]
    assert len(caught) == len(PARAPHRASES), (
        f"{len(caught)} of {len(PARAPHRASES)} paraphrases fired; missing "
        f"{[text for text in PARAPHRASES if text not in caught]}")

    distinct = [record["question"] for record in fixture["records"]
                if record["question"] not in (open_question,
                                              fixture["open_question_paraphrase"])]
    negatives = list(UNRELATED) + distinct
    fired = [(left, right) for left in [open_question] + list(PARAPHRASES)
             for right in negatives
             if F.similarity(left, right).duplicate]
    assert fired == [], (
        f"{len(fired)} unrelated pair(s) fired out of "
        f"{len(negatives) * (1 + len(PARAPHRASES))}: {fired[:3]}")


def test_the_duplicate_survives_when_the_concept_channel_is_removed() -> None:
    """Proof by reversion: the concept channel removed, *everything else equal*.

    The honest way to ask "did that channel earn the finding" is to take it away
    and leave the other two channels in place. This pair is one where the concept
    channel is the **only** one that fires: word containment 0.455 and 4-character
    Jaccard 0.171, against thresholds 0.85 and 0.30. So the paraphrase exists for
    word-overlap measures and is caught only because the two questions are about
    the same *concepts*.

    The arithmetic is re-implemented here rather than monkeypatched, so a change to
    `similarity` cannot quietly make the test agree with it.
    """
    original = (
        "Who decides that a client packet is complete, and what evidence settles "
        "whether a missing signed schedule was ever uploaded?")
    # Chosen from the paraphrase set for the property under test: synonym
    # substitution throughout, no shared multi-word run.
    paraphrase = (
        "Whose call is it that a packet is complete, and how would we know if the "
        "absent signed schedule had been sent?")

    words = F.containment(F.stemmed_tokens(original), F.stemmed_tokens(paraphrase))
    grams = F.jaccard(F.shingles(original), F.shingles(paraphrase))
    assert words < REGISTERED["word_containment"], words
    assert grams < REGISTERED["shingle_jaccard"], grams

    full = F.similarity(original, paraphrase)
    assert full.duplicate, (
        "the registered measure did not catch this paraphrase. Its word "
        f"containment is {words:.2f} and its 4-character jaccard {grams:.2f}, "
        "both under their thresholds, so only the concept channel can be "
        f"responsible: {full.as_json()}")

    reverted = _similarity_with_concepts_disabled(original, paraphrase)
    assert not reverted["duplicate"], (
        "with the concept channel removed the pair is still a duplicate, so the "
        f"finding above came from a different channel: {reverted}")
    assert reverted["because"] == (
        "concept channel disabled: no channel fired"), reverted


def test_removing_the_concept_channel_loses_five_of_nine_paraphrases() -> None:
    """The channel's contribution across the whole paraphrase set, not one pair.

    Five of the nine paraphrases are caught *only* by the concept channel; the
    other four are near-copies that the word or 4-gram channel already catches.
    Both numbers matter: if the channel caught nothing it would be dead weight, and
    if it caught only pairs another channel caught it would be redundant.
    """
    original = (
        "Who decides that a client packet is complete, and what evidence settles "
        "whether a missing signed schedule was ever uploaded?")
    concept_only = [
        text for text in PARAPHRASES
        if F.similarity(original, text).duplicate
        and not _similarity_with_concepts_disabled(original, text)["duplicate"]
    ]
    caught = [text for text in PARAPHRASES
              if F.similarity(original, text).duplicate]
    assert len(caught) == len(PARAPHRASES), (
        f"the measure caught {len(caught)} of {len(PARAPHRASES)} paraphrases; the "
        "concept-channel count below is meaningless while the measure is broken")
    assert len(concept_only) == 5, (
        f"{len(concept_only)} of {len(PARAPHRASES)} paraphrases depend on the "
        f"concept channel: {concept_only}")


def test_the_word_floor_stops_the_concept_channel_overfiring() -> None:
    """The other side of the concept channel, and why the floor is registered.

    Two questions can share three concept bins and reach concept containment 1.00
    while asking different things — the lexicon is a synonym list, not an
    ontology, so this is normal rather than a bug. The floor is what separates
    them, and this asserts both halves: the pair reaches the concept threshold,
    and the full measure still refuses it.
    """
    exception_question = (
        "Is the P19 rescue's cost the desk's eight recorded minutes, or the "
        "twenty-six minutes the rescue actually took once the eighteen other-staff "
        "minutes are counted?")
    pricing_question = (
        "How many reviewer minutes exactly exhaust the weekly amount left after "
        "costs?")

    left, right = F.concepts_in(exception_question), F.concepts_in(pricing_question)
    shared = left & right
    assert len(shared) >= 3, shared
    assert F.containment(left, right) >= REGISTERED["concept_containment"], (
        F.containment(left, right))
    words = F.containment(F.stemmed_tokens(exception_question),
                          F.stemmed_tokens(pricing_question))
    assert words < REGISTERED["concept_word_floor"], words
    assert not F.similarity(exception_question, pricing_question).duplicate, (
        "a shared topic was treated as a shared question")


def _similarity_with_concepts_disabled(left: str, right: str) -> dict[str, Any]:
    """The registered measure with `concepts_in` returning nothing.

    Written as a local re-implementation of the *rule*, not a monkeypatch of the
    module, so the arithmetic of the two remaining channels is visible here and a
    change to `similarity` cannot quietly make this test agree with itself.
    """
    words = F.containment(F.stemmed_tokens(left), F.stemmed_tokens(right))
    grams = F.jaccard(F.shingles(left), F.shingles(right))
    reasons: list[str] = []
    if words >= REGISTERED["word_containment"]:
        reasons.append("word")
    if grams >= REGISTERED["shingle_jaccard"]:
        reasons.append("gram")
    return {
        "word_containment": round(words, 4),
        "shingle_jaccard": round(grams, 4),
        "duplicate": bool(reasons),
        "because": "; ".join(reasons) or "concept channel disabled: no channel fired",
    }


def test_the_registered_constants_are_the_ones_in_the_module() -> None:
    """A literal second copy, so moving a threshold takes three deliberate edits."""
    assert F.DUPLICATE_WORD_CONTAINMENT == REGISTERED["word_containment"]
    assert F.DUPLICATE_CONCEPT_CONTAINMENT == REGISTERED["concept_containment"]
    assert F.DUPLICATE_SHARED_CONCEPTS == REGISTERED["shared_concepts"]
    assert F.DUPLICATE_CONCEPT_WORD_FLOOR == REGISTERED["concept_word_floor"]
    assert F.DUPLICATE_SHINGLE_K == REGISTERED["shingle_k"]
    assert F.DUPLICATE_SHINGLE_JACCARD == REGISTERED["shingle_jaccard"]
    assert F.SIMILARITY == REGISTERED, F.SIMILARITY


# --------------------------------------------------------------------------
# VERIFY 3 — missing evidence and missing authority are visible, and different
# --------------------------------------------------------------------------

def test_missing_evidence_is_recorded_and_visible(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """An unobtainable record blocks the item on evidence, and it stays recorded."""
    board_object, admitted = board
    item = admitted["missing-evidence"]

    assert item.state is F.FrontierState.BLOCKED_MISSING_EVIDENCE, item.reason
    assert item.blocked_on, "a blocked item with no named blockage"
    failures = {entry["failure"] for entry in item.blocked_on}
    assert "evidence_unobtainable" in failures, failures
    assert "authority_missing" not in failures, (
        "the P20 upload history is unobtainable, not unauthorized; the two "
        f"failures have been confused: {failures}")

    # Visible: it is in `inactive()` and carries the source that refused it.
    inactive = {other.frontier_id: other for other in board_object.inactive()}
    assert item.frontier_id in inactive
    assert "S-PORTAL" in item.reason


def test_missing_authority_is_recorded_and_visible(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Obtainable but not permitted is a different state, and it stays recorded.

    The evidence exists and could be got; permission is what is missing. That is
    the distinction the ticket draws, and it is asserted structurally: the same
    need is `obtainable: yes` and `authority: missing`.
    """
    board_object, admitted = board
    item = admitted["missing-authority"]

    assert item.state is F.FrontierState.BLOCKED_MISSING_AUTHORITY, item.reason
    failures = {entry["failure"] for entry in item.blocked_on}
    assert "authority_missing" in failures, failures
    assert "evidence_unobtainable" not in failures, failures

    need = next(need for need in item.proposal.evidence_needs
                if need.need_id == "reviewer-session-log")
    assert need.obtainable == "yes", need.obtainable
    assert need.authority == "missing", need.authority
    assert need.authority_ref, "the authority failure names nobody"

    assert item.frontier_id in {other.frontier_id
                                for other in board_object.inactive()}


def test_both_failures_on_one_need_are_both_reported() -> None:
    """A need can be unobtainable *and* unauthorized, and neither hides the other.

    Collapsing them into one flag is the mistake; this constructs the worst case
    and requires two named blockages rather than one.
    """
    need = F.need(
        "client-upload-log", "record",
        "The client's own upload log for the P20 account.",
        "client-side portal history",
        obtainable="no", authority="missing",
        authority_ref="client consent not sought")
    failures = {entry["failure"] for entry in need.blockages()}
    assert failures == {"evidence_unobtainable", "authority_missing"}, failures

    # And on a probe proposal, the authority failure wins the *state* while the
    # evidence failure is still listed: the state is one value, the record is not.
    probe = _probe_proposal(
        question="What does the client's own upload log show for P20 after the "
                 "callback was left?",
        evidence_needs=(need,),
        operator_id="decompose",
        kind="passage")
    item = F.Frontier().propose(probe)
    assert item.state is F.FrontierState.BLOCKED_MISSING_AUTHORITY, item.reason
    assert {entry["failure"] for entry in item.blocked_on} == {
        "evidence_unobtainable", "authority_missing"}, item.blocked_on


def test_a_blocked_item_is_not_dropped(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Both blocked items are in the record and absent from the active queue.

    The ticket's word is "visible". A dropped proposal is invisible; a proposal in
    `inactive()` with a state and a reason is visible, and this asserts the queue
    and the record disagree in the intended direction.
    """
    board_object, admitted = board
    blocked = [admitted["missing-evidence"], admitted["missing-authority"]]
    active = {item.frontier_id for item in board_object.active_queue()}
    recorded = {item.frontier_id for item in board_object.items}
    for item in blocked:
        assert item.frontier_id in recorded, "a blocked proposal was dropped"
        assert item.frontier_id not in active, (
            f"{item.frontier_id} is blocked but sits in the active queue")
        payload = item.to_payload()
        assert payload["blocked_on"], payload
        assert payload["state"]["reason"], payload


def test_obtainable_evidence_does_not_block(fixture: dict[str, Any]) -> None:
    """The gate is not a wall: a question whose evidence is all obtainable is active.

    Without this, `blocked` could be satisfied by blocking everything.
    """
    record = copy.deepcopy(fixture["records"][0])
    record["question"] = (
        "Does the portal's upload receipt record a file title that identifies the "
        "signed schedule, or only a case key?")
    record["target"] = dict(record["target"], node_id="a" * 8 + "-0000-0000-0000-"
                            "000000000000")
    for need in record["evidence_needs"]:
        need["obtainable"] = "yes"
        need["authority"] = "held"
        need.pop("authority_ref", None)
    item = F.Frontier().propose(AF.to_proposal(record))
    assert item.state is F.FrontierState.ACTIVE, item.reason
    assert item.blocked_on == ()


# --------------------------------------------------------------------------
# VERIFY 4 — a question with no decision or learning value stays out
# --------------------------------------------------------------------------

def test_the_two_rejections_are_independently_triggered(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Each rejection fires on its own defect alone.

    A `no_decision_value` fixture that also had one observation would be rejected
    by whichever gate ran first, and the test would prove nothing about the other.
    So each fixture is asserted against the gate it does **not** trigger:

    * the decision fixture offers two rival observations and one option;
    * the learning fixture offers two options and one observation.
    """
    _, admitted = board

    decision = admitted["no-decision-value"]
    assert decision.state is F.FrontierState.REJECTED_NO_DECISION_VALUE, decision.reason
    assert len({rival.then_option for rival in decision.proposal.rival_outcomes}) == 1
    assert len({rival.observation for rival in decision.proposal.rival_outcomes}) == 2, (
        "the no-decision-value fixture also predicts one observation, so it cannot "
        "isolate the decision gate")
    has_learning, _ = F.learning_value(decision.proposal)
    assert has_learning, "the decision fixture's learning gate is already closed"

    learning = admitted["no-learning-value"]
    assert learning.state is F.FrontierState.REJECTED_NO_LEARNING_VALUE, learning.reason
    assert len({rival.observation for rival in learning.proposal.rival_outcomes}) == 1
    assert len({rival.then_option for rival in learning.proposal.rival_outcomes}) == 2, (
        "the no-learning-value fixture also selects one option, so it cannot "
        "isolate the learning gate")
    has_decision, _ = F.decision_value(learning.proposal)
    assert has_decision, "the learning fixture's decision gate is already shut"


def test_a_question_that_cannot_flip_a_decision_is_rejected(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Every rival selects one option, so no finding could change what we do."""
    board_object, admitted = board
    item = admitted["no-decision-value"]

    assert item.state is F.FrontierState.REJECTED_NO_DECISION_VALUE, item.reason
    assert "no decision value" in item.reason
    selected = {rival.then_option for rival in item.proposal.rival_outcomes}
    assert len(selected) == 1, selected
    assert item.frontier_id not in {other.frontier_id
                                    for other in board_object.active_queue()}
    assert item.frontier_id in {other.frontier_id
                                for other in board_object.inactive()}


def test_a_question_that_cannot_teach_anything_is_rejected(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Every rival predicts one observation, so no evidence could separate them."""
    board_object, admitted = board
    item = admitted["no-learning-value"]

    assert item.state is F.FrontierState.REJECTED_NO_LEARNING_VALUE, item.reason
    assert "no learning value" in item.reason
    observations = {rival.observation for rival in item.proposal.rival_outcomes}
    assert len(observations) == 1, observations
    assert item.frontier_id not in {other.frontier_id
                                    for other in board_object.active_queue()}


def test_the_rejections_are_a_decision_and_not_a_ranking() -> None:
    """Correct the one defect and the same question becomes active.

    This is what makes the rejection a decision rather than a function that always
    says no: the *only* difference between the rejected record and the admitted one
    is the rival that made it valueless. If a queue sorted on a score, fixing one
    field would move the item up that score; here it changes its state.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)

    rejected = F.Frontier().propose(AF.to_proposal(records["no-decision-value"]))
    assert rejected.state is F.FrontierState.REJECTED_NO_DECISION_VALUE

    fixed = copy.deepcopy(records["no-decision-value"])
    # One rival now selects the other option, so a finding could flip the choice
    # — and its observation differs, so the question could teach something.
    fixed["rival_outcomes"][1] = {
        "outcome_id": "before_export",
        "if_learned": "The note was written before the export was pulled.",
        "then_option": "contemporaneous",
        "observation": "The note's timestamp field is earlier than the export's.",
    }
    admitted = F.Frontier().propose(AF.to_proposal(fixed))
    assert admitted.state is F.FrontierState.ACTIVE, admitted.reason


def test_the_learning_rejection_is_not_the_decision_rejection(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """The two reasons are distinct, and each record carries only its own.

    A question whose rivals select different options but predict one observation
    has learning value zero and decision value one. Neither rejection may stand in
    for the other, or a reader cannot tell which defect to fix.
    """
    _, admitted = board

    learning = admitted["no-learning-value"]
    assert learning.state is F.FrontierState.REJECTED_NO_LEARNING_VALUE, learning.reason
    selected = {rival.then_option for rival in learning.proposal.rival_outcomes}
    assert len(selected) >= 2, (
        "the learning-value fixture also has one option selected, so it cannot "
        f"isolate the learning rejection: {selected}")

    decision = admitted["no-decision-value"]
    assert decision.state is F.FrontierState.REJECTED_NO_DECISION_VALUE
    observations = {rival.observation for rival in decision.proposal.rival_outcomes}
    assert len(observations) >= 2, (
        "the decision-value fixture also has one observation, so it cannot "
        f"isolate the decision rejection: {observations}")


def test_every_inactive_item_carries_a_reason(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """No inactive proposal is reasonless, and the queue reports counts by state.

    `queue()` raises rather than printing an unexplained row, so this asserts both
    the report and the invariant behind it.
    """
    board_object, _ = board
    report = board_object.queue()
    assert report["counts"]["total"] == len(board_object.items)
    assert report["counts"]["active"] == len(report["active"])
    for payload in report["inactive"]:
        assert payload["state"]["reason"].strip(), payload["frontier_id"]
        assert payload["state"]["value"] != "active"
        assert payload["state"]["value"] != F.FrontierState.ACTIVE
    assert set(report["counts"]["by_state"]) == {str(state)
                                                 for state in F.FrontierState}


def test_the_active_queue_is_the_active_state_and_not_a_ranking(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Membership is the state; a blocked or rejected item is not merely last."""
    board_object, admitted = board
    active = board_object.active_queue()
    assert {item.frontier_id for item in active} == {
        item.frontier_id for item in board_object.items
        if item.state is F.FrontierState.ACTIVE}
    assert all(item.active for item in active)
    assert not any(item.state is F.FrontierState.DUPLICATE for item in active)
    assert len(active) < len(board_object.items), (
        "every proposal is active, so the queue proves nothing")


# --------------------------------------------------------------------------
# Pins
# --------------------------------------------------------------------------

def test_a_pinned_duplicate_is_kept_and_the_finding_is_recorded(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """A pin outranks the dedupe rule, and does not hide it.

    A person who pinned a question has said "keep this". So a pinned restatement
    stays in the queue — and the duplicate finding is still attached, because
    deleting the finding would be the frontier pretending it saw nothing.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)

    board_object = F.Frontier()
    original = board_object.propose(AF.to_proposal(records["open-question"]))
    assert original.state is F.FrontierState.ACTIVE

    paraphrase = AF.to_proposal(records["duplicate-paraphrase"])
    pinned_id = F.derive_id(paraphrase)
    pin = F.pin_frontier(pinned_id, "dev-dave",
                         "the client asked this exact question in the kickoff")
    item = board_object.propose(paraphrase, pins=(pin,))

    assert item.state is F.FrontierState.ACTIVE, item.reason
    assert item.duplicate_of == original.frontier_id, item.duplicate_of
    assert item.matched is not None and item.matched.duplicate
    assert "pinned" in item.reason
    assert item.frontier_id in {other.frontier_id
                                for other in board_object.active_queue()}
    assert any(held == pin for held in item.pins)

    # And the pin is preserved on the record a consumer reads.
    payload = item.to_payload()
    assert payload["pins"] == [pin.as_json()]
    assert payload["duplicate_of"] == original.frontier_id


def test_a_pinned_node_takes_its_claim_off_the_table() -> None:
    """The other kind of pin: hold the node, and questions aimed at it are out.

    `pin_node` is keyed by revision, so this also asserts a pin on revision 4 says
    nothing about revision 5 — a different claim, and a different question.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    proposal = AF.to_proposal(records["paid-exception-time"])

    board_object = F.Frontier()
    pin = board_object.pin_node(proposal.target.node_id, proposal.target.revision,
                                pinned_by="dev-dave",
                                reason="the labor definition was settled with the client")
    item = board_object.propose(proposal)
    assert item.state is F.FrontierState.REJECTED_PINNED_TARGET, item.reason
    assert "dev-dave" in item.reason
    assert item.frontier_id not in {other.frontier_id
                                    for other in board_object.active_queue()}

    # A proposal against the next revision is not covered by the pin.
    later = copy.deepcopy(records["paid-exception-time"])
    later["target"] = dict(later["target"], revision=5)
    later["question"] = (
        "At revision five, does the rescue's full twenty-six minutes still exceed "
        "the ordinary packets' desk minutes?")
    admitted = F.Frontier(node_pins={(proposal.target.node_id, 4): pin}).propose(
        AF.to_proposal(later))
    assert admitted.state is F.FrontierState.ACTIVE, admitted.reason


def test_a_node_pin_placed_after_admission_still_withdraws_the_question() -> None:
    """A pin works whichever order it arrives in.

    A hold that only works if it was placed before the question is a hold the user
    cannot rely on: they read the queue, then pin, and the item they pinned would
    stay. `apply_node_pins()` is the re-evaluation, and it only ever demotes — a
    pin is a refusal and cannot promote a rejected proposal.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    proposal = AF.to_proposal(records["paid-exception-time"])

    board_object = F.Frontier()
    item = board_object.propose(proposal)
    assert item.state is F.FrontierState.ACTIVE

    pin, changed = board_object.pin_node_and_apply(
        proposal.target.node_id, proposal.target.revision,
        pinned_by="dev-dave", reason="the labor definition was settled with the client")
    assert [entry.frontier_id for entry in changed] == [item.frontier_id]
    assert item.state is F.FrontierState.REJECTED_PINNED_TARGET, item.state
    assert "dev-dave" in item.reason
    assert item.frontier_id not in {other.frontier_id
                                    for other in board_object.active_queue()}

    # A rejected proposal is not promoted by a pin either.
    rejected = F.Frontier().propose(AF.to_proposal(records["no-decision-value"]))
    rejected_board = F.Frontier()
    rejected_board.items.append(rejected)
    rejected_board.pin_node(proposal.target.node_id, 4, pinned_by="dev-dave",
                            reason="settled")
    assert rejected_board.apply_node_pins() == []
    assert rejected.state is F.FrontierState.REJECTED_NO_DECISION_VALUE


def test_a_frontier_pin_protects_an_item_from_a_later_node_pin() -> None:
    """A question pin outranks a node pin on the same item.

    Both are people; the one who pinned *this question* has spoken about it
    specifically, and the specific hold is the one that survives.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    proposal = AF.to_proposal(records["paid-exception-time"])
    pin = F.pin_frontier(F.derive_id(proposal), "dev-dave",
                         "the client asked this exact question")
    board_object = F.Frontier()
    item = board_object.propose(proposal, pins=(pin,))
    assert item.state is F.FrontierState.ACTIVE

    board_object.pin_node(proposal.target.node_id, proposal.target.revision,
                          pinned_by="reviewer-2", reason="do not touch this claim")
    assert board_object.apply_node_pins() == []
    assert item.state is F.FrontierState.ACTIVE


def test_the_activation_refusal_carries_the_operators_own_words() -> None:
    """`refuses` is not decoration: it appears in the message a caller records."""
    challenge = O.get("challenge")
    message = challenge.activation.refusal("verified_observation", 3, "challenge")
    assert message is not None
    assert "verified observation" in message
    assert "challenge" in message
    assert "It declines:" in message
    for stated in challenge.activation.refuses:
        assert stated in message, (stated, message)

    decompose = O.get("decompose")
    no_evidence = decompose.activation.refusal("hypothesis", 0, "decompose")
    assert no_evidence is not None
    assert "at least 1 piece" in no_evidence


def test_a_pin_survives_and_can_be_revoked_by_identity() -> None:
    """Pins are additive, never silently removed, and revoked only by exact match."""
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    board_object = F.Frontier()
    proposal = AF.to_proposal(records["open-question"])
    board_object.propose(proposal)

    frontier_id = proposal and F.derive_id(proposal)
    kept = F.pin_frontier(frontier_id, "dev-dave", "asked by the client")
    other = F.pin_frontier(frontier_id, "reviewer-2", "I want to see the answer")
    board_object.items[-1].pins = (kept, other)

    assert board_object.revoke_pin(kept)
    assert board_object.items[-1].pins == (other,)
    assert not board_object.revoke_pin(kept), "a revoked pin was revoked twice"

    node_pin = F.pin_node("n-1", "dev-dave", "settled")
    board_object.pin_node("n-1", 3, pinned_by=node_pin.pinned_by,
                          reason=node_pin.reason)
    assert board_object.node_is_pinned("n-1", 3) == node_pin
    assert board_object.node_is_pinned("n-1", 4) is None


def test_a_pin_never_makes_a_valueless_question_active() -> None:
    """A pin keeps a question; it does not invent a fork.

    The pin rule is about deletion, not about value: a question whose rivals all
    select one action is still rejected when pinned, because a person cannot pin a
    decision into existence.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    proposal = AF.to_proposal(records["no-decision-value"])
    pin = F.pin_frontier(F.derive_id(proposal), "dev-dave", "keep it visible")
    item = F.Frontier().propose(proposal, pins=(pin,))
    assert item.state is F.FrontierState.REJECTED_NO_DECISION_VALUE, item.reason
    assert item.pins, "the pin was dropped along with the proposal"


# --------------------------------------------------------------------------
# The operator registry
# --------------------------------------------------------------------------

def test_the_registry_holds_decompose_challenge_and_compare() -> None:
    """The three operators the ticket names, each fully declared."""
    assert O.registered_ids() == ("challenge", "compare", "decompose")
    for operator in O.OPERATORS:
        assert operator.activation.statuses, operator.operator_id
        assert operator.inputs, operator.operator_id
        assert operator.evidence_required, operator.operator_id
        assert operator.output is O.OutputShape.FRONTIER_ITEM
        assert operator.description.strip(), operator.operator_id
        assert operator.changes_decisions, operator.operator_id


def test_every_operator_declares_a_fixture_that_exists_and_scores_it() -> None:
    """The ticket's "evaluation fixture" clause, checked against the filesystem.

    An operator whose declared fixture does not exist has not declared how it
    would be scored. `EvaluationFixture` carries the id and the path only; the
    prompt and the decision set live in the file, and `resolve()` refuses a missing
    file, a mismatched id, or a fixture that scores nothing.
    """
    for operator in O.OPERATORS:
        declared = operator.evaluation_fixture
        assert (ROOT / declared.path).exists(), (
            f"{operator.operator_id}: {declared.path} is missing")

        payload = declared.resolve(ROOT)
        assert payload["fixture_id"] == declared.fixture_id
        assert payload["question"].strip(), operator.operator_id
        assert payload["acceptable_decisions"], operator.operator_id
        assert payload["critical_errors"], operator.operator_id
        assert payload["case_id"].startswith("accounting."), payload["case_id"]
        # The fixture asks its question about documents that exist in the packet.
        assert payload["documents"], operator.operator_id

        # And its question exercises the operator: the activation applies to the
        # claim the fixture's case carries, and the fixture's evidence matches
        # what the operator requires.
        kinds = {str(kind) for kind in operator.evidence_required}
        assert kinds, operator.operator_id
        if operator.operator_id is O.OperatorId.CHALLENGE:
            assert "rival" in kinds and "discriminator" in kinds
        if operator.operator_id is O.OperatorId.COMPARE:
            assert "rival" in kinds

        subject = O.Subject(claim=payload["question"], status="hypothesis",
                            evidence_count=len(payload["documents"]))
        assert operator.activation.applies(subject.status, subject.evidence_count), (
            f"{operator.operator_id} does not apply to its own fixture")


def test_a_fixture_whose_declared_id_disagrees_with_its_file_is_refused() -> None:
    """The declaration and the artifact cannot drift apart silently.

    A path that resolves to a different fixture is worse than a missing one: the
    operator would claim to be scored by one question and be scored by another.
    """
    broken = O.EvaluationFixture("fixture.decompose.paid-exception-time",
                                 "evals/cases/accounting/operators/challenge.json")
    with pytest.raises(Exception) as raised:
        broken.resolve(ROOT)
    assert "fixture_id" in str(raised.value)
    assert "challenge" in str(raised.value)

    missing = O.EvaluationFixture("fixture.decompose.paid-exception-time",
                                  "evals/cases/accounting/operators/absent.json")
    with pytest.raises(Exception) as raised:
        missing.resolve(ROOT)
    assert "does not exist" in str(raised.value)


def test_a_proposal_from_an_operator_that_does_not_apply_is_refused() -> None:
    """An operator whose activation excludes this subject is a call-site error.

    Not a rejected frontier item: the registry says which subjects each operator
    works on, and a proposal that ignores that was never a frontier question —
    it is a `challenge` put to a measurement, which no evidence could answer.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    record = copy.deepcopy(records["open-question"])
    record["target"] = dict(record["target"], epistemic_status="verified_observation",
                            revision=9)
    record["question"] = (
        "Does a verified observation still need a rival explanation put against it?")
    with pytest.raises(Exception) as raised:
        F.Frontier().propose(AF.to_proposal(record))
    message = str(raised.value)
    assert "challenge" in message
    assert "verified observation" in message


def test_an_unregistered_operator_is_refused_by_name() -> None:
    """The registry is the only source of ids, and it says so with a message."""
    with pytest.raises(Exception) as raised:
        O.get("speculate")
    message = str(raised.value)
    assert "speculate" in message
    assert "registered" in message
    for known in ("challenge", "compare", "decompose"):
        assert known in message


def test_an_operator_refuses_a_subject_it_does_not_work_on() -> None:
    """Activation is a predicate with a reason, in both directions.

    A verified observation is not something a challenge can be put to, and the
    report says so rather than returning an empty list nobody can explain.
    """
    verified = O.Subject(claim="The desk recorded eight minutes on P19.",
                         status="verified_observation", evidence_count=3)
    report = {row["operator_id"]: row for row in O.activation_report(verified)}
    assert report["decompose"]["applies"] is False
    assert report["challenge"]["applies"] is False
    assert "verified observation" in report["challenge"]["reason"]

    hypothesis = O.Subject(claim="The rescue was cheap.", status="hypothesis",
                           evidence_count=2)
    applies = {row["operator_id"] for row in O.activation_report(hypothesis)
               if row["applies"]}
    assert applies == {"decompose", "challenge", "compare"}, applies


def test_an_operator_whose_evidence_requirement_is_skipped_is_refused() -> None:
    """The operator's registration is what a proposal is held to.

    A `challenge` proposal that declares no rival and no discriminator is not a
    challenge; the refusal names the missing kinds rather than rejecting the
    proposal later for looking wrong.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    record = copy.deepcopy(records["open-question"])
    record["evidence_needs"] = [
        need for need in record["evidence_needs"]
        if need["kind"] not in {"rival", "discriminator"}]
    with pytest.raises(Exception) as raised:
        AF.to_proposal(record)
    message = str(raised.value)
    assert "challenge" in message
    assert "rival" in message and "discriminator" in message


def test_a_proposal_records_the_operator_that_produced_it(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """Each frontier item names a registered operator, and the registry round-trips."""
    _, admitted = board
    used = {str(item.proposal.operator_id) for item in admitted.values()}
    assert used == {"decompose", "challenge", "compare"}, used
    payload = O.registry_json()
    assert payload["schema_version"] == O.SCHEMA_VERSION
    assert [row["operator_id"] for row in payload["operators"]] == [
        "decompose", "challenge", "compare"]
    assert payload["epistemic_order"] == list(O.EPISTEMIC)


def test_the_operator_epistemic_order_is_the_repositorys() -> None:
    """One vocabulary, not two: the registry and the domain agree exactly."""
    from axiom.domain.commands import EPISTEMIC as DOMAIN_EPISTEMIC

    assert O.EPISTEMIC == DOMAIN_EPISTEMIC, (O.EPISTEMIC, DOMAIN_EPISTEMIC)
    assert F.EPISTEMIC == DOMAIN_EPISTEMIC


# --------------------------------------------------------------------------
# The item's own invariants
# --------------------------------------------------------------------------

def test_a_topic_is_not_a_frontier_item() -> None:
    """Each structural refusal, on a real field, with its own message.

    Six defects, six messages. A record that failed only because it was missing a
    key would prove nothing about the shape the ticket demands.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    base = copy.deepcopy(records["paid-exception-time"])

    cases = {
        "question": ("Paid time.", "question"),
        "objective": ("Look in.", "objective"),
        "reopen": ("", "reopen"),
        "rivals": ([], "rival"),
        "needs": ([], "evidence"),
    }
    for name, (value, expected) in cases.items():
        record = copy.deepcopy(base)
        if name == "reopen":
            record["reopen_condition"] = value
        elif name == "rivals":
            record["rival_outcomes"] = value
        elif name == "needs":
            record["evidence_needs"] = value
        else:
            record[name] = value
        with pytest.raises(Exception) as raised:
            AF.to_proposal(record)
        assert expected in str(raised.value), (name, str(raised.value))

    # A target without a revision is a label, not an object revision.
    broken = copy.deepcopy(base)
    broken["target"] = dict(broken["target"], revision=0)
    with pytest.raises(Exception) as raised:
        AF.to_proposal(broken)
    assert "revision" in str(raised.value)

    # A rival that selects an option the decision does not offer changes nothing.
    broken = copy.deepcopy(base)
    broken["rival_outcomes"][0]["then_option"] = "do_nothing"
    with pytest.raises(Exception) as raised:
        AF.to_proposal(broken)
    assert "do_nothing" in str(raised.value)

    # A decision with one option is not a decision.
    broken = copy.deepcopy(base)
    broken["decision"]["options"] = broken["decision"]["options"][:1]
    with pytest.raises(Exception) as raised:
        AF.to_proposal(broken)
    assert "at least two" in str(raised.value)


def test_a_duplicate_id_is_stable_for_one_question_and_differs_for_a_paraphrase() -> None:
    """The id is derived, so identity and similarity are separate questions.

    The same question asked twice lands on one id; a paraphrase lands on another.
    That is exactly why the similarity measure has to exist, and asserting it here
    stops anyone "fixing" dedupe by normalising the id.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    base = AF.to_proposal(records["paid-exception-time"])

    assert F.derive_id(base) == F.derive_id(AF.to_proposal(records["paid-exception-time"]))
    paraphrase = AF.to_proposal(copy.deepcopy(records["duplicate-paraphrase"]))
    original = AF.to_proposal(records["open-question"])
    assert F.derive_id(paraphrase) != F.derive_id(original)
    assert F.similarity(paraphrase.question, original.question).duplicate


def test_a_rejected_question_is_not_open_for_duplication() -> None:
    """Restating a dead question is a fresh proposal, not a duplicate of a rejection.

    `_nearest_open` skips rejected and duplicate items, so the same question asked
    after the first was thrown out is judged on its merits — which is what lets a
    later revision of it be admitted when the defect is fixed.
    """
    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    board_object = F.Frontier()

    first = board_object.propose(AF.to_proposal(records["no-decision-value"]))
    assert first.state is F.FrontierState.REJECTED_NO_DECISION_VALUE

    fixed = copy.deepcopy(records["no-decision-value"])
    fixed["rival_outcomes"][1] = {
        "outcome_id": "before_export",
        "if_learned": "The note was written before the export was pulled.",
        "then_option": "contemporaneous",
        "observation": "The note's timestamp field is earlier than the export's.",
    }
    second = board_object.propose(AF.to_proposal(fixed))
    assert second.state is F.FrontierState.ACTIVE, second.reason
    assert second.duplicate_of is None


# --------------------------------------------------------------------------
# The contract, and the committed fixture
# --------------------------------------------------------------------------

def test_the_contract_checker_enforces_the_frontier_shape() -> None:
    """The gate the ticket names also fails when the shape is broken.

    `packages/contracts/generate.py --check` is what CI runs. This calls its
    frontier check directly — on the real file, and on a copy whose evidence need
    stops separating `obtainable` from `authority` — so the claim is a test rather
    than a sentence.
    """
    import generate  # noqa: E402  (path inserted above)

    assert generate.check_frontier_schema() == []

    schema = _schema()
    del schema["$defs"]["EvidenceNeed"]["properties"]["authority"]
    schema["$defs"]["EvidenceNeed"]["required"].remove("authority")
    mutated = ROOT / "packages" / "contracts" / "frontier-item.mutated.json"
    original = generate.FRONTIER_SCHEMA
    try:
        mutated.write_text(json.dumps(schema, indent=2), encoding="utf-8")
        generate.FRONTIER_SCHEMA = mutated
        drift = generate.check_frontier_schema()
    finally:
        generate.FRONTIER_SCHEMA = original
        mutated.unlink(missing_ok=True)
    assert drift, "an EvidenceNeed without an authority field passed the check"
    assert "authority" in " ".join(drift)


def test_the_contract_ties_the_conditional_fields_to_their_states(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """A blocked item names its blockage; a duplicate names what it restates.

    Three mutations, three contract failures. Without them, `blocked_on` and
    `duplicate_of` would be optional prose that a payload could omit while its
    state claimed otherwise — a record whose verdict and evidence disagree.
    """
    _, admitted = board

    blocked = copy.deepcopy(admitted["missing-evidence"].to_payload())
    blocked.pop("blocked_on")
    assert _validate(blocked), "a blocked payload with no blockage passed"

    active = copy.deepcopy(admitted["paid-exception-time"].to_payload())
    active["blocked_on"] = [{"need_id": "x", "failure": "authority_missing",
                             "detail": "a blockage on an active item"}]
    assert _validate(active), "an active payload carrying a blockage passed"

    duplicate = copy.deepcopy(admitted["duplicate-paraphrase"].to_payload())
    duplicate.pop("duplicate_of")
    assert _validate(duplicate), "a duplicate with no target passed"


def test_the_contract_rejects_a_payload_carrying_an_undeclared_field(
        board: tuple[F.Frontier, dict[str, F.FrontierItem]]) -> None:
    """`additionalProperties: false` is what makes the schema a contract."""
    _, admitted = board
    payload = copy.deepcopy(admitted["paid-exception-time"].to_payload())
    payload["confidence"] = "high"
    errors = _validate(payload)
    assert errors, "an undeclared field passed the schema"
    assert any("confidence" in error for error in errors), errors


def test_the_fixture_exercises_every_registered_operator_and_several_statuses(
        fixture: dict[str, Any]) -> None:
    """The fixture is a scenario, not one operator's demo.

    All three operators appear, and the targets span more than one epistemic
    status — a fixture where every claim is a `hypothesis` would never exercise
    the activation gate that makes `challenge` refuse a measurement.
    """
    operators_used = {record["operator_id"] for record in fixture["records"]}
    assert operators_used == {"decompose", "challenge", "compare"}, operators_used

    statuses = {record["target"]["epistemic_status"] for record in fixture["records"]}
    assert len(statuses) >= 3, statuses
    for status in statuses:
        assert status in O.EPISTEMIC, status

    revisions = {record["target"]["revision"] for record in fixture["records"]}
    assert len(revisions) >= 2, (
        f"every record targets one revision ({revisions}), so the fixture cannot "
        "show that a target is a revision rather than a node")


def test_the_committed_fixture_is_the_one_the_tests_run() -> None:
    """The fixture file is real Accounting material, not a test literal.

    Asserted structurally: it names the published case, quotes the published open
    question verbatim, and every record targets a node on the one notebook and
    branch. A fixture that drifted into an invented scenario would fail here.
    """
    fixture = AF.load(ROOT)
    case = json.loads((ROOT / "evals" / "cases" / "accounting" / "case.json")
                      .read_text(encoding="utf-8"))
    assert fixture["case_id"] == case["case_id"]
    assert fixture["open_question"] == case["unresolved_question"]
    packet = json.loads((ROOT / "evals" / "cases" / "accounting" / "source_pack.json")
                        .read_text(encoding="utf-8"))
    sources = {source["source_key"] for source in packet["sources"]}
    cited = {need["source"] for record in fixture["records"]
             for need in record["evidence_needs"]}
    assert any(key in " ".join(cited) for key in sources), sorted(sources)
    for record in fixture["records"]:
        assert record["target"]["notebook_id"] == fixture["notebook_id"]
        assert record["target"]["branch_id"] == fixture["branch_id"]
        assert record["target"]["revision"] >= 1


def test_the_fixture_quotes_the_packets_own_figures() -> None:
    """The records that matter cite the packet's real numbers, not invented ones.

    Eight and eighteen on P19, twelve and nine on P17 and P18: the paid
    exception-time arithmetic the ticket's VERIFY clause is about. If those
    numbers were invented the clause would be proven about a scenario nobody has.
    """
    packet = json.loads((ROOT / "evals" / "cases" / "accounting" / "source_pack.json")
                        .read_text(encoding="utf-8"))
    log = next(source["body"] for source in packet["sources"]
               if source["source_key"] == "S-LOG")
    for row in ("P17 | complete | accepted | ordinary | 12 | 0",
                "P18 | complete | accepted | ordinary | 9 | 0",
                "P19 | missing signed schedule | accepted | staff rescue | 8 | 18",
                "P20 | missing signed schedule | waiting | open | 7 | not recorded"):
        assert row in log, row

    fixture = AF.load(ROOT)
    records = AF.records_by_clause(fixture)
    exception = json.dumps(records["paid-exception-time"])
    assert "eighteen" in exception and "eight" in exception
    assert "twenty-six" in exception
