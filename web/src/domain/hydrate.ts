import type { BoardEdge, BoardNode } from "./types";

/**
 * T14: the compact draft the provider returns is not a graph. This module turns
 * it into cards: it reuses existing process cards in order, appends the missing
 * steps with null inputs (an unknown input is a question, not a guess), rewires
 * one serial volume chain, and attaches each selected excerpt as an evidence
 * card so sourced text and synthetic steps stay distinguishable. It is pure:
 * the caller forks first, then applies the result to the child branch.
 */

export type DraftStep = {
  key: string;
  title: string;
  actor: string;
  tag: string;
  /** The card this step deliberately continues; absent means a new operation. */
  retain_id?: string;
};
export type DraftCitation = {
  source_id: string;
  quote: string;
  excerpt_id?: string;
  target_key?: string;
  start?: number;
  end?: number;
  sha256?: string;
};
export type DraftPayload = {
  mode?: string;
  trigger?: string;
  payer?: string;
  outcome?: string;
  unit_label?: string;
  decision_owner?: string;
  open_question?: string;
  steps?: DraftStep[];
  citations?: DraftCitation[];
};

export type Hydration = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  nextNodeNumber: number;
  addedSteps: number;
  addedEvidence: number;
  /** Cards deliberately continued from the old workflow, with the fields kept. */
  retainedNumbers: Array<{ nodeId: string; title: string; fields: string[] }>;
  /** Fields the draft could not carry, each named so the operator can fill it. */
  unresolved: string[];
};

const FLOW = { sourceHandle: "volume_out", targetHandle: "volume_in" } as const;
const RESOURCE = { sourceHandle: "resource_out", targetHandle: "resource_in" } as const;
const EVIDENCE = { sourceHandle: "evidence_out", targetHandle: "evidence_in" } as const;

const STEP_LANE_Y = 300;
const EVIDENCE_LANE_X = 40;

function uniqueNodeId(taken: Set<string>, prefix: string, start: number): [string, number] {
  let number = Math.max(start, 1);
  while (taken.has(`${prefix}-${number}`)) number += 1;
  taken.add(`${prefix}-${number}`);
  return [`${prefix}-${number}`, number + 1];
}

function uniqueEdgeId(taken: Set<string>, base: string): string {
  let id = base;
  let suffix = 1;
  while (taken.has(id)) {
    suffix += 1;
    id = `${base}-${suffix}`;
  }
  taken.add(id);
  return id;
}

