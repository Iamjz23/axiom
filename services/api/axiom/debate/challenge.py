"""M5.4 — gather independent first assessments, then share replies.

The clause that defines this ticket
-----------------------------------

    Generate independent first assessments against a selected claim revision
    BEFORE sharing replies.

Read as an architecture requirement, that sentence is one invariant: **no persona's
assessment may be produced from another persona's assessment.** If the second
critic can see the first, the exercise measures anchoring and politeness rather
than judgement, and every downstream number is a measurement of social influence.
So this module does not "generate them in a loop and pass earlier outputs along".
It makes that shape unrepresentable:

* a `Brief` is the *only* input an assessment may be produced from, and a `Brief`
  is frozen and has **no field capable of holding an assessment, an objection or a
  reply**. There is nothing to pass forward even if a caller tried;
* a `Brief` cannot be assembled by hand. It carries a single-use token issued by
  `BlindRoom.briefs()`, and `BlindRoom.assess()` spends the token. A hand-built
  brief — the only way to smuggle another persona's view in — is refused by name;
* during the blind phase `BlindRoom.assessments()` **raises**. The room will not
  hand back what it has collected until `seal()`, so a caller cannot read the
  partial panel and feed it into the next draft;
* `seal()` refuses while any selected persona has not assessed, so the panel
  cannot quietly shrink to the critics who agreed;
* `Reply` exists only on `ChallengeRun`, which is constructed only by a sealed
  room. There is no code path from an unsealed room to a reply.

Each of those is reverted in `test_m5_4.py` and the real failure message recorded.

A stakeholder is not a source
-----------------------------

A model playing a stakeholder produces words, not observations. So an assessment
carries two different kinds of reference and never lets one become the other:

* `evidence_refs` — passages and claim-evidence links the critic was *shown*,
  each with its stored stance. Citing one is pointing at the claim's own evidence,
  which is legitimate and is exactly what a challenge should do;
* `assertions` — things the stakeholder says ("the client told me they sent it").
  These are recorded, visible, and refused as evidence with the code
  `stakeholder_assertion_is_not_evidence`.

The epistemic arithmetic is the same two-guard shape M4.5 used for the library: a
refusal at the gate (an assertion is filtered out and counted) and a status that
is computed from cited evidence alone. `status_with_challenges()` exists so a
caller can prove the two agree: passing every objection and assertion changes
nothing.

Objection weight is a set, not a sequence
-----------------------------------------

The registered M5.2 similarity measure is reused rather than a weaker ad-hoc one:
an objection is short prose about the same material as a frontier question, which
is exactly the scale that measure was registered for, and reusing it means a
duplicate objection is caught by the same three channels as a duplicate question.
Thresholds travel with the consolidation in the payload so a reader can argue with
the measurement.

Weight is the number of *clusters*, not the number of objections or the number of
voices:

* two personas making one objection are one objection;
* one persona filing the same objection twice is one objection;
* the list is canonicalised (sorted before clustering) and the payload is sorted
  afterwards, so a shuffled panel produces byte-identical consolidation.

Conflicting testimony keeps both sides
--------------------------------------

When the client says the file was sent and the desk says it was never received,
the claim has two sources and neither is the winner. `TestimonySet` retains every
entry, reports `stance_summary` and `contested`, and has no field that names a
preferred side — there is nowhere for a display to read "the accepted account"
from. The panel's briefs are built from that set, so no critic is handed one side
of the disagreement and asked to judge it.
"""

from __future__ import annotations

import hashlib
import unicodedata
from dataclasses import dataclass, field, replace
from typing import Any, Iterable, Sequence

from ..domain.commands import EPISTEMIC
from ..domain.errors import invalid_operation
from ..reasoning import frontier as F
from .personas import MAX_PERSONAS, Intake, Persona, Selection, derive

SCHEMA_VERSION = 1

#: Where a reference came from. `stakeholder_assertion` is in the set so it can be
#: *recorded and refused*, not so it can be used: `is_evidence()` names it.
EVIDENCE_ORIGINS: tuple[str, ...] = (
    "source", "local_check", "stakeholder_assertion",
)

#: The origins that can support or contradict a claim. Stated once; the gate and
#: the arithmetic both read it, so they cannot drift.
EVIDENCE_ORIGINS_ACCEPTED: frozenset[str] = frozenset({"source", "local_check"})

STANCES: tuple[str, ...] = ("supports", "contradicts", "context")

#: Observation kinds, matching `claim_evidence.observation_kind`. A `reported`
#: citation is somebody's account; `verified_local` is this system's own check.
OBSERVATION_KINDS: tuple[str, ...] = ("reported", "verified_local")

#: The status a kind of citation can support at most. `context` supports nothing:
#: background material is not a reason to believe a claim.
OBSERVATION_CEILING: dict[str, str] = {
    "reported": "sourced_report",
    "verified_local": "verified_observation",
}

#: A stakeholder's verdict on the claim, in the closed vocabulary the record uses.
VERDICTS: tuple[str, ...] = ("supports", "contradicts", "cannot_say")

#: Why a reference was not counted as evidence. One code, because there is one
#: mistake: a simulated voice offering its own words as a source.
ASSERTION_REFUSAL = "stakeholder_assertion_is_not_evidence"
UNSHOWN_REFUSAL = "reference_not_shown_to_this_persona"

#: How a challenge relates to the claim, after consolidation. Ordered by how much
#: the record asks a reader to do.
CHALLENGE_VERDICTS: tuple[str, ...] = ("contested", "objected", "unrefuted")

