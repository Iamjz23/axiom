"""M4.5 — credit a library precedent to a target, or refuse and say why.

A precedent is evidence that a mechanism worked **somewhere else**. The library
knows what TSMC, Costco or Aravind did; it knows nothing about the target's
customers, cost structure, rights, risk or capacity. So the transfer check has
exactly one job, and it is a refusing job:

    require target evidence for payer, costs, rights, risk and capacity before
    crediting a transfer.

Five dimensions, all five, every time. A precedent that matches beautifully on
four of them is not credited, and the refusal names the fifth by name — "evidence
is insufficient" with no address tells the reader nothing and hides which question
was never answered.

Two independent guards protect the same clause
----------------------------------------------

**Guard A, at the gate.** An evidence item carries an `origin`. Only
`origin="target"` items can satisfy a dimension. A library record presented as
payer evidence is refused with `library_is_not_target_evidence` and counted in
`refused_evidence` rather than quietly accepted. This is the exact mistake the
ticket forbids: a library fact standing in for a target fact.

**Guard B, at the status.** A claim's epistemic status is computed from target
evidence and nothing else. `assess` takes an optional `baseline` so a caller that
already holds the no-precedent answer can have the module prove the two agree, and
`library_contribution` is reported as `"none"` in every case. A precedent cannot
raise `unknown` to `hypothesis`, cannot raise `hypothesis` to `inference`, and
cannot corroborate a claim the target's own evidence does not support. That is
deliberate: if the mechanism's plausibility could lift the claim, then citing the
same library twice would lift it twice.

The weakest link sets the ceiling
---------------------------------

The question "would this mechanism transfer?" is a conclusion drawn from all five
dimensions at once, so it is only as strong as the least-supported one. The
ceiling is therefore the *minimum* status across the five, measured against the
repository's own EPISTEMIC order (verified_observation > sourced_report >
inference > assumption > hypothesis > unknown) rather than a scale invented here.
A verified payer and a modelled capacity support an inference, not an observation.

Refusal is a decision, not a shrug
---------------------------------

`rejected` means the transfer cannot stand on this evidence. `scoped_question`
means the blocker is a fact the caller has not supplied rather than one that
contradicts — the target has not said which authority it holds, so the honest
output is the question that would settle it. Both are decisions; neither credits.
The rights conflict produces `rejected` when the target states an incompatible
right and `scoped_question` when it states none, which is the difference between
"this cannot work" and "ask before you build it".
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable, Mapping, Sequence

from ..domain.errors import invalid_operation

SCHEMA_VERSION = 1

#: The five dimensions a transfer needs target evidence for. Order matters only
#: for the refusal message, which lists them in this order.
DIMENSIONS: tuple[str, ...] = ("payer", "costs", "rights", "risk", "capacity")

#: How a piece of evidence came to be known. `asserted` is our own working
#: assumption and is recorded, reported and refused as evidence — an assumption
#: about who pays is not evidence of who pays.
EVIDENCE_KINDS: tuple[str, ...] = (
    "verified_local", "reported", "modelled", "asserted",
)

#: Kinds that satisfy a dimension. `asserted` is deliberately absent.
ACCEPTED_KINDS: tuple[str, ...] = ("verified_local", "reported", "modelled")

ORIGINS: tuple[str, ...] = ("target", "library")

#: The repository's declared epistemic order, strongest first (`domain/commands.py`
#: EPISTEMIC). Taken verbatim so this module cannot drift into a second opinion
#: about what "stronger" means.
EPISTEMIC: tuple[str, ...] = (
    "verified_observation", "sourced_report", "inference", "assumption",
    "hypothesis", "unknown",
)

#: Evidence kind -> the status that kind of evidence can support.
KIND_STATUS: dict[str, str] = {
    "verified_local": "verified_observation",
    "reported": "sourced_report",
    "modelled": "inference",
    "asserted": "assumption",
}

#: A library precedent proposes; it never observes. Recorded on every result so a
#: reader can see the ceiling the library is allowed to reach, which is always
#: this one value, whatever the precedent says.
LIBRARY_CEILING = "hypothesis"

DECISIONS: tuple[str, ...] = ("credited", "rejected", "scoped_question")

#: Why a dimension was not satisfied. Each carries the dimension's name out to
#: the caller, because "insufficient evidence" is not a finding.
REFUSAL_CODES: tuple[str, ...] = (
    "missing_target_evidence",        # nothing was supplied for the dimension
    "library_is_not_target_evidence",  # the only evidence was a library record
    "assumption_is_not_evidence",      # supplied, but as our own assumption
    "incompatible_control_rights",     # the target states a right that blocks it
    "rights_undetermined",             # the target has not said which right it holds
)

#: The control rights a mechanism requires of the operator. Only precedents whose
#: own source observation names the role appear here; every other precedent
#: declares no rights requirement, so the rights dimension is still required as
#: evidence but imposes no structural condition.
#:
#: `basis` must be a **verbatim substring of the precedent's `source_observation`**
#: in `data/library/reference_only/corpus.json`. That is enforced by
#: `test_m4_5.py`, so a classification cannot be invented: if the quote does not
#: hold, the test fails. A mechanism that needs the right to operate vehicles is a
#: different business from one that needs the right to arrange transport, and the
#: library says so in its own words.
CONTROL_RIGHTS: dict[str, dict[str, Any]] = {
    "asset-carriage": {
        "requires": ("motor_carrier_operating_authority",),
        "excludes": ("broker_authority",),
        "basis": "FMCSA includes owner-operators among motor carriers.",
    },
    "freight-brokerage": {
        "requires": ("broker_authority",),
        "excludes": (),
        "basis": ("distinguishes the broker that arranges transport from the "
                  "motor carrier that operates vehicles"),
    },
    "tiered-access": {
        "requires": ("fee_setting_authority",),
        "excludes": ("fixed_fee_schedule",),
        "basis": "differentiated pricing",
    },
    "embedded-supply": {
        "requires": ("on_site_access",),
        "excludes": (),
        "basis": "inside or close to its facility",
    },
    "salon-chair": {
        "requires": ("premises_rental_authority",),
        "excludes": (),
        "basis": "flat monthly chair fee for independent stylists",
    },
}


def rank(status: str) -> int:
    """Strength of an epistemic status, from the repository's own order."""
    if status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return len(EPISTEMIC) - 1 - EPISTEMIC.index(status)


