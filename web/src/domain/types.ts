import type { Edge, Node } from "@xyflow/react";
import type { ExceptionRow } from "./register";

export type Family =
  | "demand"
  | "process"
  | "constraint"
  | "decision"
  | "economics"
  | "evidence"
  | "action";
export type Lens = "business" | "role" | "workflow";
/** W5b: the reading layer changes what the board states, never the arithmetic. */
export type Layer = "work" | "decision" | "money";
export type GateState = "pass" | "fail" | "unknown";
export type Relation =
  | "flows_to"
  | "uses_resource"
  | "attaches_evidence"
  | "targets"
  | "context";
export type ContextLabel = "money" | "information" | "material" | "decision";
export type Provenance = "observed" | "assumed" | "unknown" | "disputed";
/**
 * Why a per-unit cost is present, absent or withheld (handbook M1.1). A number
 * alone cannot distinguish "no charge applies" from "nobody knows it"; a record
 * with no basis at all is a legacy record whose intent was never stated.
 */
export type VariableBasis = "excluded" | "known" | "unknown" | "legacy_unspecified";
export type FieldMeta = { unit?: string; claimId?: string };

export type Gate = {
  id: string;
  state: GateState;
  reviewer?: string;
  condition?: string;
  measured?: string;
  /** The notebook source this gate rests on (the server checks the notebook owns it). */
  sourceId?: string;
};

export type CandidateCases = { low: string | null; base: string | null; high: string | null };

export type ScenarioCard = {
  signal: string;
  comparator: string;
  threshold: string;
  action: string;
  revisit: string;
  evidenceRefs: string;
};

export type OfferShape = "diagnostic" | "workflow_fix" | "recurring";

/** The pilot offer is branch state, not a form field: it survives reload. */
export type PilotOffer = {
  /** Diagnostic engagement, paid workflow fix or recurring product (M4.3). */
  shape?: OfferShape;
  /** Who pays, what they would otherwise do, and what switching costs them. */
  buyer?: string;
  buyerAlternative?: string;
  switchingCost?: string;
  purchaseAuthority?: string;
  quotedScope?: string;
  /** The question whose answer would kill this offer. */
  killQuestion?: string;
  payer?: string;
  paidOutcome?: string;
  priceBasis?: string;
  feeCents: number | null;
  deliverable: string;
  duration: string;
  ownerInputs: string;
  paymentTrigger: string;
  successRule: string;
  stopRule: string;
  rollback: string;
};

/**
 * W7b / D-69: the destination briefs. They travel with the demand card, so a
 * reload keeps them and the same reviewed text feeds every audience page. An
 * empty field is a named gap on the page, never filled in by a default.
 */
export type PilotBrief = {
  /** What the baseline comparison leaves out. */
  exclusions: string;
  /** One ordinary case the replay would show. */
  ordinaryCase: string;
  /** One held, delayed or rejected case it would show. */
  heldCase: string;
  /** The person who can approve the fee; not the same as the project owner. */
  approver: string;
  /** The dated bound on the paid pilot. */
  timeBound: string;
  /** The clear decline ask, and the date it closes. */
  declineAsk: string;
};

export type ProductBrief = {
  /** The reusable component version this deployment pins. */
  version: string;
  reviewedBy: string;
  reviewedOn: string;
  /** The applicability envelope: where the template applies at all. */
  applicability: string;
  operatorRole: string;
  /** What each deployment has to measure locally before claiming a result. */
  localMeasurements: string;
  /** What the template must refuse. */
  unsupportedCases: string;
  setupEffort: string;
  failureModes: string;
  /** Local overrides pinned against the version. */
  overrides: string;
};

export type InterviewBrief = {
  /** One dated posting, not a role in general. */
  postingTitle: string;
  postingDated: string;
  publication: string;
  /** The anonymized sample the reviewer may see. */
  sample: string;
  /** What I can explain unaided in three minutes. */
  explanation: string;
  /** An adverse case the recommendation survives or fails. */
  adverseCase: string;
  /** One concrete question for the employer. */
  employerQuestion: string;
  /** Something I did before this case: not produced by the app. */
  priorAchievement: string;
};

export type DestinationBriefs = {
  pilot: PilotBrief;
  product: ProductBrief;
  interview: InterviewBrief;
};

export type Candidate = {
  id: string;
  mechanism: string;
  rival: string;
  nextTest: string;
  stopIf: string;
  sampleAccess: "available" | "requested" | "unknown";
  conditionId: string | null;
  metric: "weekly_contribution_delta" | "review_minutes_released" | "throughput";
  estimatedTestMinutes: number | null;
  proposedBranchId: string | null;
  owner: string;
  payer?: string;
  discriminatingTest?: boolean;
  burdenOwner?: string;
  newBurden?: string;
  evidenceClaimIds?: string[];
  cases?: CandidateCases;
  nodeId?: string | null;
  baselineBranchId?: string | null;
  requiredConditions?: string[];
  caseUnit?: string;
  kind?: "workflow" | "business";
  /** The saved revisions the comparison used, recorded when it was recomputed. */
  /** The pool whose minutes this candidate's metric reads, when it names one. */
  poolId?: string | null;
  baselineRev?: number | null;
  candidateRev?: number | null;
  /** Decisive claims whose reviewer decision gates a Ready verdict. */
  requiredClaimIds?: string[];
  evaluation?: CandidateEvaluationRecord | null;
};

