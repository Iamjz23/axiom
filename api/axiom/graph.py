"""Graph boundary types and structural validation.

A saved graph may be incomplete: a person can save a route that does not yet
compile. What it may not be is malformed — unknown relations, wrong port kinds,
missing endpoints, duplicate ids or self-wires are refused before storage. The
economic engine is never invoked here; that is the projection's job.
"""

from __future__ import annotations

import json
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_serializer, model_validator

from .schemas import Gate, StrictModel

#: The graph serialization this service writes. Schema 1 is the historical
#: serial board and stays readable (and projectable) until an explicit fork
#: upgrade; schema 2 adds the exclusive split. Schema 3 is opt-in and
#: interpretable only by the ordered two-decision plan compiler.
#: Schema 4 adds simultaneous reservations and case-bound second attempts.
GRAPH_SCHEMA_VERSION = 4
LEGACY_GRAPH_SCHEMA_VERSIONS = (1, 2, 3)

Family = Literal["demand", "process", "constraint", "decision", "economics", "evidence", "action"]
Relation = Literal[
    "flows_to",
    "uses_resource",
    "attaches_evidence",
    "targets",
    "context",
]
ContextLabel = Literal["money", "information", "material", "decision"]

RELATION_HANDLES: dict[str, tuple[str, str]] = {
    "flows_to": ("volume_out", "volume_in"),
    "uses_resource": ("resource_out", "resource_in"),
    "attaches_evidence": ("evidence_out", "evidence_in"),
    "targets": ("action_out", "action_in"),
    "context": ("context_out", "context_in"),
}

_ALLOWED: dict[str, tuple[set[str], set[str]]] = {
    "flows_to": ({"demand", "process", "decision"}, {"process", "decision", "economics"}),
    "uses_resource": ({"constraint"}, {"process"}),
    "attaches_evidence": ({"evidence"}, {"demand", "process", "economics"}),
    "targets": ({"action"}, {"demand", "process", "constraint", "economics", "evidence"}),
    # A context edge is an annotation: it never enters the simulator.
    "context": (
        {"demand", "process", "constraint", "economics"},
        {"demand", "process", "constraint", "economics"},
    ),
}


class Position(BaseModel):
    model_config = ConfigDict(extra="forbid")

    x: float
    y: float

    @field_validator("x", "y")
    @classmethod
    def finite(cls, value: float) -> float:
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("position must be finite")
        return value


class CandidateCases(StrictModel):
    low: str | None = Field(default=None, max_length=80)
    base: str | None = Field(default=None, max_length=80)
    high: str | None = Field(default=None, max_length=80)


class ScenarioCard(StrictModel):
    """A dated if/then card for one release decision (handbook 814)."""

    signal: str = Field(default="", max_length=200)
    comparator: str = Field(default="", max_length=200)
    threshold: str = Field(default="", max_length=120)
    action: str = Field(default="", max_length=300)
    revisit: str = Field(default="", max_length=40)
    evidenceRefs: str = Field(default="", max_length=300)


class PilotOffer(StrictModel):
    """The editable pilot record lives with the branch, not the open drawer."""

    feeCents: int | None = Field(default=None, ge=0, le=10**12)
    # M4.3: the buyer and the offer's terms travel with the branch.
    shape: Literal["diagnostic", "workflow_fix", "recurring"] | None = None
    buyer: str = Field(default="", max_length=200)
    buyerAlternative: str = Field(default="", max_length=300)
    switchingCost: str = Field(default="", max_length=300)
    purchaseAuthority: str = Field(default="", max_length=200)
    quotedScope: str = Field(default="", max_length=400)
    killQuestion: str = Field(default="", max_length=400)
    payer: str = Field(default="", max_length=200)
    paidOutcome: str = Field(default="", max_length=300)
    priceBasis: str = Field(default="", max_length=300)
    deliverable: str = Field(default="", max_length=300)
    duration: str = Field(default="", max_length=120)
    ownerInputs: str = Field(default="", max_length=300)
    paymentTrigger: str = Field(default="", max_length=300)
    successRule: str = Field(default="", max_length=300)
    stopRule: str = Field(default="", max_length=300)
    rollback: str = Field(default="", max_length=300)


