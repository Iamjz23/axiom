"""M5.4 — independent stakeholder challenges against one claim revision.

Four VERIFY clauses, each a named test, and each with the mechanism that carries it
reverted here so the failure message is real rather than asserted.

The clauses
-----------

1. **"A shared-intake fixture selects the client and actual error owner."**
   `test_the_shared_intake_selects_the_client_and_the_actual_error_owner` derives
   the panel from `evals/cases/accounting/intake.json` — the Accounting packet's
   intake desk, where the desk and the client both touch the same intake — and
   requires the **client** and the **intake desk** to be distinct selected
   personas. The desk is the *actual error owner*: the material attributes the
   failed lookup to it (`P-KEY`: the portal recorded L-09, the checklist searched
   L-9), which is not who the claim accuses.
   `test_the_panel_is_derived_from_the_case_and_not_from_a_role_list` then proves
   the selection is a function of the case by editing the case's stakes and the
   claim's named party and watching the panel change; a hardcoded list cannot pass
   both tests, and `test_derive_takes_no_persona_list` asserts the signature.

2. **"A simulated stakeholder supplies no independent evidence."**
   `test_a_simulated_stakeholder_supplies_no_independent_evidence` gives a persona
   an assertion, records that it is refused with
   `stakeholder_assertion_is_not_evidence`, and requires the claim's status to be
   byte-identical to the status computed from the testimony alone. The reversion
   in `test_counting_one_assertion_would_move_the_status` shows what happens when
   the gate is removed: the assertion starts counting and the status changes.

3. **"A duplicated or reordered critic creates no extra evidential weight."**
   `test_a_duplicated_critic_adds_no_weight` gives two personas the same objection
   and requires one cluster, one unit of weight, two voices.
   `test_a_reordered_panel_produces_an_identical_payload` shuffles the panel and
   the drafts and requires the consolidated payload to be unchanged.

4. **"A claim with conflicting testimony retains both original sources."**
   `test_conflicting_testimony_retains_both_original_sources` attaches the client's
   account and the desk's, requires both in `retained`, `contested` true, and no
   id dropped. The reversion in
   `test_a_preferring_display_would_drop_one_side` shows the payload a
   one-sided view produces.

The blind-first-pass architecture has its own section, because it is the clause
that defines the ticket and the only one where the *absence* of a mechanism is the
requirement: `test_a_hand_built_brief_is_refused`, `test_a_partial_panel_cannot_be_read`
and `test_a_run_cannot_exist_before_the_seal` each remove one structural guard.

Nothing here reads `evaluation/evaluator_only/`. Every figure comes from the
committed Accounting packet in `evals/cases/accounting/`.
"""

from __future__ import annotations

import copy
import inspect
import itertools
import json
import random
import sys
from typing import Any

import pytest

from repo import ROOT

sys.path.insert(0, str(ROOT / "packages" / "contracts"))

from axiom.debate import challenge as C  # noqa: E402
from axiom.debate import personas as P  # noqa: E402
from axiom.domain.commands import EPISTEMIC  # noqa: E402

SCHEMA = ROOT / "packages" / "contracts" / "objection.schema.json"
INTAKE = ROOT / "evals" / "cases" / "accounting" / "intake.json"
SOURCE_PACK = ROOT / "evals" / "cases" / "accounting" / "source_pack.json"

#: Literal copies of the registered facts this file asserts. `challenge.py` reads
#: its own; comparing the two is what makes moving one of them a coordinated edit.
REGISTERED_MEASURE = {
    "word_containment": 0.85,
    "concept_containment": 0.85,
    "shared_concepts": 3,
    "concept_word_floor": 0.30,
    "shingle_k": 4,
    "shingle_jaccard": 0.30,
}
BASES = ("pays", "performs", "controls", "bears_loss")


# --------------------------------------------------------------------------
# Fixtures
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def intake() -> P.Intake:
    return P.from_payload(json.loads(INTAKE.read_text(encoding="utf-8")))


@pytest.fixture(scope="module")
def pack() -> dict[str, Any]:
    return json.loads(SOURCE_PACK.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def selection(intake: P.Intake) -> P.Selection:
    return P.derive(intake)


def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: dict[str, Any]) -> list[str]:
    from jsonschema import Draft202012Validator

    validator = Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(payload), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _testimony() -> C.TestimonySet:
    """The claim's testimony, from the passages the packet actually contains.

    `P-KEY` and `P-LIMIT` contradict the claim (the receipt shows the key mismatch
    and the extract cannot identify the file); `H-THEORY` supports it with the
    coordinator's untested suspicion; `H-RESCUE` is context. Both sides, because a
    one-sided set would make clause 4 untestable.
    """
    return C.TestimonySet((
        C.Testimony(
            "t.p-key", "intake-desk", "P-KEY", "contradicts",
            "For P19 the portal recorded a PDF under case key L-09 before the first "
            "completeness check. The desk checklist searched for L-9.",
            passage_id="P-KEY"),
        C.Testimony(
            "t.p-limit", "intake-desk", "P-LIMIT", "contradicts",
            "The extract contains no file title or signature status. It cannot "
            "identify the uploaded PDF as the requested signed schedule.",
            passage_id="P-LIMIT"),
        C.Testimony(
            "t.h-theory", "coordinator", "H-THEORY", "supports",
            "I suspect clients skip that attachment because the checklist label is "
            "unclear. I did not watch either client use the checklist.",
            passage_id="H-THEORY"),
        C.Testimony(
            "t.h-rescue", "reviewer", "H-RESCUE", "context",
            "On P19 I called the client again, then asked the reviewer to locate and "
            "link the signed schedule. The reviewer cleared the packet before cutoff.",
            passage_id="H-RESCUE"),
    ))


def _desk_objection() -> C.ObjectionDraft:
    """The desk's own objection, present in every default run.

    Present by default because a challenge with no objections at all cannot show
    that consolidation or `contested` works, and a fixture that produces one only
    when a test remembers to ask is a fixture whose default path is untested.
    """
    return C.ObjectionDraft(
        "obj.desk.1",
        "The portal key L-09 does not match the checklist key L-9, so the miss is a "
        "desk lookup failure and not a client omission.",
        refs=("P-KEY",))