def weakest(statuses: Iterable[str]) -> str:
    """The least-supported of these statuses; `unknown` if the set is empty."""
    values = list(statuses)
    if not values:
        return "unknown"
    return min(values, key=rank)


def evidence_status(dimension_status: dict[str, str]) -> str:
    """The status a five-dimension conclusion can reach, given its weakest link.

    A dimension that is absent from the mapping, or mapped to `unknown`, makes the
    whole conclusion `unknown`: you cannot conclude that a mechanism transfers
    while one of its five preconditions is unexamined.
    """
    for name in DIMENSIONS:
        if name not in dimension_status:
            raise invalid_operation(
                f"a five-dimension conclusion is missing {name!r}")
    return weakest(dimension_status.values())


def claim_status(claimed: str, ceiling: str,
                 precedent: Mapping[str, Any] | None = None) -> str:
    """The status a claim may hold, after a precedent is taken into account.

    That is: `min(claimed, ceiling)`, and the precedent is not an operand. The
    parameter exists so the signature states the shape of the answer and so a
    caller can see that passing one changes nothing; `test_m4_5.py` reverts this
    function to the tempting `max` and shows the elevation that produces.
    """
    del precedent  # deliberately not an input; see the module docstring
    return weakest([claimed, ceiling])


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise invalid_operation(message)