export function hydrateDraft(
  nodes: BoardNode[],
  edges: BoardEdge[],
  payload: DraftPayload,
  options: {
    nextNodeNumber: number;
    sourceTitles?: Record<string, string>;
    /**
     * step key -> existing card id. Carrying a card's old numbers into a new
     * workflow is how a shelf label's costs became an accounting cost. Only an
     * explicit map reuses a card; every other step is appended with nulls.
     */
    retain?: Record<string, string>;
  },
): Hydration {
  const takenNodes = new Set(nodes.map((node) => node.id));
  const takenEdges = new Set(edges.map((edge) => edge.id));
  const next: Hydration = {
    nodes: nodes.map((node) => ({ ...node, data: { ...node.data } })),
    edges: [...edges],
    nextNodeNumber: options.nextNodeNumber,
    addedSteps: 0,
    addedEvidence: 0,
    retainedNumbers: [],
    unresolved: [],
  };

  const demand = next.nodes.find((node) => node.data.family === "demand");
  const economics = next.nodes.find((node) => node.data.family === "economics");
  const action = next.nodes.find((node) => node.data.family === "action");
  const pool = next.nodes.find((node) => node.data.family === "constraint");
  const existingProcesses = next.nodes.filter((node) => node.data.family === "process");
  const resourceId = pool?.data.resourceId ?? pool?.id ?? "operator";
  const steps = (payload.steps ?? []).filter((step) => step.title?.trim());
  const citations = (payload.citations ?? []).filter((citation) => citation.quote?.trim());

  if (demand) {
    const keptPrice = demand.data.unitPriceCents;
    demand.data = {
      ...demand.data,
      title: payload.trigger?.trim() || demand.data.title,
      actor: payload.payer?.trim() || demand.data.actor,
      ...(payload.unit_label?.trim() ? { unitLabel: payload.unit_label.trim() } : {}),
      ...(payload.decision_owner?.trim()
        ? { decisionOwner: payload.decision_owner.trim() }
        : {}),
      // Handbook 2 (P1): a new industry must not inherit the old industry's
      // numbers. Relabelling the card is not evidence that the new case is
      // sold at the shelf price, so the money, the buyer's deadline and any
      // approval recorded against the old work become questions again.
      unitPriceCents: null,
      buyerMaxDays: null,
      promisedDays: null,
      gates: [],
    };
    if (keptPrice !== null && keptPrice !== undefined) {
      next.retainedNumbers.push({
        nodeId: demand.id,
        title: demand.data.title,
        fields: [],
      });
      next.unresolved.push(
        `The price per ${demand.data.unitLabel ?? "unit"} is unresolved: the old demand card ` +
          `carried ${(keptPrice / 100).toFixed(2)}, which belongs to the previous workflow.`,
      );
    }
    next.unresolved.push(
      "The buyer's deadline and the promise are unresolved for this case; record them before comparing.",
    );
  }
  if (economics) {
    const keptFixed = economics.data.fixedWeeklyCents;
    const keptVariable = economics.data.variableCentsPerUnit;
    economics.data = {
      ...economics.data,
      title: payload.outcome?.trim() || economics.data.title,
      fixedWeeklyCents: null,
      variableCentsPerUnit: null,
      // The previous workflow's charge does not carry over, and this record
      // knows that: "unknown" is a decision, unlike a legacy null.
      variableBasis: "unknown",
      gates: [],
    };
    if (keptFixed !== null && keptFixed !== undefined) {
      next.unresolved.push(
        "The weekly fixed cost is unresolved: the previous workflow carried one and it does not follow the draft.",
      );
    }
    if (keptVariable !== null && keptVariable !== undefined) {
      next.unresolved.push(
        "The per-unit charge is unresolved: the previous workflow carried one and it does not follow the draft.",
      );
    }
  }
  if (action) {
    action.data = {
      ...action.data,
      detail: payload.open_question?.trim() || action.data.detail,
    };
  }

  let number = options.nextNodeNumber;
  const chain: BoardNode[] = [];
  const stepIdByKey = new Map<string, string>();
  const retain = options.retain ?? {};
  const processById = new Map(existingProcesses.map((node) => [node.id, node]));
  const usedProcessIds = new Set<string>();
  steps.forEach((step, index) => {
    // Explicit only: the step names the card it continues, or a caller supplied
    // the mapping. Array position is not evidence that two operations match.
    const retainId = retain[step.key] ?? step.retain_id ?? null;
    const existing = retainId ? processById.get(retainId) : undefined;
    if (existing && !usedProcessIds.has(existing.id)) {
      usedProcessIds.add(existing.id);
      const keptFields = (["activeSeconds", "setupSeconds", "rateCentsPerHour", "unitCents"] as const).filter(
        (field) => typeof existing.data[field] === "number",
      );
      existing.data = {
        ...existing.data,
        // The numbers belong to the operation being edited, so they survive a
        // relabel; a *new* operation starts from nulls below. What they are is
        // reported, so the operator can see which values carried over.
        title: step.title,
        tag: step.tag,
        actor: step.actor,
        owner: existing.data.owner || step.actor,
      };
      next.retainedNumbers.push({
        nodeId: existing.id,
        title: existing.data.title,
        fields: [...keptFields],
      });
      stepIdByKey.set(step.key, existing.id);
      chain.push(existing);
      return;
    }
    const [id, after] = uniqueNodeId(takenNodes, "step", number);
    number = after;
    const node: BoardNode = {
      id,
      type: "card",
      position: { x: 200 + index * 190, y: STEP_LANE_Y },
      data: {
        family: "process",
        title: step.title,
        actor: step.actor,
        tag: step.tag,
        owner: step.actor,
        resourceId,
        batchSize: 1,
        // Null, not invented: the accepted draft is a question until filled.
        activeSeconds: null,
        setupSeconds: null,
        rateCentsPerHour: null,
        reworkBps: 0,
        unitCents: null,
        repeatCents: 0,
        setupCents: 0,
        gates: [],
      },
    };
    next.nodes.push(node);
    next.addedSteps += 1;
    stepIdByKey.set(step.key, id);
    if (pool) {
      next.edges.push({
        id: uniqueEdgeId(takenEdges, `pool-${id}`),
        source: pool.id,
        target: id,
        relation: "uses_resource",
        ...RESOURCE,
      } as BoardEdge);
    }
    chain.push(node);
  });

  // One serial volume chain: demand -> each step -> economics. Every other
  // relation (pool, evidence, action) is left untouched.
  const chainIds = new Set(chain.map((node) => node.id));
  if (demand) chainIds.add(demand.id);
  if (economics) chainIds.add(economics.id);
  next.edges = next.edges.filter(
    (edge) =>
      !(edge.relation === "flows_to" && (chainIds.has(edge.source) || chainIds.has(edge.target))),
  );
  const sequence = [demand, ...chain, economics].filter(
    (node): node is BoardNode => Boolean(node),
  );
  for (let index = 0; index + 1 < sequence.length; index += 1) {
    next.edges.push({
      id: uniqueEdgeId(takenEdges, `flow-hydrate-${index}`),
      source: sequence[index].id,
      target: sequence[index + 1].id,
      relation: "flows_to",
      ...FLOW,
    } as BoardEdge);
  }

  const anchor = chain[0] ?? demand;
  const seen = new Set<string>();
  for (const citation of citations) {
    const key = `${citation.source_id}:${citation.quote}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const [id, after] = uniqueNodeId(takenNodes, "evidence", number);
    number = after;
    const title = options.sourceTitles?.[citation.source_id] ?? "Sourced excerpt";
    const targetId = citation.target_key
      ? stepIdByKey.get(citation.target_key)
      : undefined;
    const target = targetId
      ? next.nodes.find((node) => node.id === targetId)
      : anchor;
    const node: BoardNode = {
      id,
      type: "card",
      position: { x: EVIDENCE_LANE_X, y: STEP_LANE_Y + next.addedEvidence * 140 },
      data: {
        family: "evidence",
        title: `${title} excerpt`,
        quote: citation.quote,
        sourceTitle: title,
        sourceId: citation.source_id,
        ...(citation.start !== undefined ? { sourceStart: citation.start } : {}),
        ...(citation.end !== undefined ? { sourceEnd: citation.end } : {}),
        ...(citation.sha256 ? { sourceSha256: citation.sha256 } : {}),
        review: "unresolved",
        detail: "Exact excerpt selected for Deconstruct; the claim it supports is still unverified.",
      },
    };
    next.nodes.push(node);
    next.addedEvidence += 1;
    if (target) {
      next.edges.push({
        id: uniqueEdgeId(takenEdges, `evidence-${id}`),
        source: id,
        target: target.id,
        relation: "attaches_evidence",
        ...EVIDENCE,
      } as BoardEdge);
    }
  }

  next.nextNodeNumber = number;
  return next;
}