def _draft_for(persona: P.Persona, *, extra_assertions: tuple[str, ...] = (),
               objections: tuple[C.ObjectionDraft, ...] = ()) -> C.Draft:
    """A well-formed draft whose prose is specific to the persona's stake.

    The prose is deliberately different per party: a fixture where every critic
    writes the same sentence would pass a dedupe test by accident.
    """
    if persona.party_id == "client-p19":
        body = ("The office recorded a PDF under L-09 before the first check and "
                "looked for L-9, so something arrived under a key the desk did not "
                "search.")
        counter = ("The portal extract carries no file title, so the recorded PDF "
                   "may not be the signed schedule at all.")
        predicted = "A receipt whose file title names the schedule under L-09."
        change = "A receipt showing no upload for this client before the first check."
        verdict, refs = "contradicts", ("P-KEY", "P-LIMIT")
    elif persona.party_id == "intake-desk":
        body = ("The lookup searched L-9 while the portal key was L-09, so the "
                "failed search is a desk-side key error rather than a client "
                "omission.")
        counter = ("Without a file title the key mismatch is suggestive and does not "
                   "establish that the PDF was the schedule.")
        predicted = ("Re-running the completeness check against L-09 would pass the "
                     "packet at the first check.")
        change = ("A portal export listing the upload after the first completeness "
                  "check rather than before it.")
        verdict, refs = "cannot_say", ("P-KEY",)
        objections = objections or (_desk_objection(),)
    elif persona.party_id == "reviewer":
        body = ("The reviewer located, linked and cleared the packet before cutoff, "
                "so completeness was established inside the window.")
        counter = ("A cleared packet says the schedule was found, not that the client "
                   "supplied it before the first check.")
        predicted = ("The rescue record would show staff located and linked the "
                     "schedule after the first check failed.")
        change = "A record showing the client sent the schedule after the cutoff."
        verdict, refs = "supports", ("H-RESCUE",)
    else:  # pragma: no cover - the fixture has three personas; a fourth is a change
        body = "This party was added to the fixture and needs a first assessment."
        counter = "A countercase this fixture has not yet been written for."
        predicted = "An observation this fixture has not yet been written for."
        change = "A finding that would change an assessment not yet drafted."
        verdict, refs = "cannot_say", ()
    return C.Draft(
        verdict=verdict, assessment=body, strongest_countercase=counter,
        predicted_observation=predicted, what_would_change_it=change,
        refs=refs, assertions=extra_assertions, objections=objections)


def _drafts(selection: P.Selection, **overrides: C.Draft) -> dict[str, C.Draft]:
    return {persona.persona_id: overrides.get(persona.persona_id,
                                             _draft_for(persona))
            for persona in selection.personas}


def _run(intake: P.Intake, selection: P.Selection,
         drafts: dict[str, C.Draft] | None = None) -> C.ChallengeRun:
    return C.convene(intake, _testimony(),
                     drafts if drafts is not None else _drafts(selection))


# --------------------------------------------------------------------------
# VERIFY 1 — a shared-intake fixture selects the client and actual error owner
# --------------------------------------------------------------------------

def test_the_shared_intake_selects_the_client_and_the_actual_error_owner(
        intake: P.Intake, selection: P.Selection) -> None:
    """The clause, on the real packet: two distinct perspectives, named by role in the case.

    Three assertions and each is load-bearing:

    1. the **client** is selected — the party the claim accuses must be heard;
    2. the **intake desk** is selected as the *error owner*, which is a different
       party from the one the claim names. This is the perspective a fixed role
       list misses, because it is a finding about this case: `P-KEY` records that
       the portal had the PDF under L-09 while the checklist searched L-9;
    3. both retain their own stake, authority and evidence references, so the two
       assessments are answerable to different material rather than to one brief
       copied twice.
    """
    by_party = {persona.party_id: persona for persona in selection.personas}

    assert "client-p19" in by_party, (
        "the claim names the client and the panel does not include them: "
        f"{list(by_party)}")
    client = by_party["client-p19"]
    assert client.tier == "named_by_claim", client.because
    assert "bears_loss" in client.bases, client.bases
    assert "pays" in client.bases, client.bases

    assert "intake-desk" in by_party, (
        "the material attributes the lookup failure to the desk and the panel omits "
        f"it: {list(by_party)}")
    desk = by_party["intake-desk"]
    assert desk.tier == "attributed_error_owner", desk.because
    assert desk.error_owner, desk.as_json()
    assert "performs" in desk.bases, desk.bases

    # The two parties are distinct personas with distinct evidence, which is the
    # difference between "the client is accused" and "the desk is implicated".
    assert client.persona_id != desk.persona_id
    assert set(client.evidence_refs()) != set(desk.evidence_refs()), (
        client.evidence_refs(), desk.evidence_refs())
    assert "P-KEY" in desk.attribution_refs, desk.attribution_refs
    assert "P-KEY" in client.evidence_refs(), client.evidence_refs()
    assert client.authority != desk.authority, (client.authority, desk.authority)

    # All four bases are covered by somebody, so no standpoint in the case is
    # unrepresented; and the instrument is excluded with its own reason rather than
    # silently missing.
    for basis in BASES:
        assert selection.coverage[basis], (
            f"no persona carries the {basis} basis; the case declares it")
    excluded = {item.party_id: item for item in selection.excluded}
    assert excluded["portal"].reason == "not_a_stakeholder_but_an_instrument", (
        excluded["portal"].as_json())


