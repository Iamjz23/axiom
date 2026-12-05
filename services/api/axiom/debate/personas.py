"""M5.4 — derive the perspectives a claim actually has, from the case's own stakes.

A stakeholder challenge is worth running only if the critics are the people the
claim can hurt. So this module does not hold a list of roles. It holds *rules*
over a declared case intake, and `derive()` is a function of that intake and
nothing else — its signature has no parameter a caller could pass a persona list
through, which is what makes "case-derived" structural rather than a promise.

The four bases
--------------

The ticket's words are the four ways a party is entangled with a claim:

* **pays** — the claim moves money toward or away from them;
* **performs** — they do the work the claim is about;
* **controls** — they hold authority over the decision the claim depends on;
* **bears_loss** — the downside lands on them if the claim is wrong.

A party with none of the four is not a perspective. `derive()` excludes it with a
reason rather than silently leaving it out, and it distinguishes two kinds of
non-perspective: a party the case simply gives no stake (`no_declared_stake`) and
an *instrument* — a portal, a checklist, a system — which acts in the case but
cannot hold a stake and so cannot be argued with (`not_a_stakeholder_but_an_instrument`).

Who gets in, in what order
--------------------------

Admission is tiered, and the tiers are about relevance to *this* claim revision:

0. **named by the claim** — the party whose conduct the claim asserts. The accused
   always gets a voice; a challenge that hears only the accuser is a prosecution.
1. **attributed the error by the case's evidence** — the party the material
   implicates. This is the perspective a hardcoded role list reliably misses,
   because it is a finding about *this* case and not a job title.
2. **controls** — whoever may decide the thing the claim depends on.
3. everything else that carries a basis not yet represented.

The `because` field on each persona records which tier admitted it, and the
`excluded` list records who did not and why. Both are persisted, so a reader can
disagree with the selection instead of having to reverse-engineer it.

`MAX_PERSONAS` enforces the ticket's "a small set". A case with eight parties
does not produce eight critics; the excess are excluded with `cap_reached`, in
tier order, so the cap never drops the accused or the error owner.

Why the intake is a record and not a query
------------------------------------------

Deriving a stake is a judgement about the case: the client pays under the offer,
the desk performs the check, the reviewer controls final acceptance. Those are
read off the packet and written down once, with the passage that establishes
each. Putting them in a committed fixture means the selection a test runs is the
selection a reader can inspect, and it means the *code* contains no party name —
`test_m5_4.py` proves that by changing the case and watching the personas change.
"""

from __future__ import annotations

import hashlib
import unicodedata
from dataclasses import dataclass
from typing import Any, Sequence

from ..domain.commands import EPISTEMIC
from ..domain.errors import invalid_operation

SCHEMA_VERSION = 1

#: The four bases, in the order a cohesive report reads them. Closed: a fifth
#: basis would be a new kind of entanglement and deserves its own clause, not a
#: string that quietly does nothing.
BASES: tuple[str, ...] = ("pays", "performs", "controls", "bears_loss")

#: What each basis means, in the sentence a refusal or a `because` reuses. Kept
#: beside the tuple so the vocabulary has one home.
BASIS_PROSE: dict[str, str] = {
    "pays": "pays for the work the claim is about",
    "performs": "performs the work the claim is about",
    "controls": "holds authority over the decision the claim depends on",
    "bears_loss": "bears the loss if the claim is wrong",
}

#: The two kinds of actor a case can declare. A party can hold a stake; an
#: instrument acts but has nothing to lose.
PARTY_KINDS: tuple[str, ...] = ("party", "instrument")

#: The ticket's "a small set". Five is the cap because six perspectives is a
#: committee, and a committee's first assessments stop being independent in
#: practice even when they are gathered blindly.
MAX_PERSONAS = 5

#: How a party was admitted. Ordered, because the cap drops from the bottom.
TIERS: tuple[str, ...] = (
    "named_by_claim", "attributed_error_owner", "controls", "covers_unrepresented_basis",
)

