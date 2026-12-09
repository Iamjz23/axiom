import { OPERATORS, operatorById, type OperatorId } from "./operators";
import type { BoardEdge, BoardNode, Candidate } from "./types";

/**
 * Executable mechanism presets (handbook M4.1).
 *
 * The six operators are portable; their inputs, owners and economics are local.
 * A preset therefore carries RATIOS and a role-based target, never a project's
 * minutes or money. Applying it resolves the target against the graph in front
 * of it, produces a semantic diff and a named preview, and leaves the graph
 * untouched until the caller applies that preview.
 *
 * The preview is a candidate: the same record the comparison reads. Reapplying
 * returns the SAME named preview; an explicit fork is the only way to get a
 * second, distinct proposal from an already-applied graph.
 */
export type PresetId = "prefill_inputs" | "assist_review";

export type MechanismPatch = {
  nodeId: string;
  field: string;
  before: unknown;
  after: unknown;
  label: string;
};

export type MechanismPreview = {
  previewId: string;
  presetId: PresetId;
  operator: OperatorId;
  title: string;
  thesis: string;
  applicability: { ok: boolean; reasons: string[] };
  patches: MechanismPatch[];
  addNodes: BoardNode[];
  addEdges: BoardEdge[];
  removeEdges: string[];
  diff: string[];
  sources: string[];
  addedBurden: string;
  burdenOwner: string;
  protectedGate: string | null;
  stopCondition: string;
  rollback: string;
  claimant: string;
  beneficiary: string;
  candidate: Candidate;
  alreadyApplied: boolean;
  fork: boolean;
};

type Preset = {
  id: PresetId;
  operator: OperatorId;
  title: string;
  thesis: string;
  addedBurden: string;
  stopCondition: string;
  rollback: string;
  build: (input: MechanismInput) => BuildResult;
  /** Stable across value edits: the case identity, not its current numbers. */
  identity: (input: MechanismInput) => string;
  /** Whether this graph already carries the mechanism (not a re-derived value). */
  marker: (input: MechanismInput) => boolean;
};

type MechanismInput = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  digits?: string;
};

type BuildResult = {
  ok: boolean;
  reasons: string[];
  patches: MechanismPatch[];
  addNodes: BoardNode[];
  addEdges: BoardEdge[];
  removeEdges: string[];
  diff: string[];
  sources: string[];
  burdenOwner: string;
  protectedGate: string | null;
  claimant: string;
  beneficiary: string;
};

const stepSeconds = (value: number | null | undefined): number =>
  typeof value === "number" && value > 0 ? value : 0;

function hash(text: string): string {
  let value = 5381;
  for (let index = 0; index < text.length; index += 1) {
    value = ((value << 5) + value + text.charCodeAt(index)) | 0;
  }
  return Math.abs(value).toString(36);
}

/** The serial work route: demand → process… → economics. */
function workRoute(nodes: BoardNode[], edges: BoardEdge[]) {
  const demand = nodes.find((node) => node.data.family === "demand") ?? null;
  const economics = nodes.find((node) => node.data.family === "economics") ?? null;
  const next = new Map(
    edges
      .filter((edge) => edge.relation === "flows_to")
      .map((edge) => [edge.source, edge.target] as const),
  );
  const steps: BoardNode[] = [];
  let cursor = demand?.id;
  const seen = new Set<string>();
  while (cursor) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    const node = nodes.find((candidate) => candidate.id === cursor) ?? null;
    if (!node) break;
    if (node.data.family === "process") steps.push(node);
    cursor = next.get(cursor);
  }
  return { demand, economics, steps };
}

function evidence(nodes: BoardNode[]): BoardNode[] {
  return nodes.filter((node) => node.data.family === "evidence");
}

function gateId(steps: BoardNode[]): string | null {
  for (const step of [...steps].reverse()) {
    const gate = step.data.gates?.[0];
    if (gate?.id) return gate.id;
  }
  return null;
}