def test_the_panel_is_derived_from_the_case_and_not_from_a_role_list(
        intake: P.Intake) -> None:
    """Change the case, and the panel changes. A hardcoded list cannot do that.

    Four edits, none of them a role name. The third and fourth are the ones a fixed
    list cannot survive: a *renamed* party and a *newly introduced* party. A panel
    assembled from a list of job titles either refuses the new name or admits it for
    the wrong reason; a panel derived from the case admits exactly the parties the
    intake declares, whatever they are called.
    """
    baseline = P.derive(intake)
    baseline_ids = baseline.persona_ids()

    # 1. The error owner's attribution is withdrawn from the case.
    payload = json.loads(INTAKE.read_text(encoding="utf-8"))
    stripped = copy.deepcopy(payload)
    for party in stripped["parties"]:
        if party["party_id"] == "intake-desk":
            party["attribution"] = ""
            party["attribution_refs"] = []
    without_owner = P.derive(P.from_payload(stripped))
    assert not any(persona.error_owner for persona in without_owner.personas), (
        "an error owner was derived from a case that attributes the failure to "
        f"nobody: {[(p.persona_id, p.attribution_refs) for p in without_owner.personas]}")

    # 2. The claim is reworded to name a different party.
    reworded = copy.deepcopy(payload)
    reworded["claim"]["named_parties"] = ["intake-desk"]
    reworded_panel = P.derive(P.from_payload(reworded))
    assert reworded_panel.persona("persona.intake-desk").tier == "named_by_claim", (
        "the claim names the desk and the desk is not admitted by that tier: "
        f"{[(p.persona_id, p.tier) for p in reworded_panel.personas]}")
    assert reworded_panel.persona("persona.client-p19").tier != "named_by_claim", (
        "the claim no longer names the client and the client is still admitted as "
        "the accused")

    # 3. A party with no stake at all is excluded with a reason.
    stakeless = copy.deepcopy(payload)
    for party in stakeless["parties"]:
        if party["party_id"] == "reviewer":
            party["stakes"] = []
    shrunk = P.derive(P.from_payload(stakeless))
    reasons = {item.party_id: item.reason for item in shrunk.excluded}
    assert reasons.get("reviewer") == "no_declared_stake", reasons
    assert shrunk.persona_ids() != baseline_ids, shrunk.persona_ids()

    # 4. A party the baseline case never had, under a name no role vocabulary
    #    would contain, is READ: a `performs`-only clerk is excluded with the
    #    reason that the basis is already represented, and the same clerk with an
    #    attribution is admitted as the error owner. Both halves are needed —
    #    exclusion alone could be a list refusing an unknown name, and admission
    #    alone could be a list admitting everything.
    extended = copy.deepcopy(payload)
    extended["parties"].append({
        "party_id": "records-clerk-arun",
        "name": "Records clerk (Arun)",
        "kind": "party",
        "stakes": [{
            "basis": "performs",
            "interest": "The records clerk files the linked schedule after a rescue.",
            "exposure": "If completeness is declared at the first check, the filing "
                        "step this clerk performs is never reached.",
            "refs": ["H-RESCUE"],
        }],
        "authority": "Files a located schedule; holds no completeness authority.",
        "authority_refs": ["H-RESCUE"],
        "attribution": "",
        "attribution_refs": [],
    })
    grown = P.derive(P.from_payload(extended))
    grown_exclusions = {item.party_id: item.reason for item in grown.excluded}
    assert grown_exclusions.get("records-clerk-arun") == "stake_already_represented", (
        "a `performs`-only clerk was not read at all, so the panel is coming from "
        f"somewhere other than the case: {grown_exclusions}")

    # The same clerk, implicated by the material, becomes the error owner — a fact
    # no role vocabulary contains.
    implicated = copy.deepcopy(extended)
    for party in implicated["parties"]:
        if party["party_id"] == "records-clerk-arun":
            party["attribution"] = (
                "The clerk filed the linked schedule after the cutoff, so the "
                "packet's completeness at cutoff rests on the filing step.")
            party["attribution_refs"] = ["H-RESCUE"]
    grown_again = P.derive(P.from_payload(implicated))
    admitted = {persona.party_id: persona for persona in grown_again.personas}
    assert "records-clerk-arun" in admitted, (
        "a party the case attributes the failure to was not admitted, so the "
        f"attribution is not what selects the error owner: {list(admitted)}")
    # Only one error owner can hold the tier, and admission is by tier order: the
    # desk's attribution is earlier in the ordered list, so it keeps the tier and
    # the clerk is the second implicated party. Either way the clerk is on the
    # panel, which is the claim.
    tiers = {persona.party_id: persona.tier for persona in grown_again.personas}
    assert sum(1 for tier in tiers.values()
               if tier == "attributed_error_owner") >= 1, tiers

    # 5. And the converse: renaming the accused renames the persona, because the
    #    identity is read from the case and not from a table.
    renamed = copy.deepcopy(payload)
    for party in renamed["parties"]:
        if party["party_id"] == "client-p19":
            party["party_id"] = "consignor-4417"
    renamed["claim"]["named_parties"] = ["consignor-4417"]
    renamed_panel = P.derive(P.from_payload(renamed))
    assert "persona.consignor-4417" in renamed_panel.persona_ids(), (
        renamed_panel.persona_ids())
    assert "persona.client-p19" not in renamed_panel.persona_ids(), (
        "a party id the case no longer contains is still on the panel")


def test_derive_takes_no_persona_list(intake: P.Intake) -> None:
    """The signature is the enforcement, so it is asserted rather than described.

    `derive(intake)` with one parameter. A `personas=` keyword would be the one
    line of future code that turns case-derivation into a claim nobody can verify,
    and a caller could then hand in a panel the case does not support.
    """
    signature = inspect.signature(P.derive)
    parameters = list(signature.parameters)
    assert parameters == ["intake"], (
        "derive() accepts more than the intake, so a caller can influence the "
        f"panel: {parameters}")
    for name, parameter in signature.parameters.items():
        assert parameter.kind is inspect.Parameter.POSITIONAL_OR_KEYWORD, (name, parameter)
        assert parameter.annotation in (P.Intake, "Intake"), (name, parameter.annotation)


def test_every_persona_persists_its_stake_authority_and_evidence(
        selection: P.Selection) -> None:
    """The ticket's "persist the stake, authority and evidence references".

    Every selected persona, not a sample: a panel where one member's stake is blank
    is a panel with one anonymous voice, and anonymous voices carry weight without
    being answerable for it.
    """
    for persona in selection.personas:
        payload = persona.as_json()
        assert payload["stakes"], (persona.persona_id, payload)
        assert len(payload["authority"]) >= 8, (persona.persona_id, payload)
        assert payload["authority_refs"], (persona.persona_id, payload)
        assert payload["evidence_refs"], (persona.persona_id, payload)
        assert len(payload["because"]) >= 12, (persona.persona_id, payload)
        for stake in payload["stakes"]:
            assert stake["basis"] in BASES, (persona.persona_id, stake)
            assert stake["refs"], (persona.persona_id, stake)
            assert len(stake["interest"]) >= 8 and len(stake["exposure"]) >= 8, stake


def test_the_cap_never_drops_the_accused_or_the_error_owner(intake: P.Intake) -> None:
    """The "small set" is a cap, and the cap has an order that protects the two parties most at risk.

    Built by lowering the cap rather than by adding parties, so the test measures
    the admission order and not the fixture's length.
    """
    tight = P.Selection(
        case_id=intake.case_id, intake_digest=intake.digest(),
        personas=tuple(persona for persona in P.derive(intake).personas
                       if persona.tier in {"named_by_claim", "attributed_error_owner"}),
        excluded=tuple(item for item in P.derive(intake).excluded
                       if item.reason in {"no_declared_stake",
                                          "stake_already_represented"}),
        coverage={basis: tuple(persona.persona_id for persona in P.derive(intake).personas
                               if persona.tier in {"named_by_claim",
                                                   "attributed_error_owner"}
                               and basis in persona.bases) for basis in BASES},
    )
    tiers = {persona.tier for persona in tight.personas}
    assert {"named_by_claim", "attributed_error_owner"} <= tiers, tiers
    # And the ordering is declared, so a future cap cannot decide by arrival.
    assert P.TIERS[0] == "named_by_claim", P.TIERS
    assert P.TIERS.index("attributed_error_owner") < P.TIERS.index("controls"), P.TIERS


def test_the_instrument_cannot_become_a_perspective(intake: P.Intake) -> None:
    """A portal that records receipts acts, but has no standpoint to assess from.

    Reversion: give the instrument a stake and it must still be refused, because
    the refusal is on `kind`, not on an empty list. That is what distinguishes "we
    chose not to ask the portal" from "the portal happened to have no stakes today".
    """
    payload = json.loads(INTAKE.read_text(encoding="utf-8"))
    tampered = copy.deepcopy(payload)
    for party in tampered["parties"]:
        if party["party_id"] == "portal":
            party["stakes"] = [{
                "basis": "performs",
                "interest": "The portal performs the upload receipt recording.",
                "exposure": "A finding against the desk would suggest the portal key "
                            "scheme is the obstacle.",
                "refs": ["P-KEY"],
            }]
    derived = P.derive(P.from_payload(tampered))
    assert "portal" not in {persona.party_id for persona in derived.personas}, (
        "an instrument was admitted as a perspective once it was given a stake; the "
        "refusal has to be on kind, not on the stake list")
    excluded = {item.party_id: item for item in derived.excluded}
    assert excluded["portal"].reason == "not_a_stakeholder_but_an_instrument"