TIER_PROSE: dict[str, str] = {
    "named_by_claim": "the claim names this party's conduct",
    "attributed_error_owner": "the case's evidence attributes the failure to this party",
    "controls": "this party holds authority over the decision the claim depends on",
    "covers_unrepresented_basis": "this party carries a basis no admitted persona carries",
}


def _clean(text: str) -> str:
    folded = unicodedata.normalize("NFKC", text)
    return " ".join(folded.split())


def digest_of(value: Any) -> str:
    return hashlib.sha256(repr(value).encode("utf-8")).hexdigest()


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise invalid_operation(message)


# --------------------------------------------------------------------------
# The case intake: what a party is entangled by, and where that is written
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Stake:
    """One basis on which a party is entangled, with the passages establishing it.

    `refs` is not decoration. A stake with no reference is an assumption about who
    matters, and an assumption about who matters decides who is allowed to speak —
    exactly the kind of unexamined choice this ticket exists to make visible.
    """

    basis: str
    interest: str
    exposure: str
    refs: tuple[str, ...]

    def __post_init__(self) -> None:
        _require(self.basis in BASES,
                 f"unknown stake basis {self.basis!r}; a party is entangled by "
                 + ", ".join(BASES))
        _require(len(_clean(self.interest)) >= 8,
                 f"a {self.basis} stake needs an interest; a basis with no interest "
                 "says a party is affected without saying how")
        _require(len(_clean(self.exposure)) >= 8,
                 f"a {self.basis} stake needs an exposure; what a party loses is the "
                 "reason their assessment is not neutral")
        _require(bool(self.refs),
                 f"a {self.basis} stake names no evidence; a stake nobody can check "
                 "is a role name with a story attached")

    def as_json(self) -> dict[str, Any]:
        return {"basis": self.basis, "interest": self.interest,
                "exposure": self.exposure, "refs": list(self.refs)}


@dataclass(frozen=True)
class Party:
    """One actor the case declares, and everything it is entangled by.

    `attribution` is the case's finding about the failure — not a job title. It is
    optional because most parties in most cases are not implicated, and its
    presence is what lets the error owner be *derived* rather than assumed.
    """

    party_id: str
    name: str
    kind: str
    stakes: tuple[Stake, ...] = ()
    authority: str = ""
    authority_refs: tuple[str, ...] = ()
    attribution: str = ""
    attribution_refs: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        for value, label in ((self.party_id, "party_id"), (self.name, "name")):
            _require(bool(str(value).strip()),
                     f"a party needs a {label}; an unnamed stakeholder cannot be "
                     "identified in a challenge record")
        _require(self.kind in PARTY_KINDS,
                 f"party {self.party_id!r} has kind {self.kind!r}; a case declares "
                 + " or ".join(PARTY_KINDS))
        _require(len(_clean(self.authority)) >= 8,
                 f"party {self.party_id!r} states no authority; even 'none recorded' "
                 "is a fact a reader needs, because authority to refuse is what turns "
                 "a complaint into a challenge")
        bases = [stake.basis for stake in self.stakes]
        _require(len(set(bases)) == len(bases),
                 f"party {self.party_id!r} declares the same basis twice: {bases}. "
                 "Two stakes on one basis are one stake stated twice.")
        _require(bool(self.attribution) == bool(self.attribution_refs),
                 f"party {self.party_id!r} must carry an attribution and its "
                 "references together, or neither: an attribution with no passage is "
                 "an accusation, and a passage with no attribution is a quote")

    @property
    def error_owner(self) -> bool:
        return bool(self.attribution_refs)

    def bases(self) -> frozenset[str]:
        return frozenset(stake.basis for stake in self.stakes)

    def evidence_refs(self) -> tuple[str, ...]:
        found: set[str] = set()
        for stake in self.stakes:
            found.update(stake.refs)
        found.update(self.authority_refs)
        found.update(self.attribution_refs)
        return tuple(sorted(found))

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "party_id": self.party_id, "name": self.name, "kind": self.kind,
            "stakes": [stake.as_json() for stake in self.stakes],
            "authority": self.authority,
            "authority_refs": list(self.authority_refs),
        }
        if self.attribution:
            payload["attribution"] = self.attribution
            payload["attribution_refs"] = list(self.attribution_refs)
        return payload


