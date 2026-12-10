import type { BoardEdge, BoardNode } from "../../types";
import type { GraphPayload } from "../../snapshot";
import type { ScenarioPack } from "../manifest";
import { apExceptionPack } from "./apException";

/**
 * The same invoice-exception week, routed (handbook M3.4).
 *
 * The handbook's seeded comparison: ten cases, a recorded three-minute old
 * route, one minute on the standard arm and six on the exception arm, a
 * nineteen-minute reviewer pool and an undecided release authority. It is the
 * hand-computable fixture as a catalog case, so an operator meets the old route
 * beside the routed week without first building the split.
 *
 * The register is the AP pack's own: the clean match (EXC-2088), the ambiguous
 * pair sharing one receipt (EXC-2055/2061) and the duplicate submission
 * (EXC-2074) — the ordinary case, the ambiguous pair and the negative case.
 */
const register = (
  apExceptionPack.graph.nodes.find((node) => node.id === "score")?.data as
    | { exceptionRegister?: unknown }
    | undefined
)?.exceptionRegister;

const node = (
  id: string,
  family: BoardNode["data"]["family"],
  x: number,
  y: number,
  data: Record<string, unknown>,
): BoardNode =>
  ({
    id,
    type: "card",
    position: { x, y },
    data: { family, title: id, ...data },
  }) as BoardNode;

const flow = (
  id: string,
  source: string,
  target: string,
  sourceHandle = "volume_out",
): BoardEdge =>
  ({
    id,
    source,
    target,
    sourceHandle,
    targetHandle: "volume_in",
    relation: "flows_to",
  }) as BoardEdge;

const graph: GraphPayload = {
  schema_version: 2,
  nodes: [
    node("apr-demand", "demand", 64, 64, {
      title: "Invoice exceptions — one week",
      subtitle: "ten eligible exceptions",
      requestedUnits: 10,
      unitLabel: "invoice exception",
      decisionOwner: "AP lead",
      unitPriceCents: null,
      actor: "AP clerk",
      tag: "Unstructured Intake",
      detail: "Exceptions wait for a receipt match and a release decision.",
    }),
    node("apr-intake", "process", 416, 64, {
      title: "Open the exception",
      actor: "AP clerk",
      tag: "Rule Check",
      artifactIn: "Exception email",
      artifactOut: "Opened exception",
      resourceId: "clerk",
      activeSeconds: 60,
      batchSize: 1,
      setupSeconds: 0,
      reworkBps: 0,
      gates: [{ id: "authorized_release", state: "unknown" }],
    }),
    node("apr-split", "decision", 768, 64, {
      title: "Route by receipt match",
      attribute: "receipt_match",
      standardWhen: "verified",
      missing: "hold",
      holdGate: "authorized_release",
      holdPlacement: "before_exception",
      standardCases: 8,
      exceptionCases: 2,
      baselineSeconds: 180,
    }),
    node("apr-standard", "process", 1152, 0, {
      title: "Check the receipt",
      actor: "AP reviewer",
      tag: "Rule Check",
      artifactIn: "Opened exception",
      artifactOut: "Matched exception",
      resourceId: "reviewer",
      activeSeconds: 60,
      batchSize: 1,
      setupSeconds: 0,
      reworkBps: 0,
      gates: [{ id: "authorized_release", state: "unknown" }],
    }),
    node("apr-exception", "process", 1152, 320, {
      title: "Resolve the exception",
      actor: "AP reviewer",
      tag: "Judgment",
      artifactIn: "Opened exception",
      artifactOut: "Resolved exception",
      resourceId: "reviewer",
      activeSeconds: 360,
      batchSize: 1,
      setupSeconds: 0,
      reworkBps: 0,
      gates: [{ id: "authorized_release", state: "unknown" }],
    }),
    node("apr-clerk", "constraint", 768, 672, {
      title: "Clerk minutes",
      resourceId: "clerk",
      resourceLabel: "clerk minutes this week",
      availableSeconds: 1200,
    }),
    node("apr-reviewer", "constraint", 1400, 672, {
      title: "Reviewer minutes",
      resourceId: "reviewer",
      resourceLabel: "reviewer minutes this week",
      availableSeconds: 1140,
      detail: "Nineteen reviewer minutes; the routed week asks for twenty.",
    }),
    node("apr-evidence", "evidence", 768, 896, {
      title: "Release policy",
      quote:
        "A release needs a matched receipt and a reviewer with release authority; a duplicate flag stays a hold until it is resolved.",
      sourceTitle: "Training fixture (synthetic)",
      review: "assumed",
      subject: "release condition",
      period: "current policy",
      units: "exceptions",
      eligibility: "duplicate-flag exceptions",
      direction: "requires matched receipt and authority",
    }),
    node("apr-score", "economics", 1568, 64, {
      title: "Exceptions released",
      subtitle: "no selling price is known",
      currency: "CAD",
      perspective: "finance function",
      fixedWeeklyCents: null,
      exceptionRegister: register,
    }),
  ],
  edges: [
    flow("apr-flow-demand-intake", "apr-demand", "apr-intake"),
    flow("apr-flow-intake-split", "apr-intake", "apr-split"),
    flow("apr-flow-split-standard", "apr-split", "apr-standard", "standard_out"),
    flow("apr-flow-split-exception", "apr-split", "apr-exception", "exception_out"),
    flow("apr-flow-standard-score", "apr-standard", "apr-score"),
    flow("apr-flow-exception-score", "apr-exception", "apr-score"),
    {
      id: "apr-evidence-standard",
      source: "apr-evidence",
      target: "apr-standard",
      sourceHandle: "evidence_out",
      targetHandle: "evidence_in",
      relation: "attaches_evidence",
    } as BoardEdge,
    {
      // The same release policy governs the exception disposition too; the
      // Decision layer may cite it because it is attached to this step, not
      // because it happens to be the first claim on the branch.
      id: "apr-evidence-exception",
      source: "apr-evidence",
      target: "apr-exception",
      sourceHandle: "evidence_out",
      targetHandle: "evidence_in",
      relation: "attaches_evidence",
    } as BoardEdge,
    {
      id: "apr-pool-clerk",
      source: "apr-clerk",
      target: "apr-intake",
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    } as BoardEdge,
    {
      id: "apr-pool-standard",
      source: "apr-reviewer",
      target: "apr-standard",
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    } as BoardEdge,
    {
      id: "apr-pool-exception",
      source: "apr-reviewer",
      target: "apr-exception",
      sourceHandle: "resource_out",
      targetHandle: "resource_in",
      relation: "uses_resource",
    } as BoardEdge,
  ],
};