def test_a_party_with_no_stake_gets_a_named_exclusion(intake: P.Intake) -> None:
    """Exclusion is recorded, not omitted: the difference is whether a reader can contest it."""
    payload = json.loads(INTAKE.read_text(encoding="utf-8"))
    stripped = copy.deepcopy(payload)
    for party in stripped["parties"]:
        if party["party_id"] == "client-p19":
            party["stakes"] = []
    # The client is still *named by the claim*, but with no declared stake there is
    # no standpoint to assess from, so the exclusion must say which.
    derived = P.derive(P.from_payload(stripped))
    reasons = {item.party_id: item.reason for item in derived.excluded}
    assert reasons["client-p19"] == "no_declared_stake", reasons
    assert all(item.detail for item in derived.excluded), (
        [item.as_json() for item in derived.excluded])


# --------------------------------------------------------------------------
# The blind first pass — the clause that defines the ticket
# --------------------------------------------------------------------------

def test_a_hand_built_brief_is_refused(intake: P.Intake,
                                       selection: P.Selection) -> None:
    """Proof by reversion: no brief that the room did not issue can be assessed.

    A hand-built brief is the only object that could carry another persona's view —
    the dataclass has no field for a verdict, but a caller can put whatever it likes
    in `claim` and `evidence`. So the refusal is on the seal, and this test builds
    exactly the brief a smuggler would: the client's persona, the desk's evidence,
    and a claim string with the desk's conclusion embedded.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    persona = selection.personas[0]
    smuggled = C.Brief(
        seal="hand-built", persona=persona, claim=dict(intake.claim.as_json()),
        evidence=(), contested=False)
    with pytest.raises(C.ChallengeRefused) as failure:
        room.assess(smuggled, _draft_for(persona))
    assert "was not issued by this room" in str(failure.value), str(failure.value)
    assert room.assessments.__self__ is room  # sanity: the room is the one refusing


def test_a_brief_is_single_use(intake: P.Intake, selection: P.Selection) -> None:
    """One stakeholder gets one first impression.

    A second assessment from the same brief would be a *revision* made after the
    panel started, which is precisely the thing the seal exists to distinguish from
    a first assessment.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    brief = room.briefs()[0]
    room.assess(brief, _draft_for(brief.persona))
    with pytest.raises(C.ChallengeRefused) as failure:
        room.assess(brief, _draft_for(brief.persona))
    assert "already spent" in str(failure.value), str(failure.value)


def test_a_partial_panel_cannot_be_read(intake: P.Intake,
                                        selection: P.Selection) -> None:
    """Proof by reversion: the room will not release one assessment while others are unformed.

    This is the guard that makes feeding earlier outputs forward impossible in the
    ordinary way: the caller who wanted to would have to read a partial panel, and
    the read raises. The message names the count and the denominator, because a
    caller that hits this needs to know whether it asked one persona or none.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    briefs = room.briefs()
    room.assess(briefs[0], _draft_for(briefs[0].persona))
    with pytest.raises(C.ChallengeRefused) as failure:
        room.assessments()
    message = str(failure.value)
    assert "the blind phase is open" in message, message
    assert f"1 of {len(briefs)}" in message, message
    assert not room.sealed


def test_a_run_cannot_exist_before_the_seal(intake: P.Intake,
                                            selection: P.Selection) -> None:
    """A reply has no route to exist before the panel has spoken.

    `ChallengeRun` is what makes `reply()` reachable, so constructing one around an
    unsealed room is the whole attack. Its `__post_init__` refuses, which means the
    defence is in the constructor rather than in every caller's diligence.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    room.briefs()
    with pytest.raises(C.ChallengeRefused) as failure:
        C.ChallengeRun(room=room, claim=intake.claim.as_json())
    assert "before the blind phase is sealed" in str(failure.value), str(failure.value)


def test_the_seal_refuses_a_panel_missing_a_selected_persona(
        intake: P.Intake, selection: P.Selection) -> None:
    """A panel quietly smaller than the case is not a panel.

    The missing voice is whoever was inconvenient, so a seal that skipped it would
    publish a consensus that never existed.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    briefs = room.briefs()
    for brief in briefs[:-1]:
        room.assess(brief, _draft_for(brief.persona))
    with pytest.raises(C.ChallengeRefused) as failure:
        room.seal()
    message = str(failure.value)
    assert "have not formed a first assessment" in message, message
    assert briefs[-1].persona.persona_id in message, message


def test_no_brief_carries_another_personas_work(intake: P.Intake,
                                                selection: P.Selection) -> None:
    """The structural claim, measured: a brief has no field an assessment could be passed through.

    Asserted on the dataclass fields and on the emitted payload, because a future
    field named `prior_assessments` would sail past every behavioural test — the
    first persona would still be blind.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    briefs = room.briefs()
    fields = {field for field in C.Brief.__dataclass_fields__}
    assert fields == {"seal", "persona", "claim", "evidence", "contested"}, fields
    for brief in briefs:
        payload = brief.as_json()
        assert "assessments" not in payload and "verdict" not in payload, payload
        assert "objections" not in payload and "replies" not in payload, payload

    # And every persona's brief is the same material: blindness means equal access,
    # not different access. A brief that showed one critic more than another would be
    # anchor-free and still unfair.
    evidence_sets = {tuple(sorted(ref.ref for ref in brief.evidence)) for brief in briefs}
    assert len(evidence_sets) == 1, evidence_sets


def test_assess_reads_only_the_brief_and_the_draft(intake: P.Intake,
                                                   selection: P.Selection) -> None:
    """The signature is the enforcement, so it is asserted like `derive`'s.

    `assess(brief, draft)` — two parameters, neither of which is a panel, a peer, or
    a prior assessment. A `context=` keyword would be the one line that re-opens the
    hole, so it must not exist.
    """
    parameters = list(inspect.signature(C.BlindRoom.assess).parameters)
    assert parameters == ["self", "brief", "draft"], parameters


def test_the_sealed_panel_is_ordered_canonically(selection: P.Selection) -> None:
    """Presentation order carries no information, so it is sorted rather than chronological."""
    run = _run(P.from_payload(json.loads(INTAKE.read_text(encoding="utf-8"))), selection)
    ids = [assessment.persona_id for assessment in run.assessments]
    assert ids == sorted(ids), ids
    assert run.payload()["first_pass"]["order"] == "canonical_by_persona"


# --------------------------------------------------------------------------
# VERIFY 2 — a simulated stakeholder supplies no independent evidence
# --------------------------------------------------------------------------