class EvaluationRow(StrictModel):
    units: int = Field(ge=0, le=10_000)
    baseline: float | None = None
    candidate: float | None = None
    delta: float | None = None


class ConfidenceBasis(StrictModel):
    """How many inputs behind a verdict are reviewed, and which are not."""

    supported: int = Field(default=0, ge=0, le=100)
    assumed: int = Field(default=0, ge=0, le=100)
    gaps: list[str] = Field(default_factory=list, max_length=12)


class EvaluationLowerBound(StrictModel):
    """An incomplete load's floor, kept apart from the exact rows (handbook M1.1)."""

    units: int = Field(ge=0, le=10_000)
    side: Literal["baseline", "candidate"]
    pool: str = Field(max_length=120)
    minutes: float = Field(ge=0)


class CandidateEvaluation(StrictModel):
    """The stored result of one recomputation, with the revisions it used."""

    computedAt: str = Field(max_length=40)
    verdict: Literal["ready", "check_first", "parked"]
    metric: str = Field(max_length=60)
    reasons: list[str] = Field(default_factory=list, max_length=8)
    question: str | None = Field(default=None, max_length=400)
    rows: list[EvaluationRow] = Field(default_factory=list, max_length=8)
    baselineRev: int | None = Field(default=None, ge=0)
    candidateRev: int | None = Field(default=None, ge=0)
    # A verdict is stored inside the branch it judges, so it records a digest of
    # the compared inputs: writing the verdict must not make it stale, and a real
    # edit must. `units` is the volume it was computed at.
    fingerprint: str | None = Field(default=None, max_length=64)
    units: int | None = Field(default=None, ge=0, le=10_000)
    # Handbook 9 item 5: confidence of the inputs is stored beside the verdict so
    # a reader can see the two axes together. Strict on purpose — this model
    # rejecting an unknown key is what caught the client sending them unmodelled.
    inputConfidence: Literal["measured", "mixed", "assumed"] | None = None
    confidenceBasis: ConfidenceBasis | None = None
    # Handbook M1.1: an incomplete pool load keeps its known minimum, separately
    # from the exact rows. The client writes this on every recompute, so the
    # strict model must name it or the whole branch save is refused with a 422.
    lowerBounds: list[EvaluationLowerBound] = Field(default_factory=list, max_length=32)


class CandidateIn(StrictModel):
    id: str = Field(min_length=1, max_length=64)
    mechanism: str = Field(min_length=1, max_length=300)
    rival: str = Field(default="", max_length=300)
    nextTest: str = Field(min_length=1, max_length=300)
    stopIf: str = Field(default="", max_length=300)
    sampleAccess: Literal["available", "requested", "unknown"] = "unknown"
    conditionId: str | None = Field(default=None, max_length=64)
    metric: Literal[
        "weekly_contribution_delta", "review_minutes_released", "throughput"
    ] = "weekly_contribution_delta"
    estimatedTestMinutes: int | None = Field(default=None, ge=0, le=100_000)
    proposedBranchId: str | None = Field(default=None, max_length=64)
    owner: str = Field(default="", max_length=120)
    payer: str = Field(default="", max_length=120)
    discriminatingTest: bool = True
    burdenOwner: str = Field(default="", max_length=120)
    newBurden: str = Field(default="", max_length=300)
    evidenceClaimIds: list[str] = Field(default_factory=list, max_length=8)
    cases: CandidateCases = Field(default_factory=CandidateCases)
    nodeId: str | None = Field(default=None, max_length=64)
    baselineBranchId: str | None = Field(default=None, max_length=64)
    requiredConditions: list[str] = Field(default_factory=list, max_length=8)
    caseUnit: str = Field(default="", max_length=40)
    kind: Literal["workflow", "business"] = "workflow"
    poolId: str | None = Field(default=None, max_length=64)
    baselineRev: int | None = Field(default=None, ge=0)
    candidateRev: int | None = Field(default=None, ge=0)
    requiredClaimIds: list[str] = Field(default_factory=list, max_length=8)
    evaluation: CandidateEvaluation | None = None