const prefilling: Preset = {
  id: "prefill_inputs",
  operator: "collect_earlier",
  title: "Prefill the evidence before the case opens",
  thesis:
    "Move part of the first check into the request: the requester supplies the evidence, the first step shrinks and the reviewing step grows to check it.",
  addedBurden:
    "The requester supplies the evidence up front and absorbs rejections; the second step checks what arrived.",
  stopCondition:
    "A case arrives without the prefilled evidence, or a duplicate is released because the prefill was trusted unread.",
  rollback: "Restore both steps' times and remove the prefilled-evidence gate.",
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("prefill|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + steps.slice(0, 2).map((step) => step.id).join(","));
  },
  marker: ({ nodes, edges }) => {
    const { steps } = workRoute(nodes, edges);
    return Boolean(steps[1]?.data.gates?.some((gate) => gate.id === "prefilled_evidence_checked"));
  },
  build: ({ nodes, edges }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 2) reasons.push("the route needs two consecutive work steps");
    if (steps.length >= 2 && steps[0].data.resourceId === steps[1].data.resourceId) {
      reasons.push("the two steps draw on the same pool, so prefilling cannot move work between them");
    }
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the release condition");
    }
    for (const step of steps.slice(0, 2)) {
      if (stepSeconds(step.data.activeSeconds) <= 0) {
        reasons.push("a targeted step has no active time to reduce");
      }
    }
    if (reasons.length > 0) {
      return {
        ok: false,
        reasons,
        patches: [],
        addNodes: [],
        addEdges: [],
        removeEdges: [],
        diff: [],
        sources: [],
        burdenOwner: "",
        protectedGate: null,
        claimant: "",
        beneficiary: "",
      };
    }
    const first = steps[0];
    const second = steps[1];
    const firstBefore = stepSeconds(first.data.activeSeconds);
    const secondBefore = stepSeconds(second.data.activeSeconds);
    // Ratios, not minutes: every project binds its own numbers.
    const firstAfter = Math.max(15, Math.round(firstBefore * 0.8));
    const secondAfter = Math.round(secondBefore * 1.1);
    const gate = gateId([second]) ?? "prefilled_evidence_checked";
    const gatesBefore = second.data.gates ?? [];
    const gatesAfter = gatesBefore.some((entry) => entry.id === "prefilled_evidence_checked")
      ? gatesBefore
      : [...gatesBefore, { id: "prefilled_evidence_checked", state: "unknown" as const }];
    const patches: MechanismPatch[] = [
      {
        nodeId: first.id,
        field: "activeSeconds",
        before: firstBefore,
        after: firstAfter,
        label:
          first.data.title +
          ": " +
          firstBefore +
          "s → " +
          firstAfter +
          "s as the evidence arrives prefilled",
      },
      {
        nodeId: second.id,
        field: "activeSeconds",
        before: secondBefore,
        after: secondAfter,
        label:
          second.data.title +
          ": " +
          secondBefore +
          "s → " +
          secondAfter +
          "s to check the prefill",
      },
      {
        nodeId: second.id,
        field: "gates",
        before: gatesBefore,
        after: gatesAfter,
        label: "Add the prefilled-evidence gate as undecided",
      },
    ];
    return {
      ok: true,
      reasons: [],
      patches,
      addNodes: [],
      addEdges: [],
      removeEdges: [],
      diff: patches.map((patch) => patch.label),
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      burdenOwner: second.data.actor ?? "the reviewing role",
      protectedGate: gate,
      claimant: demand?.data.decisionOwner ?? "the decision owner",
      beneficiary: first.data.actor ?? "the receiving role",
    };
  },
};