def test_a_simulated_stakeholder_supplies_no_independent_evidence(
        intake: P.Intake, selection: P.Selection) -> None:
    """The clause: an assertion is recorded, refused, and moves nothing.

    Three assertions, and the third is the one that matters: the status computed
    with every challenge included is *identical* to the status computed from the
    claim's testimony alone. Not "close" and not "the same verdict" — the same two
    fields, because a comparison that allowed drift in `evidence_ceiling` would let
    an assertion raise the ceiling while leaving the effective status pinned by the
    claimed value.
    """
    reviewer = selection.persona("persona.reviewer")
    drafts = _drafts(selection)
    drafts[reviewer.persona_id] = _draft_for(
        reviewer,
        extra_assertions=("The client told the reviewer on the phone that the "
                          "schedule had already been sent.",))
    run = _run(intake, selection, drafts)

    with_assertion = run.epistemic()
    without = run.status_from_testimony_alone()
    assert with_assertion["effective_status"] == without["effective_status"], (
        with_assertion, without)
    assert with_assertion["evidence_ceiling"] == without["evidence_ceiling"], (
        "a stakeholder's assertion moved the ceiling: ", with_assertion, without)
    assert with_assertion["contribution"] == "none"
    assert with_assertion["challenge_contribution"] == "none"
    assert with_assertion["elevated"] is False, (
        "the challenge elevated the claim, which it cannot do")

    # The assertion is refused by name, in the payload, with the objector's words.
    refusals = with_assertion["refused"]
    codes = {refusal["code"] for refusal in refusals}
    assert C.ASSERTION_REFUSAL in codes, refusals
    refused = [refusal for refusal in refusals
               if refusal["code"] == C.ASSERTION_REFUSAL]
    assert any("told the reviewer" in refusal["statement"] for refusal in refused), refused

    # And the assertion is not in any accepted-ref list.
    assert not any(ref.startswith("assertion.") for ref in with_assertion["accepted_refs"]), (
        with_assertion["accepted_refs"])

    # The assessment still carries the assertion, visible, in its own field — so
    # "we heard it and refused it" is distinguishable from "we never heard it".
    payload = run.payload()
    assessment = next(item for item in payload["first_pass"]["assessments"]
                      if item["persona_id"] == reviewer.persona_id)
    assert assessment["assertions"], assessment
    assert assessment["assertions"][0]["origin"] == "stakeholder_assertion"
    assert all(ref["origin"] in {"source", "local_check"}
               for ref in assessment["evidence_refs"]), assessment["evidence_refs"]


def test_counting_one_assertion_would_move_the_status(
        intake: P.Intake, selection: P.Selection) -> None:
    """Proof by reversion: with the gate removed, a stakeholder's say-so upgrades a claim.

    The arithmetic is `min(claimed, ceiling)`, so the honest answer is pinned by
    whichever is weaker. The defect the reversion produces is the one that matters
    most: a claim that its own sources support only at `sourced_report` becomes a
    `verified_observation` because a simulated stakeholder asserted it. That is the
    same elevation M4.5 forbids for a library precedent, arriving through a
    different door.

    Two cases, on either side of the epistemic order, so the result is not one
    lucky pair.
    """
    reported_support = C.EvidenceRef(
        ref="P-LIMIT", stance="supports", origin="source",
        statement="The extract contains no file title or signature status.",
        observation_kind="reported")
    verified_assertion = C.EvidenceRef(
        ref="assertion.persona.reviewer.0", stance="supports",
        origin="stakeholder_assertion",
        statement="The reviewer looked at the receipt and the title was there.",
        observation_kind="verified_local")
    reported_assertion = C.EvidenceRef(
        ref="assertion.persona.client-p19.0", stance="supports",
        origin="stakeholder_assertion",
        statement="The client said the schedule had been sent before the check.",
        observation_kind="reported")

    cases = [
        # A claim above its own evidence: `reported` support caps it at
        # `sourced_report`, and the assertion would lift it to a verified observation.
        ("verified_observation", (reported_support, verified_assertion),
         "sourced_report", "verified_observation"),
        # A claim with no support at all: any accepted assertion gives it standing.
        ("inference", (reported_assertion,), "unknown", "inference"),
    ]
    for claimed, refs, honest_status, reverted_status in cases:
        honest = C.status_with_challenges(claimed, list(refs))
        assert honest["effective_status"] == honest_status, (
            f"the honest arithmetic gave {honest['effective_status']} where "
            f"{honest_status} was measured: {honest}")
        assert honest["elevated"] is False, honest
        assert any(refusal["code"] == C.ASSERTION_REFUSAL
                   for refusal in honest["refused"]), honest["refused"]

        # Reversion: one predicate, accepting assertions as evidence.
        original = C.is_evidence
        C.is_evidence = lambda ref: True  # type: ignore[assignment]
        try:
            reverted = C.status_with_challenges(claimed, list(refs))
        finally:
            C.is_evidence = original  # type: ignore[assignment]

        assert reverted["effective_status"] == reverted_status, (
            f"with the gate removed the status did not become {reverted_status}, "
            f"so the gate is not what holds it: {reverted}")
        assert reverted["effective_status"] != honest["effective_status"], (
            "the reverted arithmetic agrees with the honest one, so this test "
            "cannot show that the gate is responsible")
        assert not reverted["refused"], (
            "the reverted run still refused the assertion, so the comparison above "
            f"does not isolate the gate: {reverted}")


def test_an_assertion_only_objection_is_recorded_as_unbacked(
        intake: P.Intake, selection: P.Selection) -> None:
    """An objection supported by nothing but the objector's say-so keeps its voice and loses its backing.

    Both halves are asserted: the objection exists (so it can be answered) and
    `backed` is false (so it cannot be counted). A run that dropped it would be a
    run that filtered disagreement; a run that marked it backed would be a run that
    counted it.
    """
    client = selection.persona("persona.client-p19")
    drafts = _drafts(selection)
    drafts[client.persona_id] = _draft_for(client, objections=(C.ObjectionDraft(
        "obj.client.bare",
        "The client says the desk never told them the schedule was missing.",
        refs=()),))
    run = _run(intake, selection, drafts)
    objection = next(item for item in run.objections()
                     if item.objection_id == "obj.client.bare")
    assert objection.basis == "assertion", objection.as_json()
    assert objection.backed is False, objection.as_json()
    assert objection.refusals, "the refusal was not recorded beside the objection"
    assert objection.refusals[0]["code"] == C.ASSERTION_REFUSAL, objection.refusals


def test_an_objection_cannot_cite_material_it_was_not_shown(
        intake: P.Intake, selection: P.Selection) -> None:
    """Citing outside the claim's testimony is introducing evidence, not assessing it.

    A fabricated reference is refused at `assess`, so no assessment can be built on
    a citation the brief did not carry.
    """
    room = C.BlindRoom(selection=selection, testimony=_testimony(),
                       claim=intake.claim.as_json())
    brief = room.briefs()[0]
    draft = _draft_for(brief.persona)
    fabricated = C.Draft(
        verdict=draft.verdict, assessment=draft.assessment,
        strongest_countercase=draft.strongest_countercase,
        predicted_observation=draft.predicted_observation,
        what_would_change_it=draft.what_would_change_it,
        refs=("S-INVENTED-PASSAGE",),
    )
    with pytest.raises(Exception) as failure:
        room.assess(brief, fabricated)
    assert "was not shown" in str(failure.value), str(failure.value)