#: The repository's epistemic order, imported from the one place it is defined
#: (`domain/commands.py`). `test_m5_4.py` asserts this object *is* that tuple, so a
#: local redefinition — which is how two vocabularies start — fails immediately.
EPISTEMIC_ORDER: tuple[str, ...] = EPISTEMIC


def normalise(text: str) -> str:
    folded = unicodedata.normalize("NFKC", text)
    return " ".join(folded.split()).lower()


def digest_of(value: Any) -> str:
    return hashlib.sha256(repr(value).encode("utf-8")).hexdigest()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise invalid_operation(message)


class ChallengeRefused(RuntimeError):
    """A challenge step that would have broken the blind-first-pass invariant."""


def rank(status: str) -> int:
    """Strength of an epistemic status, from the repository's own order."""
    if status not in EPISTEMIC_ORDER:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return len(EPISTEMIC_ORDER) - 1 - EPISTEMIC_ORDER.index(status)


def weakest(statuses: Iterable[str]) -> str:
    values = list(statuses)
    if not values:
        return "unknown"
    return min(values, key=rank)


# --------------------------------------------------------------------------
# References: what may be cited, and what may not
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class EvidenceRef:
    """One thing the claim's own material says, with its stored stance.

    `origin` is the field that makes the refusal possible: a passage is a source's
    words, a `local_check` is this system's own measurement, and a
    `stakeholder_assertion` is a voice with nothing behind it.
    """

    ref: str
    stance: str
    origin: str
    statement: str
    observation_kind: str = "reported"

    def __post_init__(self) -> None:
        _require(bool(self.ref.strip()),
                 "an evidence reference needs an address; an unreferenced "
                 "statement cannot be checked")
        _require(self.stance in STANCES,
                 f"stance must be one of {STANCES}; got {self.stance!r}")
        _require(self.origin in EVIDENCE_ORIGINS,
                 f"evidence origin must be one of {EVIDENCE_ORIGINS}; got "
                 f"{self.origin!r}")
        _require(self.observation_kind in OBSERVATION_KINDS,
                 f"observation kind must be one of {OBSERVATION_KINDS}; got "
                 f"{self.observation_kind!r}")
        _require(bool(self.statement.strip()),
                 f"{self.ref} carries no statement; a reference with no content is "
                 "a pointer a reader cannot follow")

    def as_json(self) -> dict[str, Any]:
        return {"ref": self.ref, "stance": self.stance, "origin": self.origin,
                "statement": self.statement,
                "observation_kind": self.observation_kind}


def is_evidence(ref: EvidenceRef) -> bool:
    """Whether this reference may count for or against the claim.

    The exact precedent is M4.5's `is_target_evidence`: a reference is evidence
    only if it is *about the world* and *about the claim*. A stakeholder's own
    assertion fails the first test, so it is recorded and refused rather than
    silently ignored.
    """
    return ref.origin in EVIDENCE_ORIGINS_ACCEPTED


def assertion_refusal(ref: EvidenceRef) -> dict[str, Any] | None:
    """The refusal for a reference that cannot be evidence, or None.

    A dict, not a boolean, so the reason travels: "the objection was ignored" and
    "the objection's only support was the objector's own say-so" are different
    facts and only one of them is honest.
    """
    if is_evidence(ref):
        return None
    return {
        "code": ASSERTION_REFUSAL,
        "ref": ref.ref,
        "origin": ref.origin,
        "statement": ref.statement,
        "message": (
            f"{ref.ref} is a simulated stakeholder's assertion, not a source. A "
            "party arguing a claim is not evidence for it, in either direction: "
            "counting the assertion would let the same model manufacture both the "
            "objection and the corroboration."),
    }


# --------------------------------------------------------------------------
# Testimony: what the claim's sources actually say, both sides kept
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Testimony:
    """One source's account, attached to one claim revision with a stance.

    `party_id` is the party whose account it is (the client, the desk), which is
    what lets a later reader see that the disagreement is *between parties* rather
    than between two anonymous documents.
    """

    testimony_id: str
    party_id: str
    ref: str
    stance: str
    statement: str
    source_id: str = ""
    passage_id: str = ""
    observation_kind: str = "reported"

    def __post_init__(self) -> None:
        _require(bool(self.testimony_id.strip()),
                 "testimony needs an id; two accounts of one shift must be "
                 "distinguishable in the record")
        _require(self.stance in STANCES,
                 f"stance must be one of {STANCES}; got {self.stance!r}")
        _require(bool(self.ref.strip()) and bool(self.statement.strip()),
                 f"testimony {self.testimony_id!r} needs a reference and a "
                 "statement; an account with neither is a rumour")

    def as_ref(self) -> EvidenceRef:
        return EvidenceRef(ref=self.ref, stance=self.stance, origin="source",
                           statement=self.statement,
                           observation_kind=self.observation_kind)

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "testimony_id": self.testimony_id, "party_id": self.party_id,
            "ref": self.ref, "stance": self.stance,
            "statement": self.statement,
            "observation_kind": self.observation_kind,
        }
        if self.source_id:
            payload["source_id"] = self.source_id
        if self.passage_id:
            payload["passage_id"] = self.passage_id
        return payload