const assisting: Preset = {
  id: "assist_review",
  operator: "assist_and_review",
  title: "Draft with a machine, review with a person",
  thesis:
    "Add a machine draft before the final review and shorten the review: the reviewer checks the draft, and a failed check returns as rework.",
  addedBurden:
    "The final reviewer checks the machine draft and handles its failures; the draft adds a gate that must pass.",
  stopCondition:
    "A failed machine draft is released unchecked, or reviewer rework grows past the time the draft saved.",
  rollback: "Remove the machine step and its wires, restore the review time and the direct wire.",
  identity: ({ nodes, edges }) => {
    const { demand, economics, steps } = workRoute(nodes, edges);
    return hash("assist|" + (demand?.id ?? "") + "|" + (economics?.id ?? "") + "|" + (steps.at(-1)?.id ?? ""));
  },
  marker: ({ nodes }) =>
    nodes.some(
      (node) =>
        node.data.title === "Machine draft" &&
        Boolean(node.data.gates?.some((gate) => gate.id === "machine_output_checked")),
    ),
  build: ({ nodes, edges }) => {
    const { demand, steps } = workRoute(nodes, edges);
    const reasons: string[] = [];
    if (!demand) reasons.push("the route has no demand card");
    if (steps.length < 2) reasons.push("the route needs a step before the review");
    const claims = evidence(nodes);
    if (claims.length === 0) {
      reasons.push("the design needs an evidence card for the review condition");
    }
    const last = steps.at(-1);
    const previous = steps.at(-2);
    if (last && stepSeconds(last.data.activeSeconds) <= 0) {
      reasons.push("the reviewed step has no active time to reduce");
    }
    const inbound = last
      ? edges.find((edge) => edge.relation === "flows_to" && edge.target === last.id)
      : undefined;
    if (!last || !previous || !inbound || inbound.source !== previous.id) {
      reasons.push("the final review needs one direct incoming work wire");
    }
    if (reasons.length > 0 || !last || !previous || !inbound || !demand) {
      return {
        ok: false,
        reasons,
        patches: [],
        addNodes: [],
        addEdges: [],
        removeEdges: [],
        diff: [],
        sources: [],
        burdenOwner: "",
        protectedGate: null,
        claimant: "",
        beneficiary: "",
      };
    }
    const reviewBefore = stepSeconds(last.data.activeSeconds);
    const reviewAfter = Math.max(15, Math.round(reviewBefore * 0.7));
    const machineId = "machine-" + assisting.identity({ nodes, edges });
    const machine: BoardNode = {
      id: machineId,
      type: "card",
      position: { x: previous.position.x + 120, y: previous.position.y - 80 },
      data: {
        family: "process",
        title: "Machine draft",
        actor: "Model",
        tag: "Machine Step",
        artifactIn: previous.data.artifactOut ?? "An opened case",
        artifactOut: last.data.artifactIn ?? "A drafted case",
        owner: demand.data.decisionOwner ?? "the decision owner",
        resourceId: last.data.resourceId,
        activeSeconds: 30,
        batchSize: 1,
        setupSeconds: 0,
        reworkBps: 0,
        gates: [{ id: "machine_output_checked", state: "unknown" }],
      },
    };
    const patches: MechanismPatch[] = [
      {
        nodeId: last.id,
        field: "activeSeconds",
        before: reviewBefore,
        after: reviewAfter,
        label:
          last.data.title + ": " + reviewBefore + "s → " + reviewAfter + "s with a machine draft",
      },
    ];
    return {
      ok: true,
      reasons: [],
      patches,
      addNodes: [machine],
      addEdges: [
        {
          id: "flow-machine-in-" + machineId,
          source: previous.id,
          target: machineId,
          sourceHandle: "volume_out",
          targetHandle: "volume_in",
          relation: "flows_to",
        } as BoardEdge,
        {
          id: "flow-machine-out-" + machineId,
          source: machineId,
          target: last.id,
          sourceHandle: "volume_out",
          targetHandle: "volume_in",
          relation: "flows_to",
        } as BoardEdge,
      ],
      removeEdges: [inbound.id],
      diff: [
        patches[0].label,
        "Add a 30-second machine draft before " + last.data.title,
        "Gate the draft with machine_output_checked (undecided)",
      ],
      sources: claims.slice(0, 2).map((claim) => claim.data.title),
      burdenOwner: last.data.actor ?? "the reviewing role",
      protectedGate: "machine_output_checked",
      claimant: demand.data.decisionOwner ?? "the decision owner",
      beneficiary: previous.data.actor ?? "the upstream role",
    };
  },
};