class FieldMeta(StrictModel):
    """Each editable field records its unit and the claim it came from."""

    unit: str | None = Field(default=None, max_length=40)
    claimId: str | None = Field(default=None, max_length=64)


class CommonCard(StrictModel):
    """Fields every card may carry. Variants below add their own payload."""

    title: str = Field(min_length=1, max_length=120)
    subtitle: str | None = Field(default=None, max_length=200)
    actor: str | None = Field(default=None, max_length=120)
    tag: str | None = Field(default=None, max_length=80)
    detail: str | None = Field(default=None, max_length=500)
    currency: Literal["CAD", "USD"] | None = None
    gates: list[Gate] = Field(default_factory=list, max_length=20)
    provenance: dict[str, Literal["observed", "assumed", "unknown", "disputed"]] = Field(
        default_factory=dict
    )
    fieldMeta: dict[str, FieldMeta] = Field(default_factory=dict)


class PilotBrief(StrictModel):
    """W7b: what the pilot page needs that the offer fields do not carry."""

    exclusions: str = Field(default="", max_length=600)
    ordinaryCase: str = Field(default="", max_length=600)
    heldCase: str = Field(default="", max_length=600)
    approver: str = Field(default="", max_length=200)
    timeBound: str = Field(default="", max_length=400)
    declineAsk: str = Field(default="", max_length=600)


class ProductBrief(StrictModel):
    """W7b: the reusable template's envelope, version and failure modes."""

    version: str = Field(default="", max_length=80)
    reviewedBy: str = Field(default="", max_length=120)
    reviewedOn: str = Field(default="", max_length=40)
    applicability: str = Field(default="", max_length=1200)
    operatorRole: str = Field(default="", max_length=600)
    localMeasurements: str = Field(default="", max_length=1200)
    unsupportedCases: str = Field(default="", max_length=1200)
    setupEffort: str = Field(default="", max_length=600)
    failureModes: str = Field(default="", max_length=1200)
    overrides: str = Field(default="", max_length=600)


class InterviewBrief(StrictModel):
    """W7b: the dated posting, the unaided explanation and the employer question."""

    postingTitle: str = Field(default="", max_length=300)
    postingDated: str = Field(default="", max_length=40)
    publication: str = Field(default="", max_length=200)
    sample: str = Field(default="", max_length=1200)
    explanation: str = Field(default="", max_length=1200)
    adverseCase: str = Field(default="", max_length=1200)
    employerQuestion: str = Field(default="", max_length=600)
    priorAchievement: str = Field(default="", max_length=1200)


class DestinationBriefs(StrictModel):
    """The three destination briefs travel with the demand card, not the drawer."""

    pilot: PilotBrief = Field(default_factory=PilotBrief)
    product: ProductBrief = Field(default_factory=ProductBrief)
    interview: InterviewBrief = Field(default_factory=InterviewBrief)


class DemandCard(CommonCard):
    family: Literal["demand"]
    requestedUnits: int | None = Field(default=None, ge=0, le=10_000)
    unitLabel: str | None = Field(default=None, max_length=40)
    decisionOwner: str | None = Field(default=None, max_length=120)
    unitPriceCents: int | None = Field(default=None, ge=0, le=10**12)
    promisedDays: int | None = Field(default=None, ge=0, le=365)
    buyerMaxDays: int | None = Field(default=None, ge=0, le=365)
    cohort: str | None = Field(default=None, max_length=120)
    unitOfWork: str | None = Field(default=None, max_length=200)
    period: str | None = Field(default=None, max_length=80)
    committedLoad: str | None = Field(default=None, max_length=200)
    qualityFloor: str | None = Field(default=None, max_length=200)
    # What counts as the outcome (released, paid, accepted). Eligibility compares
    # it, so two branches cannot disagree about what "the result" means.
    outcomeDefinition: str | None = Field(default=None, max_length=200)
    # Elapsed time from request to release. Kept apart from the occupied seconds
    # on a step, because a calendar day is not work.
    elapsedDays: int | None = Field(default=None, ge=0, le=10_000)
    # W7b: the destination briefs live on the demand card, so a reload keeps them.
    destinationBriefs: DestinationBriefs | None = None


