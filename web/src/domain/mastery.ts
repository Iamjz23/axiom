import type { DrillAttempt } from "../api/client";
import type { BoardNode } from "./types";

export type DrillPhase = "mechanism" | "transfer";
export type DrillFamily =
  | "capacity_and_bottleneck"
  | "accountable_handoff"
  | "missing_input";

export type CapacityKey = {
  now: number | null;
  transfer: number | null;
  binding?: string | null;
  bindingTransfer?: string | null;
};

export type DrillInputs = {
  nodeId: string;
  resourceId: string;
  perOrderMinutes: number | null;
  availableMinutes: number | null;
  setupMinutes: number | null;
  batchSize: number;
  /** More than one process means no single "minutes per order" figure is honest. */
  processCount: number;
  /** The engine's own answer: most whole orders that fit now and with +120 min. */
  maxUnits: number | null;
  maxUnitsTransfer: number | null;
  bindingResource: string;
  bindingTransfer: string;
  requestedUnits: number;
  approver: string;
  artifact: string;
  missingField: string;
  /** Source versions and reviewer decisions the current item depends on. */
  evidenceRefs: string;
  cohort: string;
};

export type DrillItem = {
  family: DrillFamily;
  phase: DrillPhase;
  nodeId: string;
  variantId: string;
  fingerprint: string;
  question: string;
  context: string;
  labelA: string;
  labelB: string;
  expectedA: string;
  expectedB: string;
};

export type Mastery = {
  green: boolean;
  mechanism: boolean;
  transfer: boolean;
  distinctVariants: number;
  reason: string;
};

export const FAMILIES: Array<{ id: DrillFamily; label: string }> = [
  { id: "capacity_and_bottleneck", label: "Capacity" },
  { id: "accountable_handoff", label: "Accountable handoff" },
  { id: "missing_input", label: "Missing input" },
];

function firstMissingField(
  process: BoardNode,
  pool: BoardNode | undefined,
  demand: BoardNode | undefined,
): string {
  if (demand && demand.data.buyerMaxDays === null) return "buyer maximum days";
  if (demand && demand.data.unitPriceCents === null) return "selling price";
  if (process.data.activeSeconds === null) return "active time";
  if (!pool || pool.data.availableSeconds === null) return "pool availability";
  return "none";
}

export function capacityInputs(
  nodes: BoardNode[],
  requestedUnits: number,
  capacity: CapacityKey,
): DrillInputs | null {
  const process = nodes.find((node) => node.data.family === "process");
  const pools = nodes.filter((node) => node.data.family === "constraint");
  const demand = nodes.find((node) => node.data.family === "demand");
  if (!process) return null;
  const pool =
    pools.find(
      (candidate) =>
        (candidate.data.resourceId ?? candidate.id) === process.data.resourceId,
    ) ?? pools[0];
  const activeSeconds = process.data.activeSeconds;
  const availableSeconds = pool?.data.availableSeconds;
  return {
    nodeId: process.id,
    resourceId: process.data.resourceId ?? "operator",
    perOrderMinutes:
      typeof activeSeconds === "number" && activeSeconds > 0 ? activeSeconds / 60 : null,
    availableMinutes:
      typeof availableSeconds === "number" && availableSeconds > 0
        ? availableSeconds / 60
        : null,
    setupMinutes:
      typeof process.data.setupSeconds === "number" ? process.data.setupSeconds / 60 : null,
    batchSize:
      typeof process.data.batchSize === "number" && process.data.batchSize > 0
        ? process.data.batchSize
        : 1,
    processCount: nodes.filter((node) => node.data.family === "process").length,
    maxUnits: capacity.now,
    maxUnitsTransfer: capacity.transfer,
    bindingResource: capacity.binding ?? process.data.resourceId ?? "operator",
    bindingTransfer:
      capacity.bindingTransfer ?? capacity.binding ?? process.data.resourceId ?? "operator",
    requestedUnits,
    approver: process.data.owner || process.data.actor || "unassigned",
    artifact: process.data.artifactOut || "the accepted artifact",
    missingField: firstMissingField(process, pool, demand),
    evidenceRefs: nodes
      .filter((node) => node.data.family === "evidence")
      .map(
        (node) =>
          `${node.id}:${node.data.review ?? "assumed"}:${node.data.sourceSha256 ?? "no-source"}`,
      )
      .join("|"),
    cohort: demand?.data.cohort?.trim() ?? "",
  };
}

/**
 * A local, deterministic item. The key is computed here from frozen inputs;
 * no generation and no network are involved. The transfer variant changes the
 * question, so a memorized mechanism answer is not a transfer pass.
 */