def is_target_evidence(item: "Evidence") -> bool:
    """Whether this item can discharge one of the five dimensions.

    Two conditions, both necessary: it must be about the target, and it must be a
    kind of knowledge rather than an assumption. Stated once, here, so the gate
    and the status arithmetic cannot disagree about what counts.
    """
    return item.origin == "target" and item.kind in ACCEPTED_KINDS


# --------------------------------------------------------------------------
# Inputs
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Evidence:
    """One thing the target is known to be true of.

    `origin` is the field that makes Guard A possible: a citation to the library
    is a different kind of object from an observation of the target, and the two
    must not be interchangeable no matter how apt the quotation is.
    """

    dimension: str
    origin: str
    kind: str
    ref: str
    statement: str

    @classmethod
    def of(cls, dimension: str, *, kind: str, ref: str, statement: str,
           origin: str = "target") -> "Evidence":
        return cls(dimension=dimension, origin=origin, kind=kind, ref=ref,
                   statement=statement)


@dataclass(frozen=True)
class Target:
    """The case a precedent is being applied to.

    `rights_declared` separates "the target holds none of these" from "the target
    has not said". They refuse differently and one of them is answerable.
    """

    target_ref: str
    evidence: tuple[Evidence, ...] = ()
    held_rights: tuple[str, ...] = ()
    rights_declared: bool = False
    claimed_status: str = "unknown"
    label: str = ""

    def of(self) -> dict[str, Any]:
        return {
            "target_ref": self.target_ref,
            "label": self.label,
            "held_rights": list(self.held_rights),
            "rights_declared": self.rights_declared,
            "claimed_status": self.claimed_status,
        }


def _validate(evidence: Sequence[Evidence], target: Target) -> None:
    if target.claimed_status not in EPISTEMIC:
        raise invalid_operation(
            f"a target claim cannot have status {target.claimed_status!r}")
    for item in evidence:
        if item.dimension not in DIMENSIONS:
            raise invalid_operation(
                f"unknown transfer dimension {item.dimension!r}: a transfer is "
                "assessed on " + ", ".join(DIMENSIONS))
        if item.origin not in ORIGINS:
            raise invalid_operation(
                f"evidence origin must be one of {ORIGINS}; got {item.origin!r}")
        if item.kind not in EVIDENCE_KINDS:
            raise invalid_operation(
                f"evidence kind must be one of {EVIDENCE_KINDS}; got {item.kind!r}")
        if not item.ref.strip():
            raise invalid_operation(
                f"{item.dimension} evidence needs a reference to what supports "
                "it; an unreferenced statement cannot be checked")


# --------------------------------------------------------------------------
# The gate
# --------------------------------------------------------------------------

@dataclass
class _Dimension:
    dimension: str
    accepted: list[Evidence] = field(default_factory=list)
    refused: list[dict[str, Any]] = field(default_factory=list)

    @property
    def present(self) -> bool:
        return bool(self.accepted)

    @property
    def status(self) -> str:
        if not self.accepted:
            return "unknown"
        # The strongest of the accepted items: a dimension is as well-known as
        # its best evidence, while the *conclusion* is as weak as its worst
        # dimension (see `ceiling`).
        return max((KIND_STATUS[item.kind] for item in self.accepted), key=rank)

    def summary(self) -> dict[str, Any]:
        return {
            "dimension": self.dimension,
            "present": self.present,
            "status": self.status,
            "evidence": [
                {"ref": item.ref, "kind": item.kind, "statement": item.statement}
                for item in self.accepted
            ],
            "refused": self.refused,
        }