class ExtraResource(StrictModel):
    """One simultaneous reservation. A missing price must be explicit."""

    resourceId: str = Field(min_length=1, max_length=64)
    activeSeconds: int = Field(ge=1, le=86_400)
    rateCentsPerHour: int | None = Field(ge=0, le=10**12)

    @field_validator("resourceId")
    @classmethod
    def exact_id(cls, value):
        if value.strip().strip("\ufeff") != value:
            raise ValueError("Use the exact nonblank resource identifier.")
        return value


class RetryEvent(StrictModel):
    """An explicit second verification, never a capacity or approval bypass."""

    ordinal: int = Field(ge=1, le=10_000)
    caseId: str = Field(min_length=1, max_length=64)
    trigger: Literal["verification_failed"]
    secondOutcome: Literal["pass", "fail", "unknown"]

    @field_validator("caseId")
    @classmethod
    def exact_id(cls, value):
        if value.strip().strip("\ufeff") != value:
            raise ValueError("Use the exact nonblank case identifier.")
        return value


class ProcessCard(CommonCard):
    family: Literal["process"]
    artifactIn: str | None = Field(default=None, max_length=200)
    artifactOut: str | None = Field(default=None, max_length=200)
    owner: str | None = Field(default=None, max_length=120)
    failure: str | None = Field(default=None, max_length=300)
    activeSeconds: int | None = Field(default=None, ge=0, le=10**9)
    # Per unit, immediately before this step; never labor or a calendar-time proxy.
    queueWaitSeconds: int | None = Field(default=None, ge=0, le=10**9)
    setupSeconds: int | None = Field(default=None, ge=0, le=10**9)
    batchSize: int | None = Field(default=None, ge=1, le=10_000)
    reworkBps: int | None = Field(default=None, ge=0, le=10_000)
    rateCentsPerHour: int | None = Field(default=None, ge=0, le=10**12)
    unitCents: int | None = Field(default=None, ge=0, le=10**12)
    repeatCents: int | None = Field(default=None, ge=0, le=10**12)
    setupCents: int | None = Field(default=None, ge=0, le=10**12)
    resourceId: str | None = Field(default=None, max_length=64)

    extraResources: list[ExtraResource] = Field(default_factory=list, max_length=3)
    retryEvents: list[RetryEvent] = Field(default_factory=list, max_length=10_000)

    @model_serializer(mode="wrap")
    def preserve_omitted_inputs(self, serialize):
        # Missing on old snapshots is different from an explicit "unknown".
        # Preserve the historical bytes used by replay and evidence digests.
        payload = serialize(self)
        for field in ("queueWaitSeconds", "extraResources", "retryEvents"):
            if field not in self.model_fields_set:
                payload.pop(field, None)
        return payload


class ConstraintCard(CommonCard):
    family: Literal["constraint"]
    resourceId: str | None = Field(default=None, max_length=64)
    resourceLabel: str | None = Field(default=None, max_length=120)
    availableSeconds: int | None = Field(default=None, ge=0, le=10**9)


class ExceptionRowIn(StrictModel):
    """One adjudicated invoice exception (handbook section 7, playbook 7).

    The register is the artifact the AP case promises: a case key, whether it is
    a duplicate candidate, the receipt it was matched against, the amount in its
    own currency, the path it took, who verified it, when, and the outcome.
    """

    id: str = Field(min_length=1, max_length=64)
    caseKey: str = Field(min_length=1, max_length=64)
    duplicateCandidate: bool = False
    receiptReference: str = Field(default="", max_length=64)
    amountMinor: int | None = Field(default=None, ge=0, le=10**12)
    currency: Literal["CAD", "USD"] = "CAD"
    path: Literal["standard", "exception"] = "standard"
    verifier: str = Field(default="", max_length=120)
    decidedAt: str = Field(default="", max_length=20)
    outcome: Literal["released", "held", "escalated"] = "held"
    note: str = Field(default="", max_length=300)


class ObservedRouteCase(StrictModel):
    """One observed case in a bounded, arrival-ordered routed cohort."""

    id: str = Field(min_length=1, max_length=64)
    route: Literal["standard", "exception", "unknown"]
    source: str | None = Field(default=None, max_length=200)