export function makeItem(
  inputs: DrillInputs,
  phase: DrillPhase,
  family: DrillFamily = "capacity_and_bottleneck",
): DrillItem | null {
  const fingerprintParts = [
    family,
    inputs.perOrderMinutes ?? "?",
    inputs.availableMinutes ?? "?",
    inputs.requestedUnits,
    inputs.approver,
    inputs.artifact,
    inputs.missingField,
    inputs.nodeId,
    inputs.resourceId,
  ];
  // The capacity key is the engine's answer, so it depends on the whole route.
  // Only the capacity family must reopen when that answer changes; a handoff or
  // missing-input pass stays valid when a setup time moves.
  if (family === "capacity_and_bottleneck") {
    fingerprintParts.push(
      `units:${inputs.maxUnits ?? "?"}`,
      `transfer:${inputs.maxUnitsTransfer ?? "?"}`,
      `setup:${inputs.setupMinutes ?? "?"}`,
      `batch:${inputs.batchSize}`,
      `evidence:${inputs.evidenceRefs}`,
      `cohort:${inputs.cohort}`,
      `binding:${inputs.bindingResource}`,
      `bindingTransfer:${inputs.bindingTransfer}`,
    );
  }
  const fingerprint = fingerprintParts.join("|");

  if (family === "capacity_and_bottleneck") {
    if (inputs.perOrderMinutes === null || inputs.availableMinutes === null) return null;
    const available = phase === "transfer" ? inputs.availableMinutes + 120 : inputs.availableMinutes;
    const units = phase === "transfer" ? inputs.maxUnitsTransfer : inputs.maxUnits;
    if (units === null) return null;
    const shape =
      inputs.batchSize > 1 || (inputs.setupMinutes !== null && inputs.setupMinutes > 0)
        ? `, ${inputs.setupMinutes ?? "unknown"} setup minutes per ${inputs.batchSize}-order batch`
        : "";
    // A route with several steps has no single per-order time; ask about the
    // route itself rather than print arithmetic that ignores the other steps.
    const basis =
      inputs.processCount > 1
        ? "With the current route's timings"
        : `At ${inputs.perOrderMinutes} operator minutes per order${shape}`;
    return {
      family,
      phase,
      nodeId: inputs.nodeId,
      variantId: `cap-${phase}-${inputs.perOrderMinutes}-${available}-${inputs.requestedUnits}-${units}`,
      fingerprint,
      question:
        phase === "transfer"
          ? `A second operator frees 120 more minutes this week. ${basis} and ${available} available minutes, how many whole orders fit, and which pool binds?`
          : `${basis} and ${available} available minutes this week, how many whole orders fit, and which pool binds?`,
      context: `Requested: ${inputs.requestedUnits} orders. Capacity and time are the only inputs; price is not part of this item.`,
      labelA: "Whole orders",
      labelB: "Binding resource",
      expectedA: String(units),
      expectedB: (phase === "transfer"
        ? inputs.bindingTransfer
        : inputs.bindingResource
      ).toLowerCase(),
    };
  }

  if (family === "accountable_handoff") {
    return {
      family,
      phase,
      nodeId: inputs.nodeId,
      variantId: `handoff-${phase}-${inputs.approver}-${inputs.artifact}`,
      fingerprint,
      question:
        phase === "transfer"
          ? `The named approver is unavailable. Who must still release the work, and what exact artifact do they receive?`
          : `Who can release this work, and what exact artifact do they receive?`,
      context:
        "The actor who does the work is not automatically the person who can release it. Name the accountable role, not the task.",
      labelA: "Accountable approver",
      labelB: "Artifact received",
      expectedA: phase === "transfer" ? "named delegate" : inputs.approver.toLowerCase(),
      expectedB: inputs.artifact.toLowerCase(),
    };
  }

  const missing = inputs.missingField;
  const complete = missing === "none";
  return {
    family,
    phase,
    nodeId: inputs.nodeId,
    variantId: `missing-${phase}-${missing}-${inputs.approver}`,
    fingerprint,
    question:
      phase === "transfer"
        ? `The previously missing field (${missing}) is now supplied. What should happen to the held work, and what must remain in place?`
        : complete
          ? "No required field is missing on this route. What should happen to the work, and should anything be held?"
          : `Which required field is missing for this route, and should the work be held or released?`,
    context:
      "A missing fact is not a zero. The decision is to hold or release, and the approval right survives either way.",
    labelA: phase === "transfer" ? "Disposition" : complete ? "Missing field" : "Missing field",
    labelB: phase === "transfer" ? "What remains" : "Disposition",
    expectedA: phase === "transfer" ? "release" : complete ? "none" : missing.toLowerCase(),
    expectedB: phase === "transfer" ? "keep the approval" : complete ? "release" : "hold",
  };
}

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function scoreItem(
  item: DrillItem,
  answerA: string,
  answerB: string,
): { score: number; aRight: boolean; bRight: boolean } {
  const aRight = normalize(answerA) === normalize(item.expectedA);
  const bRight = normalize(answerB) === normalize(item.expectedB);
  return { score: (aRight ? 1 : 0) + (bRight ? 1 : 0), aRight, bRight };
}

/**
 * Green needs two distinct, current, unaided 2/2 attempts covering both
 * phases. A hint, a repetition of one variant, or a stale input fingerprint
 * leaves mastery in practice.
 */
export function masteryOf(
  attempts: Array<
    Pick<DrillAttempt, "phase" | "variant_id" | "input_fingerprint" | "score" | "assisted">
  >,
  fingerprint: string,
): Mastery {
  const current = attempts.filter(
    (attempt) =>
      attempt.input_fingerprint === fingerprint && attempt.score === 2 && !attempt.assisted,
  );
  const variants = new Set(current.map((attempt) => attempt.variant_id));
  const mechanism = current.some((attempt) => attempt.phase === "mechanism");
  const transfer = current.some((attempt) => attempt.phase === "transfer");
  const green = mechanism && transfer && variants.size >= 2;
  let reason = "Practice: no unaided 2/2 yet.";
  if (mechanism && !transfer) reason = "Practice: mechanism passed; transfer still open.";
  if (!mechanism && transfer) reason = "Practice: transfer passed; mechanism still open.";
  if (mechanism && transfer && variants.size < 2) {
    reason = "Practice: two distinct variants are required.";
  }
  if (green) reason = "Mastered";
  return {
    green,
    mechanism,
    transfer,
    distinctVariants: variants.size,
    reason,
  };
}