export type CandidateEvaluationRecord = {
  computedAt: string;
  verdict: "ready" | "check_first" | "parked";
  metric: string;
  reasons: string[];
  question: string | null;
  rows: Array<{ units: number; baseline: number | null; candidate: number | null; delta: number | null }>;
  baselineRev: number | null;
  candidateRev: number | null;
  /** Digest of the compared inputs, so a derived-record write cannot stale it. */
  fingerprint?: string | null;
  /** The volume the comparison was run at, when it came from the request. */
  units?: number | null;
  /** Handbook 9 item 5: confidence of the inputs, separate from the verdict. */
  inputConfidence?: "measured" | "mixed" | "assumed";
  confidenceBasis?: { supported: number; assumed: number; gaps: string[] };
  /** Handbook M1.1: an incomplete load's floor, kept apart from the exact rows. */
  lowerBounds?: Array<{ units: number; side: "baseline" | "candidate"; pool: string; minutes: number }>;
};

/**
 * One card's editable content. Numeric fields are nullable on purpose: an
 * unknown input is saved as null and only suppresses the conclusion that needs
 * it. An evidenced zero stays zero.
 */
export interface CardData extends Record<string, unknown> {
  family: Family;
  title: string;
  subtitle?: string;

  // demand
  requestedUnits?: number;
  unitLabel?: string;
  decisionOwner?: string;
  unitPriceCents?: number | null;
  promisedDays?: number | null;
  buyerMaxDays?: number | null;
  cohort?: string;
  unitOfWork?: string;
  /** `period` (an evidence claim's period) is also the demand's observation period. */
  committedLoad?: string;
  qualityFloor?: string;
  /** What counts as the outcome: released, paid, accepted. */
  outcomeDefinition?: string;
  /** Calendar days from request to release. Elapsed, never occupied work. */
  elapsedDays?: number | null;

  // process
  /** Schema 4 only: one indivisible operation, then at most one declared repeat. */
  extraResources?: import("../engine/routedPlan.mjs").ExtraResource[];
  retryEvents?: import("../engine/routedPlan.mjs").RetryEvent[];
  actor?: string;
  tag?: string;
  artifactIn?: string;
  artifactOut?: string;
  owner?: string;
  failure?: string;
  activeSeconds?: number | null;
  /** Queue immediately before this step, seconds per unit for the same cohort.
   * Diagnostic only: never occupied time, capacity usage or elapsed days. */
  queueWaitSeconds?: number | null;
  setupSeconds?: number | null;
  batchSize?: number;
  reworkBps?: number | null;
  rateCentsPerHour?: number | null;
  unitCents?: number | null;
  repeatCents?: number | null;
  setupCents?: number | null;
  resourceId?: string;

  // decision (graph schema 2, handbook M3.3)
  /** The case attribute the split reads, e.g. "receipt_match". */
  attribute?: string;
  /** The value that takes the standard arm. */
  standardWhen?: string;
  /** What happens to a case whose attribute is missing: never silently standard. */
  missing?: "hold" | "exception";
  holdGate?: string;
  holdPlacement?: "before_exception" | "after_exception";
  standardCases?: number | null;
  exceptionCases?: number | null;
  /** Cases whose triage attribute is missing; they follow the `missing` disposition. */
  missingCases?: number | null;
  /** Graph v3 only. D1 rows × D2 columns; never infer overlap from marginal totals. */
  jointCounts?: { ss: number; se: number; es: number; ee: number } | null;
  /** Bounded ordered list of observed cases (observed routing mode). */
  observedCases?: Array<{
    id: string;
    route: "standard" | "exception" | "unknown";
    source?: string | null;
  }> | null;
  /** The old unsplit route's per-case time, for the comparison. */
  baselineSeconds?: number | null;
  /** The declared arrival order the routed week replays; never inferred. */
  order?: "standard_first" | "exception_first" | "interleaved" | "observed";

  // constraint
  resourceLabel?: string;
  availableSeconds?: number | null;

  // economics
  fixedWeeklyCents?: number | null;
  currency?: "CAD" | "USD";
  perspective?: string;
  lossCondition?: string;
  /** Per-unit variable cost: supplier, carrier, refund allowance, acquisition. */
  variableCentsPerUnit?: number | null;
  /** The operator's declared intent for that amount. Absent on pre-M1.1 records. */
  variableBasis?: VariableBasis | null;
  actualCashCents?: number | null;
  assumedBenefitCents?: number | null;
  /** The AP exception register, when this branch is an invoice-exception case. */
  exceptionRegister?: ExceptionRow[];
  measuredResultCents?: number | null;

  // evidence
  quote?: string;
  sourceTitle?: string;
  review?: "assumed" | "supported" | "contradicted" | "unresolved";
  sourceId?: string;
  sourceStart?: number;
  sourceEnd?: number;
  sourceSha256?: string;
  quoteContext?: string;
  subject?: string;
  period?: string;
  units?: string;
  eligibility?: string;
  direction?: string;
  /** Who judged the claim, not just the verdict. */
  reviewer?: string;

  // action
  verb?: string;
  detail?: string;

  gates?: Gate[];
  candidates?: Candidate[];
  pilotOffer?: PilotOffer;
  /** W7b: the three destination briefs, kept on the demand card. */
  destinationBriefs?: DestinationBriefs;
  /** The three offer shapes compared under one payer and paid outcome (M4.3). */
  offerOptions?: PilotOffer[];
  analogy?: string;
  scenarios?: ScenarioCard[];
  provenance?: Record<string, Provenance>;
  fieldMeta?: Record<string, FieldMeta>;
}

export type BoardNode = Node<CardData, "card">;
export type BoardEdge = Edge & { relation: Relation; contextLabel?: ContextLabel };