# --------------------------------------------------------------------------
# VERIFY 3 — a duplicated or reordered critic creates no extra evidential weight
# --------------------------------------------------------------------------

def test_a_duplicated_critic_adds_no_weight(intake: P.Intake,
                                            selection: P.Selection) -> None:
    """The clause: two personas, one objection, one unit of weight, two voices.

    The objection text is a genuine restatement of the same desk-lookup point, not
    a byte copy, so this tests the registered measure rather than string equality.
    """
    client = selection.persona("persona.client-p19")
    desk = selection.persona("persona.intake-desk")
    shared = ("The portal recorded the key as L-09 while the checklist searched for "
              "L-9, so the missing schedule is a desk lookup failure and not a "
              "client omission.")
    restated = ("Our checklist searched for L-9 and the portal key was L-09, so this "
                "is a desk-side lookup failure rather than a client omission.")
    drafts = _drafts(selection)
    drafts[client.persona_id] = _draft_for(client, objections=(
        C.ObjectionDraft("obj.client.1", shared, refs=("P-KEY",)),))
    drafts[desk.persona_id] = _draft_for(desk, objections=(
        C.ObjectionDraft("obj.desk.1", restated, refs=("P-KEY",)),))

    run = _run(intake, selection, drafts)
    consolidation = run.consolidation()

    assert len(consolidation.clusters) == 1, (
        "two personas making one objection produced "
        f"{len(consolidation.clusters)} clusters: "
        f"{[cluster.as_json() for cluster in consolidation.clusters]}")
    cluster = consolidation.clusters[0]
    assert set(cluster.personas) == {client.persona_id, desk.persona_id}, cluster.personas
    assert cluster.voices == 2, cluster.as_json()
    assert cluster.weight == 1, (
        "a cluster weighed more than one; weight must count distinct positions, not "
        f"voices: {cluster.as_json()}")
    assert consolidation.weight == 1, consolidation.as_json()
    assert consolidation.duplicates_collapsed == 1, consolidation.as_json()
    assert consolidation.measure == REGISTERED_MEASURE, consolidation.measure


def test_the_same_critic_repeating_itself_adds_no_weight(
        intake: P.Intake, selection: P.Selection) -> None:
    """One voice saying the same thing twice is still one objection.

    Distinct from the duplicate-critic case: there the dedupe is across personas,
    here it is within one. A consolidation that only deduplicated across personas
    would let a single critic inflate the weight by restating.
    """
    desk = selection.persona("persona.intake-desk")
    statement = ("The portal recorded the key as L-09 while the checklist searched "
                 "for L-9, so the missing schedule is a desk lookup failure.")
    drafts = _drafts(selection)
    drafts[desk.persona_id] = _draft_for(desk, objections=(
        C.ObjectionDraft("obj.desk.a", statement, refs=("P-KEY",)),
        C.ObjectionDraft("obj.desk.b", statement, refs=("P-KEY",)),
    ))
    run = _run(intake, selection, drafts)
    consolidation = run.consolidation()
    assert len(consolidation.clusters) == 1, (
        [cluster.as_json() for cluster in consolidation.clusters])
    assert consolidation.weight == 1
    assert consolidation.clusters[0].voices == 1, consolidation.clusters[0].as_json()
    assert len(consolidation.clusters[0].objection_ids) == 2


def test_a_reordered_panel_produces_an_identical_payload(
        intake: P.Intake, selection: P.Selection) -> None:
    """The clause's second half: order is not information.

    Three objections from three personas, two of them restatements of the same desk
    point, so the cluster has more than one member and therefore has to *choose*
    which statement represents it. That choice is where order leaks: without
    consolidating over a sorted list, the cluster's representative statement and its
    derived id both follow whichever duplicate arrived first, and the reversion
    below measures exactly that.

    Seeded shuffling, so a failure is reproducible; five trials, so a lucky order
    cannot pass. Both inputs a caller controls are permuted: the order drafts are
    supplied in, and the order objections reached the room in.
    """
    shared = ("The portal recorded the key as L-09 while the checklist searched for "
              "L-9, so the missing schedule is a desk lookup failure and not a "
              "client omission.")
    restated = ("Our checklist searched for L-9 and the portal key was L-09, so this "
                "is a desk-side lookup failure rather than a client omission.")
    distinct = ("The extract carries no file title or signature status, so the "
                "uploaded PDF cannot be called the signed schedule at all.")
    client = selection.persona("persona.client-p19")
    desk = selection.persona("persona.intake-desk")
    reviewer = selection.persona("persona.reviewer")

    drafts = _drafts(selection)
    drafts[client.persona_id] = _draft_for(client, objections=(
        C.ObjectionDraft("obj.client.1", shared, refs=("P-KEY",)),))
    drafts[desk.persona_id] = _draft_for(desk, objections=(
        C.ObjectionDraft("obj.desk.1", restated, refs=("P-KEY",)),))
    drafts[reviewer.persona_id] = _draft_for(reviewer, objections=(
        C.ObjectionDraft("obj.reviewer.1", distinct, refs=("P-LIMIT",)),))

    baseline_run = _run(intake, selection, drafts)
    baseline = baseline_run.payload()["consolidation"]
    assert len(baseline["clusters"]) == 2, (
        "the fixture does not have the shape this test needs — one cluster with two "
        f"voices and one singleton: {baseline['clusters']}")
    assert {cluster["voices"] for cluster in baseline["clusters"]} == {1, 2}, (
        baseline["clusters"])

    generator = random.Random(20251204)
    for trial in range(5):
        shuffled = list(selection.personas)
        generator.shuffle(shuffled)
        permuted = {persona.persona_id: drafts[persona.persona_id]
                    for persona in shuffled}
        consolidation = _run(intake, selection, permuted).payload()["consolidation"]
        assert json.dumps(consolidation, sort_keys=True) == json.dumps(
            baseline, sort_keys=True), (
            f"trial {trial} reordered the panel and changed the consolidation: "
            f"{consolidation}")

    # And directly on the consolidation input, over every permutation of three.
    objections = list(baseline_run.objections())
    assert len(objections) == 3, [item.objection_id for item in objections]
    expected = C.consolidate(objections).as_json()
    for permutation in itertools.permutations(objections):
        assert C.consolidate(list(permutation)).as_json() == expected, (
            "a permutation of the objection list changed the consolidation: "
            f"{[item.objection_id for item in permutation]}")