def _sort_evidence(evidence: Sequence[Evidence],
                   target: Target) -> dict[str, _Dimension]:
    dims = {name: _Dimension(name) for name in DIMENSIONS}
    for item in evidence:
        bucket = dims[item.dimension]
        if is_target_evidence(item):
            bucket.accepted.append(item)
            continue
        if item.origin != "target":
            code, message = "library_is_not_target_evidence", (
                f"{item.dimension} was offered as a library record "
                f"({item.ref}). A precedent is evidence about another setting; "
                "it cannot stand in for evidence about this target.")
        else:
            code, message = "assumption_is_not_evidence", (
                f"{item.dimension} was supplied as an {item.kind} "
                f"({item.ref}). A working assumption records what we believe; "
                "it is not evidence for what is true.")
        bucket.refused.append({
            "code": code,
            "dimension": item.dimension,
            "ref": item.ref,
            "kind": item.kind,
            "statement": item.statement,
            "message": message,
        })
    return dims


def control_rights_requirement(precedent: Mapping[str, Any]) -> dict[str, Any]:
    """What the mechanism needs the operator to be allowed to do.

    Absent from the table means the library states no control-right requirement
    for that mechanism. The rights *dimension* is still required of the target;
    only the structural condition is skipped.
    """
    entry = CONTROL_RIGHTS.get(str(precedent.get("card_id", "")))
    if entry is None:
        return {"requires": [], "excludes": [], "basis": None}
    return {
        "requires": list(entry["requires"]),
        "excludes": list(entry["excludes"]),
        "basis": entry["basis"],
    }


def _assess_rights(requirement: Mapping[str, Any], target: Target) -> dict[str, Any]:
    """Compare what the mechanism needs with what the target says it holds.

    `excludes` names rights that are a *different* authority and cannot stand in
    for the one required — a broker's authority to arrange transport is not a
    carrier's authority to operate vehicles, even though both are "authority".
    Holding one of them is therefore not a neutral fact: it is the reason the
    transfer is incompatible rather than merely undetermined. Holding a required
    right *and* something else is fine; only the requirement decides.
    """
    required = set(requirement["requires"])
    excluded = set(requirement["excludes"])
    held = set(target.held_rights)
    missing = sorted(required - held)
    if not required:
        status = "not_required"
    elif not missing:
        status = "compatible"
    elif held & excluded:
        status = "incompatible"
    elif target.rights_declared:
        status = "incompatible"
    else:
        status = "undetermined"
    return {
        "required": sorted(required),
        "held": sorted(held),
        "different_authority": sorted(held & excluded),
        "missing": missing,
        "status": status,
        "declared": target.rights_declared,
        "basis": requirement["basis"],
    }


# --------------------------------------------------------------------------
# The result
# --------------------------------------------------------------------------

@dataclass
class TransferAssessment:
    precedent_ref: str
    target_ref: str
    decision: str
    credited: bool
    dimensions: dict[str, _Dimension]
    missing_dimensions: tuple[str, ...]
    rights: dict[str, Any]
    refusals: tuple[dict[str, Any], ...]
    questions: tuple[dict[str, Any], ...]
    mechanism_ceiling: str
    claimed_status: str
    effective_status: str
    elevated: bool = False
    lowered: bool = False
    library_ceiling: str = LIBRARY_CEILING
    library_contribution: str = "none"
    notes: tuple[str, ...] = ()

    def to_payload(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "precedent": {"ref": self.precedent_ref},
            "target": {"ref": self.target_ref},
            "decision": self.decision,
            "credited": self.credited,
            "dimensions": [self.dimensions[name].summary()
                           for name in DIMENSIONS],
            "missing_dimensions": list(self.missing_dimensions),
            "rights": self.rights,
            "refusals": list(self.refusals),
            "questions": list(self.questions),
            "epistemic": {
                "claimed_status": self.claimed_status,
                "mechanism_ceiling": self.mechanism_ceiling,
                "effective_status": self.effective_status,
                "elevated": self.elevated,
                "lowered": self.lowered,
                "library_ceiling": self.library_ceiling,
                "library_contribution": self.library_contribution,
            },
            "notes": list(self.notes),
        }


def _refusal(code: str, dimension: str, message: str) -> dict[str, Any]:
    _require(code in REFUSAL_CODES, f"unregistered refusal code {code!r}")
    return {"code": code, "dimension": dimension, "message": message}


