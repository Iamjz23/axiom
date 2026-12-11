import type { BoardEdge, BoardNode } from "./types";

/**
 * The shelf-label training seed. Every amount is synthetic, in CAD cents, and
 * belongs to a fictional shop; the handbook's worked rows are the authority.
 */
export const seedNodes: BoardNode[] = [
  {
    id: "demand",
    type: "card",
    position: { x: 40, y: 40 },
    data: {
      family: "demand",
      title: "Shelf-label orders",
      subtitle: "one week, one shop",
      requestedUnits: 6,
      unitLabel: "order",
      decisionOwner: "Shop owner",
      unitPriceCents: 4800,
      promisedDays: 2,
      buyerMaxDays: 5,
      actor: "Retail buyer",
      tag: "Unstructured Intake",
      detail: "Compatible, approved standard-stock orders for one printer.",
    },
  },
  {
    id: "print",
    type: "card",
    position: { x: 400, y: 300 },
    data: {
      family: "process",
      title: "Print labels",
      actor: "Shop operator",
      tag: "Physical Cap",
      artifactIn: "Approved artwork",
      artifactOut: "Printed labels",
      owner: "Shop operator",
      resourceId: "operator",
      batchSize: 1,
      activeSeconds: 720,
      setupSeconds: 0,
      rateCentsPerHour: 4500,
      reworkBps: 0,
      unitCents: 2700,
      repeatCents: 0,
      setupCents: 0,
      gates: [{ id: "proof_approved", state: "pass" }],
    },
  },
  {
    id: "operator-pool",
    type: "card",
    position: { x: 760, y: 300 },
    data: {
      family: "constraint",
      title: "Operator time",
      resourceId: "operator",
      resourceLabel: "spare minutes this week",
      availableSeconds: 6000,
      detail: "One shop operator with 100 spare minutes across all assigned steps.",
    },
  },
  {
    id: "score",
    type: "card",
    position: { x: 760, y: 40 },
    data: {
      family: "economics",
      title: "Shop contribution",
      subtitle: "modeled weekly contribution",
      currency: "CAD",
      perspective: "shop",
      fixedWeeklyCents: 0,
      // The reference case models labour and materials only, and says so: an
      // absent per-unit charge here is a decision, not an unanswered question.
      variableBasis: "excluded",
    },
  },
  {
    id: "proof-evidence",
    type: "card",
    position: { x: 40, y: 300 },
    data: {
      family: "evidence",
      title: "Proof approval",
      quote: "Buyer approval is required before printing.",
      sourceTitle: "Training fixture (synthetic)",
      review: "assumed",
    },
  },
  {
    id: "challenge",
    type: "card",
    position: { x: 400, y: 560 },
    data: {
      family: "action",
      title: "Challenge the bottleneck",
      verb: "Challenge",
      detail: "Would the buyer accept Friday delivery?",
    },
  },
];

export const seedEdges: BoardEdge[] = [
  {
    id: "flow-demand-print",
    source: "demand",
    target: "print",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "flow-print-score",
    source: "print",
    target: "score",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "pool-print",
    source: "operator-pool",
    target: "print",
    sourceHandle: "resource_out",
    targetHandle: "resource_in",
    relation: "uses_resource",
  },
  {
    id: "evidence-proof",
    source: "proof-evidence",
    target: "print",
    sourceHandle: "evidence_out",
    targetHandle: "evidence_in",
    relation: "attaches_evidence",
  },
  {
    id: "action-print",
    source: "challenge",
    target: "print",
    sourceHandle: "action_out",
    targetHandle: "action_in",
    relation: "targets",
  },
];