class JointCounts(StrictModel):
    """Counts, not independent rates: D1 route then D2 route."""

    ss: int = Field(ge=0, le=10_000)
    se: int = Field(ge=0, le=10_000)
    es: int = Field(ge=0, le=10_000)
    ee: int = Field(ge=0, le=10_000)


class DecisionCard(CommonCard):
    """The routed split (handbook M3.3, graph schema 2).

    One typed predicate decides which of the two volume ports a case leaves by.
    A missing attribute needs an explicit disposition; it is never silently
    treated as the standard arm.
    """

    family: Literal["decision"]
    attribute: str | None = Field(default=None, max_length=60)
    standardWhen: str | None = Field(default=None, max_length=80)
    missing: Literal["hold", "exception"] | None = None
    holdGate: str | None = Field(default=None, max_length=64)
    holdPlacement: Literal["before_exception", "after_exception"] | None = None
    standardCases: int | None = Field(default=None, ge=0, le=10_000)
    exceptionCases: int | None = Field(default=None, ge=0, le=10_000)
    # Cases whose classification is unknown; they take the `missing` disposition.
    missingCases: int | None = Field(default=None, ge=0, le=10_000)
    # Handbook §4 L290: bounded ordered list of observed cases (observed mode).
    observedCases: list[ObservedRouteCase] | None = Field(default=None, max_length=10_000)
    # What the old, unsplit route spent per case; the comparison's baseline.
    baselineSeconds: int | None = Field(default=None, ge=0, le=86_400)
    # The declared arrival order the routed solver replays (handbook 4: a declared
    # order, never one inferred from the synthetic sample).
    order: Literal["standard_first", "exception_first", "interleaved", "observed"] | None = None
    jointCounts: JointCounts | None = None

    @model_serializer(mode="wrap")
    def preserve_joint_absence(self, serialize):
        payload = serialize(self)
        if "jointCounts" not in self.model_fields_set:
            payload.pop("jointCounts", None)
        return payload


class EconomicsCard(CommonCard):
    family: Literal["economics"]
    fixedWeeklyCents: int | None = Field(default=None, ge=0, le=10**12)
    perspective: str | None = Field(default=None, max_length=120)
    lossCondition: str | None = Field(default=None, max_length=300)
    # A supplier charge, carrier fee, refund allowance or acquisition spend is
    # charged per served unit rather than as labour seconds.
    variableCentsPerUnit: int | None = Field(default=None, ge=0, le=10**12)
    # Handbook M1.1: the amount alone cannot say whether an absent charge is
    # excluded, unknown, or was never stated. A new client always writes the
    # basis; a pre-M1.1 record has none and is read as a legacy record.
    variableBasis: Literal["excluded", "known", "unknown", "legacy_unspecified"] | None = None

    @model_validator(mode="after")
    def variable_cost_states_one_intent(self) -> "EconomicsCard":
        if self.variableBasis == "known" and self.variableCentsPerUnit is None:
            raise ValueError("a known per-unit cost needs an amount")
        if (
            self.variableBasis in {"excluded", "unknown", "legacy_unspecified"}
            and self.variableCentsPerUnit is not None
        ):
            raise ValueError(
                f"{self.variableBasis} means no per-unit amount is in force; remove the amount"
            )
        return self
    actualCashCents: int | None = Field(default=None, ge=0, le=10**12)
    assumedBenefitCents: int | None = Field(default=None, ge=0, le=10**12)
    measuredResultCents: int | None = Field(default=None, ge=0, le=10**12)
    candidates: list[CandidateIn] = Field(default_factory=list, max_length=20)
    exceptionRegister: list[ExceptionRowIn] = Field(default_factory=list, max_length=50)
    pilotOffer: PilotOffer | None = None
    # M4.3: the three shapes compared under one payer and paid outcome.
    offerOptions: list[PilotOffer] | None = Field(default=None, max_length=3)
    analogy: str | None = Field(default=None, max_length=1000)
    scenarios: list[ScenarioCard] = Field(default_factory=list, max_length=2)


