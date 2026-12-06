import type { DrillAttempt } from "../api/client";
import type { BoardNode } from "./types";

export type DrillPhase = "mechanism" | "transfer";

export type DrillInputs = {
  nodeId: string;
  perOrderMinutes: number;
  availableMinutes: number;
  requestedUnits: number;
};

export type DrillItem = {
  family: "capacity_and_bottleneck";
  phase: DrillPhase;
  nodeId: string;
  variantId: string;
  fingerprint: string;
  question: string;
  context: string;
  expectedUnits: number;
  expectedResource: "operator";
};

export type Mastery = {
  green: boolean;
  mechanism: boolean;
  transfer: boolean;
  distinctVariants: number;
  reason: string;
};

export function capacityInputs(
  nodes: BoardNode[],
  requestedUnits: number,
): DrillInputs | null {
  const process = nodes.find((node) => node.data.family === "process");
  const pool = nodes.find((node) => node.data.family === "constraint");
  if (!process || !pool) return null;
  const activeSeconds = process.data.activeSeconds;
  const availableSeconds = pool.data.availableSeconds;
  if (typeof activeSeconds !== "number" || typeof availableSeconds !== "number") return null;
  if (activeSeconds <= 0 || availableSeconds <= 0) return null;
  return {
    nodeId: process.id,
    perOrderMinutes: activeSeconds / 60,
    availableMinutes: availableSeconds / 60,
    requestedUnits,
  };
}

/**
 * A local, deterministic item. The key is computed here from frozen inputs;
 * no generation and no network are involved. The transfer variant changes the
 * capacity, so a memorized answer is not a transfer pass.
 */
export function makeItem(inputs: DrillInputs, phase: DrillPhase): DrillItem {
  const available = phase === "transfer" ? inputs.availableMinutes + 120 : inputs.availableMinutes;
  const units = Math.floor(available / inputs.perOrderMinutes);
  const fingerprint = `cap|${inputs.perOrderMinutes}|${inputs.availableMinutes}|${inputs.requestedUnits}|${inputs.nodeId}`;
  return {
    family: "capacity_and_bottleneck",
    phase,
    nodeId: inputs.nodeId,
    variantId: `cap-${phase}-${inputs.perOrderMinutes}-${available}-${inputs.requestedUnits}`,
    fingerprint,
    question:
      phase === "transfer"
        ? `A second operator frees 120 more minutes this week. At ${inputs.perOrderMinutes} minutes per order and ${available} available minutes, how many whole orders fit, and which pool binds?`
        : `At ${inputs.perOrderMinutes} operator minutes per order and ${available} available minutes this week, how many whole orders fit, and which pool binds?`,
    context: `Requested: ${inputs.requestedUnits} orders. Capacity and time are the only inputs; price is not part of this item.`,
    expectedUnits: units,
    expectedResource: "operator",
  };
}

export function scoreItem(
  item: DrillItem,
  units: string,
  resource: string,
): { score: number; unitsRight: boolean; resourceRight: boolean } {
  const parsed = Number(units);
  const unitsRight = Number.isFinite(parsed) && Math.trunc(parsed) === item.expectedUnits;
  const resourceRight = resource === item.expectedResource;
  return { score: (unitsRight ? 1 : 0) + (resourceRight ? 1 : 0), unitsRight, resourceRight };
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
