import type { GraphPayload } from "../../snapshot";
import type { CardData, VariableBasis } from "../../types";

/**
 * Compose the one supported graph shape: demand → each step in order →
 * economics, with a resource wire per step and optional evidence and action
 * cards. Every pack uses this builder, so a new industry cannot invent a
 * topology the engine does not evaluate.
 */

export type StepInput = {
  id: string;
  title: string;
  actor: string;
  tag: "Unstructured Intake" | "Rule Check" | "Human Liability" | "Physical Cap";
  artifactIn: string;
  artifactOut: string;
  resourceId: string;
  activeSeconds: number | null;
  rateCentsPerHour: number | null;
  unitCents?: number | null;
  batchSize?: number;
  setupSeconds?: number | null;
  reworkBps?: number | null;
  gates?: CardData["gates"];
  detail?: string;
};

export type PoolInput = {
  id: string;
  title: string;
  resourceId: string;
  availableSeconds: number | null;
  detail: string;
};

export type DemandInput = {
  title: string;
  subtitle?: string;
  requestedUnits: number;
  unitLabel: string;
  decisionOwner: string;
  unitPriceCents: number | null;
  promisedDays: number | null;
  buyerMaxDays: number | null;
  cohort: string;
  actor: string;
  detail: string;
};

export type EconomicsInput = {
  title: string;
  subtitle?: string;
  currency: "CAD" | "USD";
  perspective: string;
  fixedWeeklyCents: number | null;
  variableCentsPerUnit?: number | null;
  /** Defaults to "known" with an amount and "excluded" without one. */
  variableBasis?: VariableBasis;
};

export type EvidenceInput = {
  id: string;
  title: string;
  quote: string;
  subject: string;
  period: string;
  units: string;
  eligibility: string;
  direction: string;
};

export type ActionInput = { id: string; title: string; detail: string; target: string };

const FLOW = { sourceHandle: "volume_out", targetHandle: "volume_in" } as const;
const RESOURCE = { sourceHandle: "resource_out", targetHandle: "resource_in" } as const;
const EVIDENCE = { sourceHandle: "evidence_out", targetHandle: "evidence_in" } as const;
const ACTION = { sourceHandle: "action_out", targetHandle: "action_in" } as const;

export function composePackGraph(input: {
  demand: DemandInput;
  steps: StepInput[];
  pools: PoolInput[];
  economics: EconomicsInput;
  evidence?: EvidenceInput;
  action?: ActionInput;
}): GraphPayload {
  const nodes: GraphPayload["nodes"] = [
    {
      id: "demand",
      type: "card",
      position: { x: 40, y: 40 },
      data: {
        family: "demand",
        title: input.demand.title,
        subtitle: input.demand.subtitle ?? "one week",
        requestedUnits: input.demand.requestedUnits,
        unitLabel: input.demand.unitLabel,
        decisionOwner: input.demand.decisionOwner,
        unitPriceCents: input.demand.unitPriceCents,
        promisedDays: input.demand.promisedDays,
        buyerMaxDays: input.demand.buyerMaxDays,
        cohort: input.demand.cohort,
        actor: input.demand.actor,
        tag: "Unstructured Intake",
        detail: input.demand.detail,
      },
    },
  ];
  input.steps.forEach((step, index) => {
    nodes.push({
      id: step.id,
      type: "card",
      position: { x: 300 + index * 320, y: 300 },
      data: {
        family: "process",
        title: step.title,
        actor: step.actor,
        tag: step.tag,
        artifactIn: step.artifactIn,
        artifactOut: step.artifactOut,
        owner: step.actor,
        resourceId: step.resourceId,
        batchSize: step.batchSize ?? 1,
        activeSeconds: step.activeSeconds,
        setupSeconds: step.setupSeconds ?? 0,
        rateCentsPerHour: step.rateCentsPerHour,
        reworkBps: step.reworkBps ?? 0,
        unitCents: step.unitCents ?? 0,
        repeatCents: 0,
        setupCents: 0,
        ...(step.gates ? { gates: step.gates } : {}),
        ...(step.detail ? { detail: step.detail } : {}),
      },
    });
  });
  input.pools.forEach((pool) => {
    nodes.push({
      id: pool.id,
      type: "card",
      position: { x: 300, y: 40 },
      data: {
        family: "constraint",
        title: pool.title,
        resourceId: pool.resourceId,
        resourceLabel: pool.title.toLowerCase(),
        availableSeconds: pool.availableSeconds,
        detail: pool.detail,
      },
    });
  });
  nodes.push({
    id: "score",
    type: "card",
    position: { x: 300 + input.steps.length * 320, y: 40 },
    data: {
      family: "economics",
      title: input.economics.title,
      subtitle: input.economics.subtitle ?? "modeled weekly result",
      currency: input.economics.currency,
      perspective: input.economics.perspective,
      fixedWeeklyCents: input.economics.fixedWeeklyCents,
      variableCentsPerUnit: input.economics.variableCentsPerUnit ?? null,
      variableBasis:
        input.economics.variableBasis ??
        (typeof input.economics.variableCentsPerUnit === "number" ? "known" : "excluded"),
    },
  });
  if (input.evidence) {
    nodes.push({
      id: input.evidence.id,
      type: "card",
      position: { x: 40, y: 300 },
      data: {
        family: "evidence",
        title: input.evidence.title,
        quote: input.evidence.quote,
        sourceTitle: "Training fixture (synthetic)",
        review: "assumed",
        subject: input.evidence.subject,
        period: input.evidence.period,
        units: input.evidence.units,
        eligibility: input.evidence.eligibility,
        direction: input.evidence.direction,
      },
    });
  }
  if (input.action) {
    nodes.push({
      id: input.action.id,
      type: "card",
      position: { x: 620, y: 560 },
      data: {
        family: "action",
        title: input.action.title,
        verb: "Challenge",
        detail: input.action.detail,
      },
    });
  }

  const edges: GraphPayload["edges"] = [];
  const chain = ["demand", ...input.steps.map((step) => step.id), "score"];
  for (let index = 0; index + 1 < chain.length; index += 1) {
    edges.push({
      id: `flow-${chain[index]}-${chain[index + 1]}`,
      source: chain[index],
      target: chain[index + 1],
      relation: "flows_to",
      ...FLOW,
    });
  }
  for (const pool of input.pools) {
    for (const step of input.steps) {
      if (step.resourceId !== pool.resourceId) continue;
      edges.push({
        id: `pool-${pool.id}-${step.id}`,
        source: pool.id,
        target: step.id,
        relation: "uses_resource",
        ...RESOURCE,
      });
    }
  }
  if (input.evidence) {
    edges.push({
      id: `evidence-${input.evidence.id}`,
      source: input.evidence.id,
      target: input.steps[0]?.id ?? "demand",
      relation: "attaches_evidence",
      ...EVIDENCE,
    });
  }
  if (input.action) {
    edges.push({
      id: `action-${input.action.id}`,
      source: input.action.id,
      target: input.action.target,
      relation: "targets",
      ...ACTION,
    });
  }
  return { schema_version: 1, nodes, edges };
}