@dataclass(frozen=True)
class TestimonySet:
    """Every source's account of the claim, none of them dropped.

    There is deliberately no `preferred`, no `accepted` and no `winning` field. A
    display that wanted to show one side as *the* account has nothing to read: the
    only views are `retained()` (all of them, stably ordered), `stance_summary()`
    (counts, not a verdict) and `contested()` (whether more than one side exists).

    `dropped` is a field rather than an absence so a future edit that filters
    something has to say so in a place a test reads.
    """

    entries: tuple[Testimony, ...]

    def __post_init__(self) -> None:
        ids = [entry.testimony_id for entry in self.entries]
        _require(len(set(ids)) == len(ids),
                 f"the testimony set repeats an id: {ids}. Two records under one "
                 "id would let a merge hide one of them.")
        keys = [(entry.ref, entry.stance) for entry in self.entries]
        _require(len(set(keys)) == len(keys),
                 f"the testimony set repeats a (ref, stance) pair: {keys}. The "
                 "database refuses that too (`claim_evidence` primary key), and a "
                 "duplicate here would read as two independent accounts.")

    def retained(self) -> tuple[Testimony, ...]:
        """Every entry, in a stable order that is neither stance nor party.

        Sorted by reference then stance: alphabetical rather than `supports` first,
        so the display order cannot be read as a ranking of the accounts.
        """
        return tuple(sorted(self.entries, key=lambda entry: (entry.ref, entry.stance)))

    def stance_summary(self) -> dict[str, int]:
        return {stance: sum(1 for entry in self.entries if entry.stance == stance)
                for stance in STANCES}

    def parties(self) -> tuple[str, ...]:
        return tuple(sorted({entry.party_id for entry in self.entries}))

    def contested(self) -> bool:
        """Whether the sources disagree, which is a fact about them and not a verdict."""
        summary = self.stance_summary()
        return summary["supports"] > 0 and summary["contradicts"] > 0

    def refs(self) -> tuple[str, ...]:
        return tuple(entry.ref for entry in self.retained())

    def for_party(self, party_id: str) -> tuple[Testimony, ...]:
        return tuple(entry for entry in self.retained() if entry.party_id == party_id)

    def as_json(self) -> dict[str, Any]:
        return {
            "retained": [entry.as_json() for entry in self.retained()],
            "stance_summary": self.stance_summary(),
            "parties": list(self.parties()),
            "contested": self.contested(),
            "dropped": 0,
            "retained_count": len(self.entries),
        }


def testimony_from_evidence_view(view: dict[str, Any], *,
                                 party_of: dict[str, str] | None = None
                                 ) -> TestimonySet:
    """Read a `claim_evidence_view` payload into a testimony set.

    The bridge between the database's `claim_evidence` rows and this module: a
    resolved citation becomes one entry with its stored stance, and an *unresolved*
    one becomes an entry too — an account that cannot currently be shown is still
    an account the claim relies on, and `evidence.py` already reports its typed
    reason. Silently dropping it here would be the display quietly privileging the
    surviving side.
    """
    party_of = party_of or {}
    entries = []
    for citation in view.get("citations") or []:
        passage_id = str(citation.get("passage_id") or "")
        ref = passage_id or f"{citation.get('reason', 'unavailable')}:{len(entries)}"
        source = citation.get("source") or {}
        quote = citation.get("quote")
        statement = quote or citation.get("explanation") or "an account that cannot now be shown"
        party = party_of.get(passage_id) or party_of.get(str(source.get("source_id"))) or "unattributed"
        entries.append(Testimony(
            testimony_id=f"{ref}:{citation.get('stance')}",
            party_id=party,
            ref=ref,
            stance=citation.get("stance", "context"),
            statement=statement,
            source_id=str(source.get("source_id") or ""),
            passage_id=passage_id,
            observation_kind=(citation.get("observation") or {}).get("kind", "reported"),
        ))
    return TestimonySet(tuple(entries))


# --------------------------------------------------------------------------
# The brief: the only input an assessment may be produced from
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Brief:
    """One persona's isolated packet.

    Structurally incapable of carrying another persona's view: there is no field
    for an assessment, an objection, a reply or a verdict, and `seal` (a single-use
    token issued by `BlindRoom.briefs()`) makes a hand-built instance unusable. The
    dataclass is frozen so nothing can be attached to it after issue.

    `evidence` is the claim's testimony, both sides, for every persona: a brief
    that showed only the supporting side would be an argument, not a brief.
    """

    seal: str
    persona: Persona
    claim: dict[str, Any]
    evidence: tuple[EvidenceRef, ...]
    contested: bool

    def refs(self) -> tuple[str, ...]:
        return tuple(sorted({ref.ref for ref in self.evidence}))

    def stance_of(self, ref: str) -> str | None:
        for item in self.evidence:
            if item.ref == ref:
                return item.stance
        return None

    def as_json(self) -> dict[str, Any]:
        return {
            "persona_id": self.persona.persona_id,
            "claim": dict(self.claim),
            "evidence": [ref.as_json() for ref in self.evidence],
            "contested": self.contested,
        }


# --------------------------------------------------------------------------
# What a stakeholder produces
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ObjectionDraft:
    """One objection as the stakeholder states it, with the refs they point at."""

    objection_id: str
    statement: str
    refs: tuple[str, ...] = ()
    target: str = "claim"

    def __post_init__(self) -> None:
        _require(len(normalise(self.statement)) >= 12,
                 f"objection {self.objection_id!r} is {self.statement!r}; an "
                 "objection shorter than a sentence is a reaction, and a reaction "
                 "cannot be answered")
        _require(bool(self.target.strip()),
                 f"objection {self.objection_id!r} targets nothing; an objection "
                 "aimed at no claim, stake or assessment cannot be resolved")