@dataclass(frozen=True)
class ClaimRef:
    """The claim revision the perspectives are assembled for.

    `named_parties` is a fact about *this revision's wording*, not about the case:
    a reworded claim names different conduct and so assembles a different panel.
    That is why a challenge is keyed to a revision rather than to a node.
    """

    node_id: str
    revision: int
    claim: str
    epistemic_status: str = "unknown"
    named_parties: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _require(bool(self.node_id.strip()),
                 "a challenge is about a claim, and a claim has a node")
        _require(isinstance(self.revision, int) and self.revision >= 1,
                 f"a challenge targets a revision >= 1; got {self.revision!r}. A "
                 "panel assembled for revision 2 is not a panel for revision 3.")
        _require(bool(self.claim.strip()),
                 "a challenge about no claim is a meeting")
        _require(self.epistemic_status in EPISTEMIC,
                 f"unknown epistemic status {self.epistemic_status!r}")
        _require(len(set(self.named_parties)) == len(self.named_parties),
                 f"the claim names a party twice: {self.named_parties}")

    def as_json(self) -> dict[str, Any]:
        return {"node_id": self.node_id, "revision": self.revision,
                "claim": self.claim, "epistemic_status": self.epistemic_status,
                "named_parties": list(self.named_parties)}


@dataclass(frozen=True)
class Intake:
    """The case as declared: its parties, their stakes, and the claim under challenge."""

    case_id: str
    claim: ClaimRef
    parties: tuple[Party, ...]

    def __post_init__(self) -> None:
        _require(bool(self.case_id.strip()), "an intake needs a case id")
        _require(bool(self.parties), "an intake with no parties has nobody to ask")
        ids = [party.party_id for party in self.parties]
        _require(len(set(ids)) == len(ids),
                 f"the intake declares a party id twice: {ids}. A duplicate id would "
                 "merge two parties' assessments into one perspective.")
        declared = {party.party_id for party in self.parties}
        unknown = sorted(set(self.claim.named_parties) - declared)
        _require(not unknown,
                 f"the claim names {unknown}, which this intake does not declare; a "
                 "claim cannot accuse a party the case has not introduced")

    def party(self, party_id: str) -> Party | None:
        for party in self.parties:
            if party.party_id == party_id:
                return party
        return None

    def digest(self) -> str:
        return digest_of((self.case_id, self.claim.as_json(),
                          [party.as_json() for party in self.parties]))

    def as_json(self) -> dict[str, Any]:
        return {"case_id": self.case_id, "claim": self.claim.as_json(),
                "parties": [party.as_json() for party in self.parties]}


# --------------------------------------------------------------------------
# The derived perspective
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Persona:
    """One perspective, with its stake, authority and evidence carried as fields.

    Nothing here is supplied by the party or by a model: every field is either read
    from the intake or computed from it. That is what makes the record auditable —
    an assessment cannot privately redefine the stake it is defending.
    """

    persona_id: str
    party_id: str
    name: str
    bases: tuple[str, ...]
    stakes: tuple[Stake, ...]
    authority: str
    authority_refs: tuple[str, ...]
    attribution: str
    attribution_refs: tuple[str, ...]
    because: str
    tier: str

    @property
    def error_owner(self) -> bool:
        return bool(self.attribution_refs)

    def evidence_refs(self) -> tuple[str, ...]:
        found: set[str] = set()
        for stake in self.stakes:
            found.update(stake.refs)
        found.update(self.authority_refs)
        found.update(self.attribution_refs)
        return tuple(sorted(found))

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "persona_id": self.persona_id,
            "party_id": self.party_id,
            "name": self.name,
            "bases": list(self.bases),
            "stakes": [stake.as_json() for stake in self.stakes],
            "authority": self.authority,
            "authority_refs": list(self.authority_refs),
            "evidence_refs": list(self.evidence_refs()),
            "because": self.because,
            "tier": self.tier,
        }
        # Only the error owner carries an attribution, and it carries it as a
        # required pair. Emitting an empty string for everybody else would make
        # "not implicated" and "implicated in nothing" the same payload, and the
        # schema could not tell them apart.
        if self.attribution:
            payload["attribution"] = self.attribution
            payload["attribution_refs"] = list(self.attribution_refs)
        return payload