export const PRESETS: Preset[] = [prefilling, assisting];

export function presetById(id: string | null | undefined): Preset | null {
  return PRESETS.find((preset) => preset.id === id) ?? null;
}

/**
 * Resolve a preset against this graph without mutating it. Two calls on the same
 * graph return the same preview id; an applied graph reports alreadyApplied
 * instead of computing a second, rival preview.
 */
export function previewMechanism(
  nodes: BoardNode[],
  edges: BoardEdge[],
  presetId: string,
  options: { fork?: boolean } = {},
): MechanismPreview | null {
  const preset = presetById(presetId);
  if (!preset) return null;
  const identity = preset.identity({ nodes, edges });
  const built = preset.build({ nodes, edges, digits: identity });
  const already = built.ok ? preset.marker({ nodes, edges }) : false;
  const baseId = "mech-" + preset.id + "-" + identity;
  const previewId =
    already && options.fork
      ? baseId + "-fork-" + hash(identity + JSON.stringify(nodes.map((node) => node.id)))
      : baseId;
  const operator = operatorById(preset.operator);
  const candidate: Candidate = {
    id: previewId,
    mechanism: operator?.label ?? preset.title,
    rival: preset.stopCondition,
    nextTest:
      "Run the next week with the same cohort and check the " + (built.protectedGate ?? "release") + " gate.",
    stopIf: preset.stopCondition,
    sampleAccess: "unknown",
    conditionId: null,
    metric: preset.id === "assist_review" ? "throughput" : "review_minutes_released",
    estimatedTestMinutes: null,
    proposedBranchId: null,
    owner: built.claimant || "the decision owner",
    payer: built.beneficiary || undefined,
    burdenOwner: built.burdenOwner || undefined,
    newBurden: preset.addedBurden,
    evidenceClaimIds: built.sources,
    kind: "workflow",
    requiredConditions: built.protectedGate ? [built.protectedGate] : [],
    baselineRev: null,
    candidateRev: null,
  };
  return {
    previewId,
    presetId: preset.id,
    operator: preset.operator,
    title: preset.title,
    thesis: preset.thesis,
    applicability: { ok: built.ok, reasons: built.reasons },
    patches: built.patches,
    addNodes: built.addNodes,
    addEdges: built.addEdges,
    removeEdges: built.removeEdges,
    diff: built.diff,
    sources: built.sources,
    addedBurden: preset.addedBurden,
    burdenOwner: built.burdenOwner,
    protectedGate: built.protectedGate,
    stopCondition: preset.stopCondition,
    rollback: preset.rollback,
    claimant: built.claimant,
    beneficiary: built.beneficiary,
    candidate,
    alreadyApplied: already,
    fork: Boolean(options.fork && already),
  };
}

/** Apply a preview to a copy of the graph; the caller owns persistence/undo. */
export function applyPreview(
  nodes: BoardNode[],
  edges: BoardEdge[],
  preview: MechanismPreview,
): { nodes: BoardNode[]; edges: BoardEdge[] } {
  const nextNodes = nodes
    .filter((node) => !preview.addNodes.some((added) => added.id === node.id))
    .map((node) => {
      const patches = preview.patches.filter((patch) => patch.nodeId === node.id);
      if (patches.length === 0) return node;
      const data = { ...node.data } as Record<string, unknown>;
      for (const patch of patches) data[patch.field] = patch.after;
      return { ...node, data: data as BoardNode["data"] };
    });
  const nextEdges = edges
    .filter((edge) => !preview.removeEdges.includes(edge.id))
    .filter((edge) => !preview.addEdges.some((added) => added.id === edge.id));
  return {
    nodes: [...nextNodes, ...preview.addNodes],
    edges: [...nextEdges, ...preview.addEdges],
  };
}

export function presetOperator(presetId: PresetId): OperatorId | null {
  return PRESETS.find((preset) => preset.id === presetId)?.operator ?? null;
}

export function operatorCount(): number {
  return OPERATORS.length;
}