@dataclass(frozen=True)
class Draft:
    """A stakeholder's first assessment, as supplied once and never revised blind.

    Every field the ticket asks to persist is here or on the persona: the stake and
    authority come from the derived persona, the evidence references from `refs`,
    and the predicted observation, strongest countercase and change condition are
    the three fields that make the assessment falsifiable.

    `assertions` is separate from `refs` on purpose. A ref is something the critic
    was shown; an assertion is something the critic says. Keeping them in different
    fields is what stops the second from being counted as the first.
    """

    verdict: str
    assessment: str
    strongest_countercase: str
    predicted_observation: str
    what_would_change_it: str
    refs: tuple[str, ...] = ()
    objections: tuple[ObjectionDraft, ...] = ()
    assertions: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _require(self.verdict in VERDICTS,
                 f"a stakeholder's verdict must be one of {VERDICTS}; got "
                 f"{self.verdict!r}")
        for name in ("assessment", "strongest_countercase", "predicted_observation",
                     "what_would_change_it"):
            value = getattr(self, name)
            _require(len(normalise(value)) >= 12,
                     f"a first assessment needs a {name}; {value!r} is a placeholder. "
                     "An assessment whose author did not say what would change it is "
                     "a position, not a judgement.")
        for assertion in self.assertions:
            _require(len(normalise(assertion)) >= 8,
                     f"assertion {assertion!r} is too short to record meaningfully")


@dataclass(frozen=True)
class FirstAssessment:
    """One persona's assessment, sealed before any other was shared."""

    assessment_id: str
    persona_id: str
    persona_name: str
    verdict: str
    assessment: str
    stake: tuple[dict[str, Any], ...]
    authority: str
    authority_refs: tuple[str, ...]
    evidence_refs: tuple[EvidenceRef, ...]
    assertions: tuple[EvidenceRef, ...]
    strongest_countercase: str
    predicted_observation: str
    what_would_change_it: str
    objections: tuple["Objection", ...] = ()

    def as_json(self) -> dict[str, Any]:
        return {
            "assessment_id": self.assessment_id,
            "persona_id": self.persona_id,
            "persona_name": self.persona_name,
            "verdict": self.verdict,
            "assessment": self.assessment,
            "stake": [dict(item) for item in self.stake],
            "authority": self.authority,
            "authority_refs": list(self.authority_refs),
            "evidence_refs": [ref.as_json() for ref in self.evidence_refs],
            "assertions": [ref.as_json() for ref in self.assertions],
            "strongest_countercase": self.strongest_countercase,
            "predicted_observation": self.predicted_observation,
            "what_would_change_it": self.what_would_change_it,
        }


@dataclass(frozen=True)
class Objection:
    """One recorded objection: who made it, at what, and on what it rests.

    `backed` is a measurement, not a mood: it is true when at least one *admissible*
    reference supports it. `basis` names whether the objection rests on the claim's
    evidence (`evidence`), on the objector's own say-so (`assertion`), or on nothing
    (`none`), because those are three different strengths of objection and the
    record has to say which one it holds.
    """

    objection_id: str
    persona_id: str
    statement: str
    target: str
    refs: tuple[EvidenceRef, ...]
    refusals: tuple[dict[str, Any], ...] = ()

    @property
    def admitted_refs(self) -> tuple[EvidenceRef, ...]:
        return tuple(ref for ref in self.refs if is_evidence(ref))

    @property
    def basis(self) -> str:
        if self.admitted_refs:
            return "evidence"
        if self.refs:
            return "assertion"
        return "none"

    @property
    def backed(self) -> bool:
        return bool(self.admitted_refs)

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "objection_id": self.objection_id,
            "persona_id": self.persona_id,
            "statement": self.statement,
            "target": self.target,
            "basis": self.basis,
            "backed": self.backed,
            "refs": [ref.as_json() for ref in self.refs],
            "admitted_refs": [ref.ref for ref in self.admitted_refs],
        }
        if self.refusals:
            payload["refusals"] = [dict(item) for item in self.refusals]
        return payload


@dataclass(frozen=True)
class Reply:
    """A reply, which exists only after the blind phase is sealed."""

    reply_id: str
    from_persona_id: str
    to_assessment_id: str
    text: str
    after_blind: bool = True

    def as_json(self) -> dict[str, Any]:
        return {"reply_id": self.reply_id,
                "from_persona_id": self.from_persona_id,
                "to_assessment_id": self.to_assessment_id,
                "text": self.text, "after_blind": self.after_blind}


# --------------------------------------------------------------------------
# The blind room
# --------------------------------------------------------------------------