def _question(dimension: str, text: str) -> dict[str, Any]:
    return {"dimension": dimension, "question": text}


#: What to ask when a dimension is empty. A question, not a label: the caller
#: has to be able to act on it.
QUESTIONS: dict[str, str] = {
    "payer": ("Who pays the target for this, in what unit and period, and what "
              "have they actually paid for comparable work?"),
    "costs": ("What does the target actually spend to deliver one unit, "
              "including the cost lines this mechanism adds or moves?"),
    "rights": ("Which rights does the target hold that this mechanism needs — "
               "operating authority, fee setting, site access, inventory title "
               "— and who could revoke them?"),
    "risk": ("Which downside lands on the target if this fails, who carries it, "
             "and what bounds it?"),
    "capacity": ("Which constrained resource must be available for this to work "
                 "at the target, how much of it is there, and what else competes "
                 "for it?"),
}


# --------------------------------------------------------------------------
# The check
# --------------------------------------------------------------------------

def assess(precedent: Mapping[str, Any], target: Target, *,
           evidence: Sequence[Evidence] | None = None,
           baseline: str | None = None) -> TransferAssessment:
    """Assess whether `precedent` may be credited to `target`.

    `baseline`, when given, is the status the caller computed without the
    precedent. The result asserts the two agree: a precedent is not an input to
    a target claim's status, and making that checkable at the call site is
    cheaper than trusting a docstring.
    """
    items = tuple(target.evidence if evidence is None else evidence)
    _validate(items, target)
    if precedent.get("kind") == "reference":
        # A benchmark is a measured ratio in a named scope. It has no mechanism
        # to transfer and no conditions to satisfy, so crediting it would be a
        # category error dressed as a check.
        raise invalid_operation(
            f"{precedent.get('ref')} is reference material, not a precedent: an "
            "industry benchmark records what a ratio was, not a mechanism a "
            "target can adopt")
    if precedent.get("kind") != "precedent":
        raise invalid_operation(
            f"{precedent.get('ref')} is not a precedent record; a transfer is "
            "credited from a mechanism the library observed, and only that")
    dims = _sort_evidence(items, target)

    requirement = control_rights_requirement(precedent)
    rights = _assess_rights(requirement, target)

    missing = tuple(name for name in DIMENSIONS if not dims[name].present)
    refusals: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []

    for name in DIMENSIONS:
        for refused in dims[name].refused:
            refusals.append(_refusal(refused["code"], name, refused["message"]))
        if not dims[name].present:
            refusals.append(_refusal(
                "missing_target_evidence", name,
                f"{name} has no target evidence: {QUESTIONS[name]}"))
            questions.append(_question(name, QUESTIONS[name]))

    if missing:
        decision, credited = "rejected", False
    elif rights["status"] == "incompatible":
        decision, credited = "rejected", False
        if rights["different_authority"]:
            message = (
                "the target holds " + ", ".join(rights["different_authority"])
                + ", which is a different authority from the "
                + ", ".join(rights["required"]) + " this mechanism needs; one "
                "does not stand in for the other.")
        else:
            message = (
                "the target declares no " + ", ".join(rights["missing"]) +
                ", which this precedent's mechanism requires.")
        refusals.append(_refusal("incompatible_control_rights", "rights", message))
        questions.append(_question("rights", (
            "Which of " + ", ".join(rights["required"]) +
            " does the target actually hold, and where is that recorded?")))
    elif rights["status"] == "undetermined":
        # A rights requirement the target has not spoken to: a decision, and the
        # decision is that this is a question, not a credit.
        decision, credited = "scoped_question", False
        refusals.append(_refusal(
            "rights_undetermined", "rights",
            "the precedent needs " + ", ".join(rights["missing"]) +
            " and the target has not declared which rights it holds."))
        questions.append(_question("rights", (
            "Does the target hold " + ", ".join(rights["missing"]) +
            "? The precedent's mechanism requires it and the target has not "
            "said.")))
    else:
        decision, credited = "credited", True

    # The weakest link: a conclusion drawn from five dimensions is only as strong
    # as the least-supported one, and an absent dimension contributes `unknown`.
    mechanism_ceiling = evidence_status(
        {name: dims[name].status for name in DIMENSIONS})
    effective = claim_status(target.claimed_status, mechanism_ceiling, precedent)

    if baseline is not None:
        _require(
            baseline == effective,
            "a library precedent changed the target claim's epistemic status: "
            f"without it the claim is {baseline}, with it {effective}. A "
            "precedent is evidence about another setting and cannot elevate a "
            "claim about this one.")

    notes: list[str] = []
    if credited:
        notes.append(
            "Every dimension has target evidence and the rights profile is "
            "compatible. The precedent is credited as a mechanism worth testing "
            "here, at " + LIBRARY_CEILING + " at most.")
    if not credited:
        notes.append(
            "Not credited. The refusal names "
            + ", ".join(sorted({refusal['dimension']
                                for refusal in refusals})) + ".")
    notes.append(
        "A precedent proposes, it never observes: its contribution to the target "
        "claim is none, and the claim is bounded by its own evidence.")

    return TransferAssessment(
        precedent_ref=str(precedent.get("ref", "")),
        target_ref=target.target_ref,
        decision=decision,
        credited=credited,
        dimensions=dims,
        missing_dimensions=missing,
        rights=rights,
        refusals=tuple(refusals),
        questions=tuple(questions),
        mechanism_ceiling=mechanism_ceiling,
        claimed_status=target.claimed_status,
        effective_status=effective,
        # `elevated` is the defect indicator, not a normal outcome: it is true
        # exactly when the answer stands above what the target's own evidence
        # supports, which can only happen if something other than target evidence
        # contributed. In a correct run it is always false, and the reversion in
        # `test_m4_5.py` makes it true by letting the arithmetic use `max`.
        elevated=rank(effective) > rank(mechanism_ceiling),
        lowered=rank(effective) < rank(target.claimed_status),
        notes=tuple(notes),
    )