export const apRoutedPack: ScenarioPack = {
  ...apExceptionPack,
  id: "ap-routed",
  idPrefix: "apr",
  title: "Invoice exceptions — routed week",
  decision: "Which exceptions take the short path?",
  exception: "EXC-2061 shares a receipt with EXC-2055; the receipt match is ambiguous.",
  rival: "The exception arm is slow because of the authority check, not the receipt work.",
  reversingObservation:
    "At four exceptions the routed week ties the old route on reviewer minutes; a fifth makes the old route cheaper.",
  stopCondition:
    "Any unapproved release or unresolved matching discrepancy stops the redesign; a confirmed duplicate must never be released.",
  limitations:
    "The seeded cohort is ten synthetic exceptions. Amounts and cash effects are not modeled; the comparison is throughput and reviewer minutes, and the register cases are illustrative of the shape, not the full population.",
  // D-32: the routed pack carries its own optional human fallback and its own
  // small-cohort assumption (two exceptions of ten is "about 20%" at this size).
  manualFallback: {
    id: "apr-manual-fallback",
    label: "Reviewer resolves the exception by hand",
    nodeId: "apr-exception",
    owner: "AP reviewer",
    seconds: 360,
    condition: "the machine draft is missing, wrong, or the issuer forbids machine-assisted release",
    detail:
      "Optional: the reviewer resolves the routed exception from the opened evidence pack at the exception arm's six minutes. Keep it wherever the policy forbids machine release or a draft fails the check.",
  },
  assumedShares: [
    {
      id: "duplicate-share",
      label: "Duplicate-flag share",
      numerator: 2,
      denominator: 10,
      observedIn: "the exception register (four illustrative rows, not a population)",
      detail:
        "The numerator and denominator are an assumption for a small cohort, not an observed mix. At ten cases, one of ten (10%) and three of ten (30%) are equally compatible with 'about 20%', and each changes how many exceptions the routed week must afford.",
    },
  ],
  // The AP pack's two redesigns, retargeted at the routed cards. The pair is
  // still the negative case: each change alone loses or ties.
  alternatives: [
    {
      id: "prefill-evidence",
      nodeId: "apr-standard",
      field: "activeSeconds",
      operation: "set",
      value: 30,
      expectedType: "number",
      owner: "AP clerk",
      operator: "collect_earlier",
      requiredConditions: ["duplicate_checked"],
      supportingClaimIds: ["apr-evidence"],
      anticipatedFailure:
        "A faster standard check moves the bottleneck to the exception arm; it does not raise the ten-case ceiling.",
    },
    {
      id: "added-review",
      nodeId: "apr-exception",
      field: "activeSeconds",
      operation: "set",
      value: 480,
      expectedType: "number",
      owner: "AP reviewer",
      operator: "assist_and_review",
      requiredConditions: ["authorized_release"],
      supportingClaimIds: ["apr-evidence"],
      anticipatedFailure:
        "Longer exception review loses on reviewer minutes at every exception share; the old route wins from the first exception.",
    },
  ],
  graph,
};