@dataclass
class BlindRoom:
    """Holds the panel open until every first assessment is sealed.

    The room owns the briefs and the recorded assessments, and its three methods
    are the whole protocol:

    * `briefs()` issues one single-use brief per persona. There is no parameter and
      no way to ask for a brief that carries anything another persona produced.
    * `assess(brief, draft)` records one persona's assessment. It spends the
      brief's seal, refuses a brief it did not issue, refuses a second assessment
      for the same persona, and never reads `self._assessments` while building the
      result — so the only inputs are the brief and the draft.
    * `seal()` closes the blind phase, refusing while a selected persona has not
      assessed, and returns the sealed set in a canonical order.

    `assessments()` raises until `seal()`. That is the check that makes the partial
    panel unreadable, and it is deliberately a `ChallengeRefused` rather than a
    quiet empty list: an empty list is indistinguishable from "nobody has assessed
    yet" and would be silently passed into the next draft.
    """

    selection: Selection
    testimony: TestimonySet
    claim: dict[str, Any]
    max_personas: int = 5
    _issued: dict[str, str] = field(default_factory=dict, repr=False)
    _spent: set[str] = field(default_factory=set, repr=False)
    _assessments: list[FirstAssessment] = field(default_factory=list, repr=False)
    _objections: list[Objection] = field(default_factory=list, repr=False)
    _sealed: bool = field(default=False, repr=False)

    def __post_init__(self) -> None:
        _require(bool(self.selection.personas),
                 "a blind room needs a panel; an empty room would produce a "
                 "challenge with no assessments and no way to tell it from a "
                 "challenge nobody ran")
        _require(len(self.selection.personas) <= self.max_personas,
                 f"the selection carries {len(self.selection.personas)} personas "
                 f"and the room's cap is {self.max_personas}")

    # -- issuing ---------------------------------------------------------

    def briefs(self) -> tuple[Brief, ...]:
        """One brief per persona, issued in the selection's canonical order.

        Issued in one call so every persona's brief is a snapshot of the same
        testimony. If briefs were issued lazily, a caller could update the claim's
        evidence between them and hand two critics different material — which is a
        subtler version of the failure this room exists to prevent.
        """
        _require(not self._sealed,
                 "the blind phase is sealed; new briefs cannot be issued after the "
                 "panel has spoken")
        evidence = tuple(entry.as_ref() for entry in self.testimony.retained())
        contested = self.testimony.contested()
        issued: list[Brief] = []
        for persona in self.selection.personas:
            seal = digest_of((self.selection.intake_digest,
                              persona.persona_id,
                              self.claim.get("revision"),
                              [ref.ref for ref in evidence]))
            if seal in self._spent:
                raise ChallengeRefused(
                    f"{persona.persona_id} has already been assessed; a stakeholder "
                    "gets one first impression, and a second would be a revision "
                    "made with knowledge of the panel")
            self._issued[seal] = persona.persona_id
            issued.append(Brief(seal=seal, persona=persona, claim=dict(self.claim),
                                evidence=evidence, contested=contested))
        return tuple(issued)

    # -- assessing -------------------------------------------------------

    def assess(self, brief: Brief, draft: Draft) -> FirstAssessment:
        """Record one persona's assessment from its brief and its draft alone.

        Reads `brief` and `draft`. Does not read `self._assessments` and does not
        accept a second argument that could carry another view: the signature is the
        enforcement. What it does read from `self` is the seal registry and the
        spent set, which are bookkeeping and contain no persona's words.
        """
        if brief.seal not in self._issued:
            raise ChallengeRefused(
                "this brief was not issued by this room. An assessment may only be "
                "produced from a brief the room handed out, because that is the "
                "only object that cannot carry another persona's view: assembling "
                "one by hand is how earlier outputs would get fed forward.")
        if brief.seal in self._spent:
            raise ChallengeRefused(
                f"this brief was already spent by {self._issued[brief.seal]}; "
                "re-running one persona against a new draft after the panel has "
                "started is a revision, not a first assessment")
        if brief.persona.persona_id != self._issued[brief.seal]:
            raise ChallengeRefused(
                "the brief's persona does not match the one the room issued it "
                "for; a brief that has been rewritten is not an isolated packet")

        shown = {ref.ref for ref in brief.evidence}
        refs: list[EvidenceRef] = []
        assertions: list[EvidenceRef] = []
        unshown: list[str] = []
        for ref in draft.refs:
            if ref not in shown:
                unshown.append(ref)
                continue
            refs.append(next(item for item in brief.evidence if item.ref == ref))
        if unshown:
            raise invalid_operation(
                f"{brief.persona.name} cited {sorted(unshown)}, which this persona "
                f"was not shown. The brief carries {sorted(shown)}; a challenge "
                "that cites material outside the claim's testimony is introducing "
                "evidence rather than assessing it.")

        for index, assertion in enumerate(draft.assertions):
            assertions.append(EvidenceRef(
                ref=f"assertion.{brief.persona.persona_id}.{index}",
                stance="context",
                origin="stakeholder_assertion",
                statement=assertion,
            ))

        objections: list[Objection] = []
        for raw in draft.objections:
            objection_refs: list[EvidenceRef] = []
            refusals: list[dict[str, Any]] = []
            for ref in raw.refs:
                if ref not in shown:
                    raise invalid_operation(
                        f"objection {raw.objection_id!r} cites {ref!r}, which this "
                        "persona was not shown")
                objection_refs.append(next(item for item in brief.evidence
                                           if item.ref == ref))
            # An objection with no cited evidence rests on the objector's own
            # say-so. That is recorded as an assertion — refused as evidence by
            # `is_evidence()` — rather than upgraded to a citation.
            if not objection_refs:
                synthetic = EvidenceRef(
                    ref=f"assertion.{brief.persona.persona_id}.{raw.objection_id}",
                    stance="context", origin="stakeholder_assertion",
                    statement=raw.statement)
                objection_refs.append(synthetic)
                refusal = assertion_refusal(synthetic)
                if refusal is not None:
                    refusals.append(refusal)
            objections.append(Objection(
                objection_id=raw.objection_id,
                persona_id=brief.persona.persona_id,
                statement=raw.statement,
                target=raw.target,
                refs=tuple(objection_refs),
                refusals=tuple(refusals),
            ))

        self._spent.add(brief.seal)
        self._objections.extend(objections)
        assessment = FirstAssessment(
            assessment_id=f"assessment.{brief.persona.persona_id}.{brief.seal[:10]}",
            persona_id=brief.persona.persona_id,
            persona_name=brief.persona.name,
            verdict=draft.verdict,
            assessment=draft.assessment,
            stake=tuple(stake.as_json() for stake in brief.persona.stakes),
            authority=brief.persona.authority,
            authority_refs=tuple(brief.persona.authority_refs),
            evidence_refs=tuple(refs),
            assertions=tuple(assertions),
            strongest_countercase=draft.strongest_countercase,
            predicted_observation=draft.predicted_observation,
            what_would_change_it=draft.what_would_change_it,
            objections=tuple(objections),
        )
        self._assessments.append(assessment)
        return assessment

    # -- sealing ---------------------------------------------------------

    def assessments(self) -> tuple[FirstAssessment, ...]:
        """The sealed assessments, or a refusal while the blind phase is open."""
        if not self._sealed:
            raise ChallengeRefused(
                f"the blind phase is open with {len(self._assessments)} of "
                f"{len(self.selection.personas)} assessment(s) recorded. Releasing "
                "a partial panel is the one thing this room exists to prevent: the "
                "next draft would be written by somebody who has read the others.")
        return tuple(sorted(self._assessments, key=lambda item: item.persona_id))

    @property
    def sealed(self) -> bool:
        return self._sealed

    def seal(self) -> tuple[FirstAssessment, ...]:
        """Close the blind phase, refusing while a selected persona has not spoken.

        A missing assessment is not skipped: a panel that quietly lost a critic is
        a panel whose disagreement was filtered by whoever assembled the drafts,
        and the record would look complete.
        """
        if self._sealed:
            return self.assessments()
        missing = [persona.persona_id for persona in self.selection.personas
                   if persona.persona_id not in {a.persona_id
                                                 for a in self._assessments}]
        if missing:
            raise ChallengeRefused(
                f"{len(missing)} selected persona(s) have not formed a first "
                f"assessment: {missing}. Sealing now would publish a panel that is "
                "smaller than the case, and the missing voices are exactly the ones "
                "a caller forgot to ask.")
        self._sealed = True
        return self.assessments()