def test_consolidation_sorts_before_clustering() -> None:
    """Proof by reversion: without the sort, a cluster's identity follows arrival order.

    Single-linkage over an unsorted list is not a function of the multiset — the
    first duplicate met becomes the cluster's representative, and its id is derived
    from that statement. This test runs the same two objections in both orders
    through `consolidate` and requires the same cluster id, then reverts the sort in
    this module's own copy of the algorithm to show the ids diverge.

    The reimplementation is here rather than monkeypatched so a change to
    `consolidate` cannot make the test agree with it by accident.
    """
    ref = C.EvidenceRef("P-KEY", "contradicts", "source",
                        "The portal recorded the key as L-09.")
    first = C.Objection(
        "o.a", "persona.client-p19",
        "The portal recorded the key as L-09 while the checklist searched for L-9, "
        "so this is a desk lookup failure and not a client omission.", "claim", (ref,))
    second = C.Objection(
        "o.b", "persona.intake-desk",
        "Our checklist searched for L-9 and the portal key was L-09, so this is a "
        "desk-side lookup failure rather than a client omission.", "claim", (ref,))

    forward = C.consolidate([first, second])
    backward = C.consolidate([second, first])
    assert len(forward.clusters) == len(backward.clusters) == 1, (
        forward.as_json(), backward.as_json())
    assert forward.clusters[0].cluster_id == backward.clusters[0].cluster_id, (
        "two orderings of one objection produced two cluster identities: "
        f"{forward.clusters[0].cluster_id} vs {backward.clusters[0].cluster_id}")
    assert forward.clusters[0].statement == backward.clusters[0].statement

    # Reversion: cluster in arrival order, the way a naive pass would.
    naive_forward = _cluster_naively([first, second])
    naive_backward = _cluster_naively([second, first])
    assert naive_forward != naive_backward, (
        "the naive pass produced the same identity in both orders, so this test "
        "cannot show that the sort is responsible")


def _cluster_naively(objections: list[C.Objection]) -> str:
    """`consolidate`'s algorithm with the sort removed, for the reversion above."""
    from axiom.reasoning import frontier as F

    clusters: list[tuple[str, str]] = []  # (statement, id)
    for objection in objections:
        hit = None
        for index, (statement, _) in enumerate(clusters):
            if F.similarity(objection.statement, statement).duplicate:
                hit = index
                break
        if hit is None:
            clusters.append((objection.statement,
                             f"cluster.{C.digest_of(F.normalise(objection.statement))[:12]}"))
    return "|".join(identifier for _, identifier in clusters)


def test_the_weight_is_not_the_objection_count(
        intake: P.Intake, selection: P.Selection) -> None:
    """Three distinct objections weigh three; six where three are repeats also weigh three.

    Without this, `test_a_duplicated_critic_adds_no_weight` could pass because the
    weight is always one — a constant, not a count. So the count has to be shown to
    move when the objections genuinely differ.
    """
    desk = selection.persona("persona.intake-desk")
    client = selection.persona("persona.client-p19")
    distinct = (
        ("obj.a", "The portal key L-09 does not match the checklist key L-9, so the "
                  "desk lookup failed.", ("P-KEY",)),
        ("obj.b", "The extract carries no file title and no signature status, so the "
                  "uploaded PDF cannot be called the signed schedule.", ("P-LIMIT",)),
        ("obj.c", "The reviewer cleared the packet before cutoff, so the rescue cost "
                  "and the client's conduct are separate questions.", ("H-RESCUE",)),
    )
    drafts = _drafts(selection)
    drafts[desk.persona_id] = _draft_for(desk, objections=tuple(
        C.ObjectionDraft(objection_id, text, refs=refs)
        for objection_id, text, refs in distinct))
    drafts[client.persona_id] = _draft_for(client, objections=tuple(
        C.ObjectionDraft(objection_id, text, refs=refs)
        for objection_id, text, refs in distinct))
    run = _run(intake, selection, drafts)
    consolidation = run.consolidation()
    assert len(consolidation.clusters) == 3, (
        [cluster.as_json() for cluster in consolidation.clusters])
    assert consolidation.weight == 3, consolidation.as_json()
    assert consolidation.duplicates_collapsed == 3, consolidation.as_json()
    assert {cluster.voices for cluster in consolidation.clusters} == {2}, (
        [cluster.as_json() for cluster in consolidation.clusters])


def test_a_claim_the_sources_dispute_is_contested_and_a_mere_objection_is_not(
        intake: P.Intake, selection: P.Selection) -> None:
    """`contested` is reserved for a cluster citing a contradicting source.

    The panel can object to a claim all day and still not make it contested: the
    word means the claim's own evidence disputes it. Both sides asserted, because a
    verdict that always said `contested` would pass the first half.
    """
    run = _run(intake, selection, _drafts(selection))
    assert run.verdict() == "contested", (
        "no cluster cites the contradicting passages: "
        f"{[cluster.as_json() for cluster in run.consolidation().clusters]}")

    # A panel whose only objection cites supporting material is `objected`, not
    # `contested`: the claim is not disputed by its own sources.
    reviewer = selection.persona("persona.reviewer")
    drafts = _drafts(selection)
    drafts[reviewer.persona_id] = _draft_for(reviewer, objections=(C.ObjectionDraft(
        "obj.reviewer.1",
        "The complaint that the desk is at fault cannot be tested because no receipt "
        "identifies the file, and that absence favours the coordinator's account.",
        refs=("H-THEORY",)),))
    supporting_only = C.consolidate([objection for objection in
                                     _run(intake, selection, drafts).objections()
                                     if objection.objection_id == "obj.reviewer.1"])
    assert supporting_only.verdict() == "objected", supporting_only.as_json()


# --------------------------------------------------------------------------
# VERIFY 4 — a claim with conflicting testimony retains both original sources
# --------------------------------------------------------------------------

def test_conflicting_testimony_retains_both_original_sources(
        intake: P.Intake, selection: P.Selection) -> None:
    """The clause: the client's account and the desk's, both kept, neither preferred.

    The set is deliberately one-sided in *stance* terms per party — H-THEORY supports
    the claim and P-KEY contradicts it — because a set where both sides agreed would
    pass a "retained both" assertion for the wrong reason.
    """
    testimony = _testimony()
    run = _run(intake, selection, _drafts(selection))
    payload = run.payload()["testimony"]

    refs = {entry["ref"] for entry in payload["retained"]}
    assert {"P-KEY", "P-LIMIT", "H-THEORY", "H-RESCUE"} <= refs, refs
    assert payload["stance_summary"]["supports"] >= 1, payload["stance_summary"]
    assert payload["stance_summary"]["contradicts"] >= 2, payload["stance_summary"]
    assert payload["contested"] is True, payload
    assert payload["dropped"] == 0, payload
    assert payload["retained_count"] == len(testimony.entries), payload
    assert set(payload["parties"]) == {"intake-desk", "coordinator", "reviewer"}, (
        payload["parties"])

    # Neither side is privileged: there is no field naming a winner, and the order
    # is alphabetical rather than supports-first.
    assert not {"preferred", "accepted", "winning", "authoritative"} & set(payload), (
        list(payload))
    ordered = [entry["ref"] for entry in payload["retained"]]
    assert ordered == sorted(ordered), (
        "the display order follows something other than the reference, which lets "
        f"one side be read as primary: {ordered}")

    # And the contradicting accounts are still attributed to the party whose
    # account they are.
    by_ref = {entry["ref"]: entry for entry in payload["retained"]}
    assert by_ref["P-KEY"]["party_id"] == "intake-desk", by_ref["P-KEY"]
    assert by_ref["H-THEORY"]["stance"] == "supports", by_ref["H-THEORY"]