@dataclass(frozen=True)
class Exclusion:
    party_id: str
    name: str
    reason: str
    detail: str

    def as_json(self) -> dict[str, Any]:
        return {"party_id": self.party_id, "name": self.name,
                "reason": self.reason, "detail": self.detail}


@dataclass(frozen=True)
class Selection:
    """The panel, why each member is on it, and who is not and why."""

    case_id: str
    intake_digest: str
    personas: tuple[Persona, ...]
    excluded: tuple[Exclusion, ...]
    coverage: dict[str, tuple[str, ...]]

    def persona(self, persona_id: str) -> Persona:
        for persona in self.personas:
            if persona.persona_id == persona_id:
                return persona
        raise invalid_operation(
            f"no persona {persona_id!r} was selected for this claim; the panel is "
            f"{[p.persona_id for p in self.personas]}")

    def persona_ids(self) -> tuple[str, ...]:
        return tuple(persona.persona_id for persona in self.personas)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "case_id": self.case_id,
            "intake_digest": self.intake_digest,
            "personas": [persona.as_json() for persona in self.personas],
            "excluded": [exclusion.as_json() for exclusion in self.excluded],
            "coverage": {basis: list(ids) for basis, ids in self.coverage.items()},
            "max_personas": MAX_PERSONAS,
        }


# --------------------------------------------------------------------------
# Derivation
# --------------------------------------------------------------------------

def _tier_of(party: Party, claim: ClaimRef) -> str:
    """Which reason admits this party, in priority order.

    Written as one function so the cap and the `because` text cannot disagree about
    why somebody is on the panel.
    """
    if party.party_id in claim.named_parties:
        return "named_by_claim"
    if party.error_owner:
        return "attributed_error_owner"
    if "controls" in party.bases():
        return "controls"
    return "covers_unrepresented_basis"


def _because(party: Party, tier: str, represented: set[str]) -> str:
    if tier == "named_by_claim":
        return (f"the claim names this party: {TIER_PROSE[tier]}")
    if tier == "attributed_error_owner":
        return (f"{TIER_PROSE[tier]} ({', '.join(party.attribution_refs)})")
    if tier == "controls":
        refs = [stake.refs for stake in party.stakes if stake.basis == "controls"]
        cited = ", ".join(refs[0]) if refs else "no reference recorded"
        return f"{TIER_PROSE[tier]} ({cited})"
    fresh = sorted(party.bases() - represented)
    return (f"{TIER_PROSE[tier]}: {', '.join(fresh)}")