def convene(intake: Intake, testimony: TestimonySet,
            drafts: dict[str, Draft]) -> "ChallengeRun":
    """Run the whole protocol: derive the panel, assess blindly, seal, consolidate.

    The convenience entry point for a caller that has all the drafts already — it
    exists so the common case cannot accidentally skip the seal, because the only
    thing it does with the drafts is call `assess()` in selection order after
    issuing every brief at once.
    """
    selection = derive(intake)
    room = BlindRoom(selection=selection, testimony=testimony,
                     claim=intake.claim.as_json(), max_personas=MAX_PERSONAS)
    briefs = {brief.persona.persona_id: brief for brief in room.briefs()}
    for persona in selection.personas:
        draft = drafts.get(persona.persona_id)
        if draft is None:
            raise invalid_operation(
                f"no draft supplied for {persona.persona_id}; convene() will not "
                "invent a stakeholder's assessment, and it will not skip one either")
        room.assess(briefs[persona.persona_id], draft)
    room.seal()
    return ChallengeRun(room=room, claim=intake.claim.as_json())


# --------------------------------------------------------------------------
# Consolidation: weight is a set, not a sequence
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Cluster:
    """One distinct objection, with every voice that made it."""

    cluster_id: str
    statement: str
    personas: tuple[str, ...]
    objection_ids: tuple[str, ...]
    refs: tuple[EvidenceRef, ...]
    stances: tuple[str, ...]
    backed: bool
    because: str

    @property
    def voices(self) -> int:
        return len(self.personas)

    @property
    def weight(self) -> int:
        """A cluster is worth one, whatever its size.

        Two critics agreeing is one objection and one piece of information. If this
        returned `len(self.personas)`, a panel of five who agree would outvote one
        dissenter and the exercise would measure headcount.
        """
        return 1

    def as_json(self) -> dict[str, Any]:
        return {
            "cluster_id": self.cluster_id,
            "statement": self.statement,
            "personas": list(self.personas),
            "objection_ids": list(self.objection_ids),
            "refs": [ref.as_json() for ref in self.refs],
            "stances": list(self.stances),
            "backed": self.backed,
            "weight": self.weight,
            "voices": self.voices,
            "because": self.because,
        }


@dataclass(frozen=True)
class Consolidation:
    """The consolidated objections and the measurement that produced them."""

    clusters: tuple[Cluster, ...]
    duplicates_collapsed: int
    measure: dict[str, Any]

    @property
    def weight(self) -> int:
        return sum(cluster.weight for cluster in self.clusters)

    def verdict(self) -> str:
        """How the panel's objections stand, in a closed vocabulary.

        `contested` when a cluster cites a contradicting passage — the claim has a
        source against it, not merely a critic. `objected` when objections exist but
        rest on the claim's own supporting or contextual material. `unrefuted` when
        the panel produced nothing. Computed from the sorted clusters, so the order
        the objections arrived in cannot change it.
        """
        if not self.clusters:
            return "unrefuted"
        if any("contradicts" in cluster.stances for cluster in self.clusters):
            return "contested"
        return "objected"

    def as_json(self) -> dict[str, Any]:
        return {
            "clusters": [cluster.as_json() for cluster in self.clusters],
            "weight": self.weight,
            "verdict": self.verdict(),
            "duplicates_collapsed": self.duplicates_collapsed,
            "measure": dict(self.measure),
        }