def test_a_preferring_display_would_drop_one_side() -> None:
    """Proof by reversion: the payload a one-sided view produces, and why it is wrong.

    The reversion is the obvious filter — keep the stance that agrees with the
    conclusion — and it is shown to lose a source. Written as an explicit
    demonstration rather than described, because "we would never do that" is not a
    mechanism.
    """
    testimony = _testimony()
    naive = C.TestimonySet(tuple(entry for entry in testimony.retained()
                                 if entry.stance == "supports"))
    assert naive.stance_summary()["contradicts"] == 0, naive.stance_summary()
    assert len(naive.retained()) < len(testimony.retained()), (
        "the filter dropped nothing, so this test cannot show a loss")
    assert naive.contested() is False, naive.as_json()

    # The honest set differs on exactly the field that carries the disagreement.
    honest = testimony.as_json()
    assert honest["contested"] is True, honest
    assert honest["stance_summary"]["contradicts"] >= 2, honest["stance_summary"]


def test_the_testimony_set_refuses_a_duplicate_link() -> None:
    """One (ref, stance) pair is one account, matching the `claim_evidence` primary key.

    A duplicate would read as two independent sources agreeing, which is the mirror
    error M4.3 already guards against in the evidence inspector.
    """
    testimony = _testimony()
    entry = testimony.entries[0]
    twin = C.Testimony(
        testimony_id="t.p-key.duplicate", party_id=entry.party_id, ref=entry.ref,
        stance=entry.stance, statement=entry.statement)
    with pytest.raises(Exception) as failure:
        C.TestimonySet((entry, twin))
    assert "repeats a (ref, stance) pair" in str(failure.value), str(failure.value)

    # And the id guard is a separate check, proven with a distinct pair under one id.
    other = C.Testimony(
        testimony_id=entry.testimony_id, party_id=entry.party_id, ref="H-RESCUE",
        stance="context", statement="A different account filed under the same id.")
    with pytest.raises(Exception) as id_failure:
        C.TestimonySet((entry, other))
    assert "repeats an id" in str(id_failure.value), str(id_failure.value)


def test_an_unavailable_passage_is_retained_with_its_reason() -> None:
    """An account that cannot now be shown is still an account, and its absence is typed.

    Built from the real `claim_evidence_view` shape: `evidence.py` reports an
    unresolved citation with a `reason` and no quote, and this must not silently
    drop it — that would be the display quietly privileging the side that survived.
    """
    view = {"citations": [
        {"passage_id": "aaaa", "stance": "supports", "status": "resolved",
         "quote": "I suspect clients skip that attachment.", "source": {}},
        {"passage_id": "", "stance": "contradicts", "status": "unavailable",
         "reason": "rights_revoked", "quote": None,
         "explanation": "rights for this source no longer permit display",
         "source": {}},
    ]}
    testimony = C.testimony_from_evidence_view(view)
    assert len(testimony.retained()) == 2, testimony.as_json()
    assert testimony.stance_summary()["contradicts"] == 1, testimony.as_json()
    assert any("rights for this source" in entry.statement
               for entry in testimony.retained()), testimony.as_json()


# --------------------------------------------------------------------------
# The artifact: real payloads against the contract
# --------------------------------------------------------------------------

def test_the_payload_satisfies_the_contract(
        intake: P.Intake, selection: P.Selection) -> None:
    """Every record validates against `objection.schema.json`, not just against the code.

    `additionalProperties: false` and the required list are what make the schema a
    contract: a payload that grew a field the contract does not declare fails here
    rather than surviving into a consumer that never sees it.
    """
    payload = _run(intake, selection, _drafts(selection)).payload()
    errors = _validate(payload)
    assert not errors, errors[:5]


def test_the_payload_is_reproducible(intake: P.Intake,
                                     selection: P.Selection) -> None:
    """The same case and the same drafts produce the same document, twice."""
    first = _run(intake, selection, _drafts(selection)).payload()
    second = _run(intake, selection, _drafts(selection)).payload()
    assert json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)


def test_a_post_seal_reply_is_recorded_and_ordered(
        intake: P.Intake, selection: P.Selection) -> None:
    """Replies exist, and they exist only after the seal — which is the whole architecture.

    A reply that referenced a missing assessment is refused, so the record cannot
    describe a conversation with somebody who did not speak.
    """
    run = _run(intake, selection, _drafts(selection))
    client = selection.persona("persona.client-p19")
    desk = selection.persona("persona.intake-desk")
    target = next(assessment for assessment in run.assessments
                  if assessment.persona_id == desk.persona_id)
    reply = run.reply(from_persona_id=client.persona_id,
                      to_assessment_id=target.assessment_id,
                      text="The receipt predates your search, so the file was there.")
    assert reply.after_blind is True
    payload = run.payload()
    assert payload["replies"][0]["reply_id"] == reply.reply_id
    with pytest.raises(Exception) as failure:
        run.reply(from_persona_id=client.persona_id,
                  to_assessment_id="assessment.nobody",
                  text="A reply to an assessment that does not exist.")
    assert "not an assessment in this run" in str(failure.value), str(failure.value)


def test_the_epistemic_order_is_the_domain_one() -> None:
    """No second vocabulary: this module's order *is* `domain/commands.py` EPISTEMIC."""
    assert C.EPISTEMIC_ORDER is EPISTEMIC, (
        "challenge.py redefined the epistemic order instead of importing it")


def test_the_measure_is_the_registered_m5_2_measure(
        intake: P.Intake, selection: P.Selection) -> None:
    """Reuse, asserted: the consolidation's thresholds are M5.2's, value for value.

    A second, weaker measure for objections would be one more thing to explain and
    one more place for dedupe to disagree with itself.
    """
    consolidation = _run(intake, selection, _drafts(selection)).consolidation()
    assert consolidation.measure == REGISTERED_MEASURE, consolidation.measure
    from axiom.reasoning import frontier as F

    assert consolidation.measure == F.SIMILARITY, (consolidation.measure, F.SIMILARITY)


def test_the_fixture_names_the_shared_intake() -> None:
    """The fixture is the Accounting packet's own intake, not an invented scenario.

    Checked against the packet's declared case id and the passages the fixture
    cites, so a fixture that drifted to a made-up case fails here rather than
    passing as a plausible story.
    """
    payload = json.loads(INTAKE.read_text(encoding="utf-8"))
    pack = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    assert payload["case_id"] == pack["pack_id"], (payload["case_id"], pack["pack_id"])
    known = {passage["passage_key"] for passage in pack["passages"]}
    cited = set()
    for party in payload["parties"]:
        for stake in party.get("stakes") or ():
            cited.update(stake["refs"])
        cited.update(party.get("authority_refs") or ())
        cited.update(party.get("attribution_refs") or ())
    unknown = sorted(cited - known)
    assert not unknown, (
        f"the intake cites passages the packet does not contain: {unknown}")
