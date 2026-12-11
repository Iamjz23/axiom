import { instantiatePack } from "./packs/instantiate";
import { packById } from "./packs";
import type { PackRef } from "./packs/manifest";
import { seedEdges, seedNodes } from "./seed";
import type { BoardEdge, BoardNode } from "./types";

export type SeedKind = "shelf" | "accounting" | "blank";

export type Seed = {
  title: string;
  mode: "business" | "career" | "workflow";
  nodes: BoardNode[];
  edges: BoardEdge[];
  /** Present when the project came from the versioned pack catalog. */
  pack?: PackRef;
};

/**
 * The accounting rescue case. Every source statement is synthetic, and the
 * selling price is unknown on purpose: a career-style route can show review
 * minutes and cases released without inventing a company margin.
 */
const accountingNodes: BoardNode[] = [
  {
    id: "demand",
    type: "card",
    position: { x: 40, y: 40 },
    data: {
      family: "demand",
      title: "Bookkeeping packets",
      subtitle: "four packets from a training batch",
      requestedUnits: 4,
      unitLabel: "packet",
      decisionOwner: "Firm owner",
      unitPriceCents: null,
      promisedDays: null,
      buyerMaxDays: null,
      actor: "Client",
      tag: "Unstructured Intake",
      detail: "One client packet moving from intake to authorized review.",
    },
  },
  {
    id: "identify",
    type: "card",
    position: { x: 360, y: 290 },
    data: {
      family: "process",
      title: "Identify case",
      actor: "Desk clerk",
      tag: "Rule Check",
      artifactIn: "Portal receipt + files",
      artifactOut: "Case key",
      owner: "Desk clerk",
      resourceId: "desk",
      batchSize: 1,
      activeSeconds: 480,
      setupSeconds: 0,
      rateCentsPerHour: 4500,
      reworkBps: 0,
      unitCents: 0,
      repeatCents: 0,
      setupCents: 0,
      gates: [{ id: "authorized_reviewer", state: "pass" }],
    },
  },
  {
    id: "review",
    type: "card",
    position: { x: 700, y: 290 },
    data: {
      family: "process",
      title: "Reviewer sign-off",
      actor: "Reviewer",
      tag: "Human Liability",
      artifactIn: "Case key + documents",
      artifactOut: "Accepted packet",
      owner: "Reviewer",
      resourceId: "reviewer",
      batchSize: 1,
      activeSeconds: 1080,
      setupSeconds: 0,
      rateCentsPerHour: 4500,
      reworkBps: 0,
      unitCents: 0,
      repeatCents: 0,
      setupCents: 0,
    },
  },
  {
    id: "reviewer-pool",
    type: "card",
    position: { x: 700, y: 40 },
    data: {
      family: "constraint",
      title: "Reviewer minutes",
      resourceId: "reviewer",
      resourceLabel: "usable reviewer minutes this week",
      availableSeconds: 7200,
      detail: "Two hours of reviewer attention, shared by every step that draws on it.",
    },
  },
  {
    id: "desk-pool",
    type: "card",
    position: { x: 360, y: 40 },
    data: {
      family: "constraint",
      title: "Desk clerk minutes",
      resourceId: "desk",
      resourceLabel: "desk-clerk minutes this week",
      availableSeconds: 7200,
      detail: "Two hours of desk-clerk intake time, separate from reviewer sign-off.",
    },
  },
  {
    id: "score",
    type: "card",
    position: { x: 1040, y: 40 },
    data: {
      family: "economics",
      title: "Cases released",
      subtitle: "no selling price is known",
      currency: "CAD",
      perspective: "firm",
      fixedWeeklyCents: null,
      variableBasis: "excluded",
    },
  },
  {
    id: "proof-evidence",
    type: "card",
    position: { x: 40, y: 290 },
    data: {
      family: "evidence",
      title: "First-pass completeness",
      quote: "Of four packets, two were complete on first pass and three were accepted by cutoff.",
      sourceTitle: "Training fixture (synthetic)",
      review: "assumed",
    },
  },
  {
    id: "challenge",
    type: "card",
    position: { x: 360, y: 560 },
    data: {
      family: "action",
      title: "Challenge the rescue",
      verb: "Challenge",
      detail: "Was the blocker the checklist wording or the missing signed document?",
    },
  },
];