def consolidate(objections: Sequence[Objection]) -> Consolidation:
    """Collapse duplicate objections, in a way no input order can change.

    Single-linkage over a **sorted** list. Sorting first is what buys order
    invariance: similarity is not transitive, so a greedy pass over an arbitrary
    order can split the same multiset differently depending on which duplicate it
    meets first. Sorting by the normalised statement makes the pass a function of
    the multiset alone, which is the property the clause is about.

    The registered M5.2 measure is reused rather than a second, weaker one: an
    objection is short prose about the same material as a frontier question, the
    concept lexicon already covers the claim's vocabulary (`signed_schedule`,
    `arrival`, `decision_authority`, `completeness`), and one registered measure
    means one thing to explain to a reader.
    """
    ordered = sorted(objections,
                     key=lambda item: (F.normalise(item.statement),
                                       item.persona_id, item.objection_id))
    clusters: list[Cluster] = []
    collapsed = 0
    for objection in ordered:
        match: tuple[int, F.Similarity] | None = None
        for index, cluster in enumerate(clusters):
            measured = F.similarity(objection.statement, cluster.statement)
            if not measured.duplicate:
                continue
            if match is None or measured.word_containment > match[1].word_containment:
                match = (index, measured)
        if match is None:
            clusters.append(_cluster_of(objection, because="distinct objection"))
            continue
        index, measured = match
        existing = clusters[index]
        merged_refs = _union_refs(existing.refs, objection.refs)
        clusters[index] = replace(
            existing,
            personas=tuple(sorted(set(existing.personas) | {objection.persona_id})),
            objection_ids=tuple(sorted(set(existing.objection_ids)
                                       | {objection.objection_id})),
            refs=merged_refs,
            stances=tuple(sorted({ref.stance for ref in merged_refs})),
            backed=any(is_evidence(ref) for ref in merged_refs),
            because=f"restates {existing.statement[:48]!r}: {measured.because}",
        )
        collapsed += 1
    return Consolidation(
        clusters=tuple(sorted(clusters, key=lambda cluster: cluster.cluster_id)),
        duplicates_collapsed=collapsed,
        measure=dict(F.SIMILARITY),
    )


def _union_refs(left: Sequence[EvidenceRef],
                right: Sequence[EvidenceRef]) -> tuple[EvidenceRef, ...]:
    merged: dict[tuple[str, str], EvidenceRef] = {}
    for ref in (*left, *right):
        merged[(ref.ref, ref.stance)] = ref
    return tuple(merged[key] for key in sorted(merged))


def _cluster_of(objection: Objection, *, because: str) -> Cluster:
    return Cluster(
        cluster_id=f"cluster.{digest_of(F.normalise(objection.statement))[:12]}",
        statement=objection.statement,
        personas=(objection.persona_id,),
        objection_ids=(objection.objection_id,),
        refs=objection.refs,
        stances=tuple(sorted({ref.stance for ref in objection.refs})),
        backed=any(is_evidence(ref) for ref in objection.refs),
        because=because,
    )


# --------------------------------------------------------------------------
# Epistemic arithmetic: objections are not evidence
# --------------------------------------------------------------------------

def evidence_ceiling(refs: Iterable[EvidenceRef]) -> str:
    """The strongest status this evidence can support, from supporting refs only.

    `contradicts` and `context` contribute nothing upward: a contradicting account
    is a fact about the sources, reported separately as `contested`, and letting it
    raise a ceiling would make a disagreement strengthenthe claim it disputes.
    Assertions are filtered out before they get here, and filtered again by
    `is_evidence()` so a caller cannot bypass the gate by calling this directly.
    """
    best = "unknown"
    for ref in refs:
        if not is_evidence(ref):
            continue
        if ref.stance != "supports":
            continue
        candidate = OBSERVATION_CEILING[ref.observation_kind]
        if rank(candidate) > rank(best):
            best = candidate
    return best


def status_with_challenges(claimed_status: str,
                           refs: Iterable[EvidenceRef]) -> dict[str, Any]:
    """The claim's status given its cited evidence, with challenges as no operand.

    `min(claimed, ceiling)`, the same weakest-link shape M4.5 used: evidence about
    the claim cannot lift it above what it is already claimed to be, and an
    unsupported ceiling lowers it. What is *not* an operand is the objection set:
    every objection and every assertion is passed through `refuse()`, its refusal is
    recorded, and the status is computed without it.

    The returned dict carries `contribution: "none"` for challenges explicitly, so a
    reader does not have to infer from absence that the objections were considered.
    """
    if claimed_status not in EPISTEMIC_ORDER:
        raise invalid_operation(f"unknown epistemic status {claimed_status!r}")
    items = list(refs)
    accepted = [ref for ref in items if is_evidence(ref)]
    refusals = [refusal for refusal in (assertion_refusal(ref) for ref in items)
                if refusal is not None]
    ceiling = evidence_ceiling(accepted)
    effective = weakest([claimed_status, ceiling])
    return {
        "claimed_status": claimed_status,
        "evidence_ceiling": ceiling,
        "effective_status": effective,
        "elevated": rank(effective) > rank(claimed_status),
        "lowered": rank(effective) < rank(claimed_status),
        "accepted_refs": [ref.ref for ref in accepted],
        "refused": refusals,
        "contribution": "none",
        "challenge_contribution": "none",
        "note": (
            "A simulated stakeholder's assessment is a way of finding evidence, "
            "not evidence: it cannot raise or lower this status, and every "
            "assertion it offered is recorded as refused rather than discarded."),
    }


# --------------------------------------------------------------------------
# The run
# --------------------------------------------------------------------------