def credit(precedent: Mapping[str, Any], target: Target, *,
           evidence: Sequence[Evidence] | None = None) -> dict[str, Any]:
    """`assess` as a wire-shaped payload."""
    return assess(precedent, target, evidence=evidence).to_payload()


def claim_status_with_library(claim_status_value: str,
                              evidence: Sequence[Evidence], *,
                              precedent: Mapping[str, Any] | None = None) -> str:
    """The status a claim may hold, given its target evidence.

    `precedent` is accepted and deliberately ignored for the purposes of the
    answer: it exists so a caller can demonstrate that passing the library
    changes nothing, rather than having to take the docstring's word for it.

    Uses the same per-dimension weakest-link rule as `assess`, so the two numbers
    are comparable: a caller that computes this without a precedent and passes it
    as `baseline` is checking the same arithmetic, not a second implementation of
    it.
    """
    _require(claim_status_value in EPISTEMIC,
             f"unknown epistemic status {claim_status_value!r}")
    for item in evidence:
        _require(item.dimension in DIMENSIONS,
                 f"unknown transfer dimension {item.dimension!r}")
        _require(item.kind in EVIDENCE_KINDS,
                 f"unknown evidence kind {item.kind!r}")
        _require(item.origin in ORIGINS,
                 f"unknown evidence origin {item.origin!r}")
    best: dict[str, str] = {name: "unknown" for name in DIMENSIONS}
    for item in evidence:
        if item.origin != "target" or item.kind not in ACCEPTED_KINDS:
            continue
        candidate = KIND_STATUS[item.kind]
        if rank(candidate) > rank(best[item.dimension]):
            best[item.dimension] = candidate
    return claim_status(claim_status_value, evidence_status(best), precedent)