class EvidenceCard(CommonCard):
    family: Literal["evidence"]
    quote: str | None = Field(default=None, max_length=500)
    sourceTitle: str | None = Field(default=None, max_length=200)
    review: Literal["assumed", "supported", "contradicted", "unresolved"] | None = None
    sourceId: str | None = Field(default=None, max_length=64)
    sourceStart: int | None = Field(default=None, ge=0)
    sourceEnd: int | None = Field(default=None, ge=0)
    sourceSha256: str | None = Field(default=None, min_length=64, max_length=64)
    quoteContext: str | None = Field(default=None, max_length=600)
    subject: str | None = Field(default=None, max_length=200)
    period: str | None = Field(default=None, max_length=120)
    units: str | None = Field(default=None, max_length=80)
    eligibility: str | None = Field(default=None, max_length=200)
    direction: str | None = Field(default=None, max_length=120)
    # Handbook 5: a supported claim carries the reviewer who judged it, not only
    # the verdict. A verdict without a name cannot be asked about later.
    reviewer: str | None = Field(default=None, max_length=120)


class ActionCard(CommonCard):
    family: Literal["action"]
    verb: str | None = Field(default=None, max_length=80)


CardDataIn = Annotated[
    Union[
        DemandCard,
        ProcessCard,
        ConstraintCard,
        DecisionCard,
        EconomicsCard,
        EvidenceCard,
        ActionCard,
    ],
    Field(discriminator="family"),
]


class NodeIn(StrictModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    type: Literal["card"] = "card"
    position: Position
    data: CardDataIn


class EdgeIn(StrictModel):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,96}$")
    source: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    target: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    sourceHandle: str | None = Field(default=None, max_length=32)
    targetHandle: str | None = Field(default=None, max_length=32)
    relation: Relation
    contextLabel: ContextLabel | None = None

    @model_validator(mode="after")
    def context_needs_a_label(self) -> "EdgeIn":
        # Handbook 4 line 294: the declared port is the same rule in API
        # validation, projection and save/load. Older callers may omit the two
        # handles, so they are normalised here instead of being stored as null and
        # becoming a permanently uncomputable graph. A decision's arm is never
        # defaulted: `GraphIn` refuses a split wire without an explicit arm.
        default_source, default_target = RELATION_HANDLES[self.relation]
        self.sourceHandle = self.sourceHandle or default_source
        self.targetHandle = self.targetHandle or default_target
        if self.relation == "context" and self.contextLabel is None:
            raise ValueError("a context edge needs a money/information/material/decision label")
        if self.relation != "context" and self.contextLabel is not None:
            raise ValueError("only a context edge carries a context label")
        return self