def derive(intake: Intake) -> Selection:
    """Assemble the panel for this claim revision from the case, and only the case.

    Deliberately takes no persona list, no role names and no count: every input the
    selection depends on is inside `intake`, so changing the panel means changing
    the case. `test_m5_4.py` asserts the signature as well as the behaviour, because
    a convenient `personas=` keyword would make the case-derivation claim unverifiable
    in one line of future code.
    """
    excluded: list[Exclusion] = []
    candidates: list[Party] = []
    for party in intake.parties:
        if party.kind != "party":
            excluded.append(Exclusion(
                party.party_id, party.name, "not_a_stakeholder_but_an_instrument",
                (f"{party.name} acts in this case ({party.authority}) but an "
                 "instrument cannot hold a stake: it pays nothing, loses nothing and "
                 "has no interest an assessment could defend")))
            continue
        if not party.stakes:
            excluded.append(Exclusion(
                party.party_id, party.name, "no_declared_stake",
                (f"{party.name} is declared with none of " + ", ".join(BASES) +
                 ", so there is no standpoint to assess the claim from. A perspective "
                 "with no stake is an opinion with a name attached")))
            continue
        candidates.append(party)

    # Tiered admission. Sorted by tier then id so the panel is reproducible from
    # the case alone: the order a fixture happens to list parties in must not
    # decide who is heard.
    ordered = sorted(candidates,
                     key=lambda party: (TIERS.index(_tier_of(party, intake.claim)),
                                        party.party_id))
    personas: list[Persona] = []
    represented: set[str] = set()
    for party in ordered:
        tier = _tier_of(party, intake.claim)
        fresh = party.bases() - represented
        if tier == "covers_unrepresented_basis" and not fresh:
            others = [persona.name for persona in personas
                      if persona.bases and set(persona.bases) & party.bases()]
            excluded.append(Exclusion(
                party.party_id, party.name, "stake_already_represented",
                (f"{party.name} is entangled only by " + ", ".join(sorted(party.bases()))
                 + ", which " + ", ".join(sorted(others) or ["another persona"]) +
                 " already carry. Adding this voice would add a name to the panel "
                 "without adding a standpoint, and the ticket asks for a small set")))
            continue
        if len(personas) >= MAX_PERSONAS:
            excluded.append(Exclusion(
                party.party_id, party.name, "cap_reached",
                (f"the panel is capped at {MAX_PERSONAS}; this party is relevant but "
                 "was admitted after the cap, so it is recorded rather than dropped "
                 "silently")))
            continue
        persona = Persona(
            persona_id=f"persona.{party.party_id}",
            party_id=party.party_id,
            name=party.name,
            bases=tuple(basis for basis in BASES if basis in party.bases()),
            stakes=tuple(sorted(party.stakes, key=lambda stake: BASES.index(stake.basis))),
            authority=party.authority,
            authority_refs=tuple(sorted(party.authority_refs)),
            attribution=party.attribution,
            attribution_refs=tuple(sorted(party.attribution_refs)),
            because=_because(party, tier, represented),
            tier=tier,
        )
        personas.append(persona)
        represented |= party.bases()

    _require(bool(personas),
             f"no party in {intake.case_id!r} holds a declared stake, so no "
             "perspective can be derived. A challenge with no panel would be the "
             "author arguing with themselves.")

    coverage = {basis: tuple(persona.persona_id for persona in personas
                             if basis in persona.bases)
                for basis in BASES}
    return Selection(case_id=intake.case_id, intake_digest=intake.digest(),
                     personas=tuple(personas), excluded=tuple(excluded),
                     coverage=coverage)


# --------------------------------------------------------------------------
# Loading a declared intake
# --------------------------------------------------------------------------

def from_payload(payload: dict[str, Any]) -> Intake:
    """Read a committed intake fixture, refusing a malformed one by field.

    The fixture is data a reader can inspect, so this function is the one place the
    shape is enforced: every construct goes through the dataclass validators rather
    than around them.
    """
    claim = payload.get("claim") or {}
    parties = []
    for raw in payload.get("parties") or []:
        stakes = tuple(
            Stake(basis=stake["basis"], interest=stake["interest"],
                  exposure=stake["exposure"], refs=tuple(stake["refs"]))
            for stake in raw.get("stakes") or ())
        parties.append(Party(
            party_id=raw["party_id"], name=raw["name"], kind=raw["kind"],
            stakes=stakes, authority=raw["authority"],
            authority_refs=tuple(raw.get("authority_refs") or ()),
            attribution=raw.get("attribution", ""),
            attribution_refs=tuple(raw.get("attribution_refs") or ()),
        ))
    return Intake(
        case_id=payload["case_id"],
        claim=ClaimRef(node_id=claim["node_id"], revision=claim["revision"],
                       claim=claim["claim"],
                       epistemic_status=claim.get("epistemic_status", "unknown"),
                       named_parties=tuple(claim.get("named_parties") or ())),
        parties=tuple(parties),
    )