@dataclass
class ChallengeRun:
    """A sealed blind phase, the consolidated objections, and the replies after it.

    Constructed only by a sealed `BlindRoom` (or by `convene()`), so a reply has no
    route to exist before the panel has spoken. `payload()` is canonicalised —
    assessments and clusters sorted — so the presentation order of the panel cannot
    be mistaken for its weight.
    """

    room: BlindRoom
    claim: dict[str, Any]
    _replies: list[Reply] = field(default_factory=list, repr=False)

    def __post_init__(self) -> None:
        if not self.room.sealed:
            raise ChallengeRefused(
                "a challenge run cannot exist before the blind phase is sealed; a "
                "run object is what makes replies possible, so constructing one "
                "early is how a reply gets written by somebody who has not yet "
                "formed their own view")

    # -- replies ---------------------------------------------------------

    def reply(self, *, from_persona_id: str, to_assessment_id: str,
              text: str) -> Reply:
        """Record a reply. Only reachable after `seal()`; see `__post_init__`."""
        _require(len(normalise(text)) >= 8,
                 "a reply needs text; an empty reply would record that "
                 "communication happened without recording what was said")
        known = {assessment.assessment_id for assessment in self.room.assessments()}
        if to_assessment_id not in known:
            raise invalid_operation(
                f"reply targets {to_assessment_id!r}, which is not an assessment in "
                f"this run ({sorted(known)})")
        if from_persona_id not in {assessment.persona_id
                                   for assessment in self.room.assessments()}:
            raise invalid_operation(
                f"reply from {from_persona_id!r}, which is not on this panel")
        reply = Reply(reply_id=f"reply.{len(self._replies) + 1:02d}.{from_persona_id}",
                      from_persona_id=from_persona_id,
                      to_assessment_id=to_assessment_id, text=text)
        self._replies.append(reply)
        return reply

    # -- views -----------------------------------------------------------

    @property
    def selection(self) -> Selection:
        return self.room.selection

    @property
    def assessments(self) -> tuple[FirstAssessment, ...]:
        return self.room.assessments()

    def objections(self) -> tuple[Objection, ...]:
        return tuple(sorted(self.room._objections,
                            key=lambda item: (item.persona_id, item.objection_id)))

    def consolidation(self) -> Consolidation:
        return consolidate(self.room._objections)

    def weight(self) -> int:
        return self.consolidation().weight

    def verdict(self) -> str:
        return self.consolidation().verdict()

    def challenge_id(self) -> str:
        basis = "|".join((
            self.selection.case_id,
            str(self.claim.get("node_id")),
            str(self.claim.get("revision")),
            self.selection.intake_digest,
            ",".join(self.selection.persona_ids()),
        ))
        return (f"challenge.{str(self.claim.get('node_id'))[:8]}"
                f".r{self.claim.get('revision')}.{digest_of(basis)[:10]}")

    def epistemic(self) -> dict[str, Any]:
        """The claim's standing, with every challenge as no operand.

        The evidence base is the claim's **testimony** — what its sources actually
        say — plus whatever the panel cited, so the ceiling describes the claim
        rather than describing the panel's reading habits. Every objection ref and
        every assertion is passed in as well, and every one of them is refused by
        `is_evidence()` before it can touch the arithmetic.

        That makes the clause checkable as an equality: this answer must be
        identical to the answer for the testimony alone. `test_m5_4.py` asserts
        exactly that, so an objection that started counting would show up as a
        different status rather than as a plausible-looking number.
        """
        refs: list[EvidenceRef] = [entry.as_ref() for entry in self.room.testimony.retained()]
        for assessment in self.assessments:
            refs.extend(assessment.evidence_refs)
            refs.extend(assessment.assertions)
        for objection in self.objections():
            refs.extend(objection.refs)
        deduped: dict[tuple[str, str], EvidenceRef] = {}
        for ref in refs:
            deduped[(ref.ref, ref.stance)] = ref
        claimed = str(self.claim.get("epistemic_status") or "unknown")
        return status_with_challenges(claimed, list(deduped.values()))

    def status_from_testimony_alone(self) -> dict[str, Any]:
        """The same arithmetic with the challenges omitted entirely.

        Not used by `payload()`; it exists so a caller can prove the two agree
        instead of trusting the docstring. The two dicts differ in `accepted_refs`
        (the panel cited a subset) and in nothing that carries the status.
        """
        claimed = str(self.claim.get("epistemic_status") or "unknown")
        return status_with_challenges(
            claimed, [entry.as_ref() for entry in self.room.testimony.retained()])

    def payload(self) -> dict[str, Any]:
        """The record, shaped exactly as `objection.schema.json` requires."""
        consolidation = self.consolidation()
        return {
            "schema_version": SCHEMA_VERSION,
            "challenge_id": self.challenge_id(),
            "case_id": self.selection.case_id,
            "claim": dict(self.claim),
            "panel": {
                "max_personas": self.room.max_personas,
                "personas": [persona.as_json()
                             for persona in self.selection.personas],
                "excluded": [exclusion.as_json()
                             for exclusion in self.selection.excluded],
                "coverage": {basis: list(ids) for basis, ids
                             in self.selection.coverage.items()},
                "intake_digest": self.selection.intake_digest,
            },
            "first_pass": {
                "sealed": self.room.sealed,
                "order": "canonical_by_persona",
                "assessments": [assessment.as_json()
                                for assessment in self.assessments],
            },
            "replies": [reply.as_json() for reply in self._replies],
            "objections": [objection.as_json() for objection in self.objections()],
            "consolidation": consolidation.as_json(),
            "testimony": self.room.testimony.as_json(),
            "epistemic": self.epistemic(),
        }