class GraphIn(StrictModel):
    schema_version: Literal[1, 2, 3, 4] = 1
    nodes: list[NodeIn] = Field(default_factory=list, max_length=200)
    edges: list[EdgeIn] = Field(default_factory=list, max_length=400)

    @field_validator("schema_version", mode="before")
    @classmethod
    def exact_schema(cls, value):
        # Literal alone accepts True and integral floats as ints.
        if type(value) is not int:
            raise ValueError("graph schema version must be a whole integer")
        return value

    @model_validator(mode="after")
    def structurally_valid(self) -> "GraphIn":
        nodes = {node.id: node for node in self.nodes}
        if len(nodes) != len(self.nodes):
            raise ValueError("duplicate node id")
        edge_ids = set()
        # flows_out is keyed by (source, port): a decision has two ports, an
        # ordinary step has one. flows_in keeps every source so a reunion of the
        # two arms can be recognised and a third volume wire refused.
        flows_out: dict[tuple[str, str], str] = {}
        flows_in: dict[str, list[str]] = {}
        retry_targets = 0
        for node in self.nodes:
            if node.data.family == "process":
                step = node.data
                if self.schema_version != 4 and step.model_fields_set & {"extraResources", "retryEvents"}:
                    raise ValueError("Simultaneous resources and retries require a schema 4 variant.")
                if step.extraResources:
                    pool_ids = [claim.resourceId for claim in step.extraResources]
                    if len(set(pool_ids)) != len(pool_ids) or step.resourceId in pool_ids:
                        raise ValueError("Each simultaneous claim needs its own distinct pool.")
                if step.retryEvents:
                    retry_targets += 1
                    events = step.retryEvents
                    if (retry_targets > 1 or len({e.caseId for e in events}) != len(events)
                            or any(b.ordinal <= a.ordinal for a, b in zip(events, events[1:]))):
                        raise ValueError("List each case once, in order, at only one retry step.")
            if node.data.family == "decision":
                if self.schema_version < 3 and "jointCounts" in node.data.model_fields_set:
                    raise ValueError("joint route counts require an explicit schema 3 or 4 variant")
                if self.schema_version == 1:
                    raise ValueError(
                        f"decision card {node.id} needs graph schema version 2; upgrade the graph "
                        "before adding a split"
                    )
        for edge in self.edges:
            if edge.id in edge_ids:
                raise ValueError(f"duplicate edge id {edge.id}")
            edge_ids.add(edge.id)
            if edge.source not in nodes or edge.target not in nodes:
                raise ValueError(f"edge {edge.id} references a missing node")
            if edge.source == edge.target:
                raise ValueError(f"edge {edge.id} connects a node to itself")
            source_family = nodes[edge.source].data.family
            target_family = nodes[edge.target].data.family
            allowed_source, allowed_target = _ALLOWED[edge.relation]
            if source_family not in allowed_source or target_family not in allowed_target:
                raise ValueError(
                    f"edge {edge.id}: {edge.relation} cannot join {source_family} to {target_family}"
                )
            source_handle, target_handle = RELATION_HANDLES[edge.relation]
            if edge.relation == "flows_to":
                if source_family == "decision":
                    if (edge.sourceHandle or "") not in {"standard_out", "exception_out"}:
                        raise ValueError(
                            f"edge {edge.id}: a decision leaves by standard_out or exception_out"
                        )
                elif (edge.sourceHandle or source_handle) != source_handle:
                    raise ValueError(f"edge {edge.id}: wrong ports for {edge.relation}")
                if (edge.targetHandle or target_handle) != target_handle:
                    raise ValueError(f"edge {edge.id}: wrong ports for {edge.relation}")
                port = edge.sourceHandle or "volume_out"
                if (edge.source, port) in flows_out:
                    raise ValueError(
                        f"node {edge.source} already uses its {port} wire"
                    )
                flows_out[(edge.source, port)] = edge.target
                flows_in.setdefault(edge.target, []).append(edge.source)
                continue
            if (edge.sourceHandle or source_handle) != source_handle or (
                edge.targetHandle or target_handle
            ) != target_handle:
                raise ValueError(f"edge {edge.id}: wrong ports for {edge.relation}")
        # Which arm of which decision each node belongs to. A reunion receives
        # one source from each arm of the SAME decision; anything else is a merge
        # the routed contract does not support.
        arm_of: dict[str, tuple[str, str]] = {}
        for (source_id, port), target in flows_out.items():
            if port not in {"standard_out", "exception_out"}:
                continue
            route = "standard" if port == "standard_out" else "exception"
            cursor = target
            visited: set[str] = set()
            while cursor not in arm_of and cursor not in visited:
                arm_of[cursor] = (source_id, route)
                visited.add(cursor)
                nxt = flows_out.get((cursor, "volume_out"))
                if nxt is None:
                    break
                cursor = nxt
        for target, sources in flows_in.items():
            if len(sources) == 1:
                continue
            routes = [arm_of.get(source) for source in sources]
            if (
                len(sources) == 2
                and all(routes)
                and len({route[0] for route in routes}) == 1
                and {route[1] for route in routes} == {"standard", "exception"}
            ):
                # A reunion: one standard and one exception arm of one decision.
                continue
            raise ValueError(
                f"node {target} has more than one volume-in wire; only the two arms of one "
                "decision may reunite there"
            )
        return self


def dump_graph(graph: GraphIn) -> str:
    return json.dumps(graph.model_dump(mode="json"), ensure_ascii=False, separators=(",", ":"))


def load_graph(text: str) -> GraphIn:
    return GraphIn.model_validate_json(text)