const accountingEdges: BoardEdge[] = [
  {
    id: "flow-demand-identify",
    source: "demand",
    target: "identify",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "flow-identify-review",
    source: "identify",
    target: "review",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "flow-review-score",
    source: "review",
    target: "score",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "pool-identify",
    source: "desk-pool",
    target: "identify",
    sourceHandle: "resource_out",
    targetHandle: "resource_in",
    relation: "uses_resource",
  },
  {
    id: "pool-review",
    source: "reviewer-pool",
    target: "review",
    sourceHandle: "resource_out",
    targetHandle: "resource_in",
    relation: "uses_resource",
  },
  {
    id: "evidence-completeness",
    source: "proof-evidence",
    target: "review",
    sourceHandle: "evidence_out",
    targetHandle: "evidence_in",
    relation: "attaches_evidence",
  },
  {
    id: "action-review",
    source: "challenge",
    target: "review",
    sourceHandle: "action_out",
    targetHandle: "action_in",
    relation: "targets",
  },
];

const blankNodes: BoardNode[] = [
  {
    id: "demand",
    type: "card",
    position: { x: 80, y: 60 },
    data: {
      family: "demand",
      title: "Your decision",
      subtitle: "starting hypothesis",
      requestedUnits: 0,
      unitLabel: "unit",
      unitPriceCents: null,
      promisedDays: null,
      buyerMaxDays: null,
    },
  },
  {
    id: "step",
    type: "card",
    position: { x: 440, y: 300 },
    data: {
      family: "process",
      title: "Unnamed step",
      actor: "",
      tag: "Unstructured Intake",
      artifactIn: "",
      artifactOut: "",
      owner: "",
      resourceId: "operator",
      batchSize: 1,
      activeSeconds: null,
      setupSeconds: null,
      rateCentsPerHour: null,
      reworkBps: null,
      unitCents: null,
      repeatCents: null,
      setupCents: null,
    },
  },
  {
    id: "pool",
    type: "card",
    position: { x: 440, y: 560 },
    data: {
      family: "constraint",
      title: "Operator time",
      resourceId: "operator",
      availableSeconds: null,
      detail: "Record the real pool before treating any result as a plan.",
    },
  },
  {
    id: "score",
    type: "card",
    position: { x: 800, y: 60 },
    data: {
      family: "economics",
      title: "Outcome",
      currency: "CAD",
      perspective: "operator",
      fixedWeeklyCents: null,
      variableBasis: "excluded",
    },
  },
];

const blankEdges: BoardEdge[] = [
  {
    id: "flow-demand-step",
    source: "demand",
    target: "step",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "flow-step-score",
    source: "step",
    target: "score",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  },
  {
    id: "pool-step",
    source: "pool",
    target: "step",
    sourceHandle: "resource_out",
    targetHandle: "resource_in",
    relation: "uses_resource",
  },
];

export const SEEDS: Record<SeedKind, Seed> = {
  shelf: {
    title: "Shelf labels — one week",
    mode: "business",
    nodes: seedNodes,
    edges: seedEdges,
  },
  accounting: {
    title: "Accounting — one packet, one week",
    mode: "business",
    nodes: accountingNodes,
    edges: accountingEdges,
  },
  blank: {
    title: "One-word start",
    mode: "business",
    nodes: blankNodes,
    edges: blankEdges,
  },
};

/**
 * The compatibility adapter. The three original starts keep their exact graphs
 * and ids, so every saved branch still opens, while new cases are instantiated
 * from the versioned pack catalog through the same `Seed` shape.
 */
export function seedFor(kind: SeedKind): Seed {
  return SEEDS[kind];
}

export function seedFromPack(packId: string): Seed | null {
  const pack = packById(packId);
  return pack ? instantiatePack(pack) : null;
}
