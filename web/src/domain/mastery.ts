import type { DrillAttempt } from "../api/client";
import type { BoardNode } from "./types";
import { pluralUnit } from "./format";

export type DrillPhase = "mechanism" | "transfer";
export type DrillFamily =
  | "capacity_and_bottleneck"
  | "accountable_handoff"
  | "missing_input"
  /** Same sector, one decision-relevant fact changed (handbook 8, near transfer). */
  | "near_transfer"
  | "cross_sector";

export type CapacityKey = {
  now: number | null;
  transfer: number | null;
  binding?: string | null;
  bindingTransfer?: string | null;
};

export type DrillInputs = {
  nodeId: string;
  nodeTitle: string;
  resourceId: string;
  capacityNodeId: string;
  capacityResourceId: string;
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
  unitLabel: string;
  approver: string;
  artifact: string;
  missingField: string;
  /** Source versions and reviewer decisions the current item depends on. */
  evidenceRefs: string;
  cohort: string;
  /** The single fact a near-transfer item changes, and its two values. */
  changedFact?: { label: string; from: string; to: string } | null;
  /** The decision after the change; the reason is keyed from `changedFact`. */
  nearTransferDecision?: string | null;
  nearTransferAliases?: string[];
  /** Which pool binds after the change; the reason the learner must give. */
  bindingAfterChange?: string | null;
};

/** One decision-relevant fact a near-transfer item changes. */
export type ChangedFact = { label: string; from: string; to: string };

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
  /** Label aliases that earn credit for an equivalent term (handbook 8). */
  aliasesA?: string[];
  aliasesB?: string[];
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
  // Near transfer: the sector stays, one decision-relevant fact changes.
  { id: "near_transfer", label: "Same sector, one change" },
  // Far transfer: the same mechanism restated in another sector's vocabulary.
  { id: "cross_sector", label: "Cross-sector" },
];

function firstMissingField(
  processes: BoardNode[],
  pools: BoardNode[],
  demand: BoardNode | undefined,
): string {
  if (demand && demand.data.buyerMaxDays === null) return "buyer maximum days";
  if (demand && demand.data.unitPriceCents === null) return "selling price";
  if (processes.some((process) => typeof process.data.activeSeconds !== "number")) {
    return "active time";
  }
  if (
    pools.length === 0 ||
    pools.some((pool) => typeof pool.data.availableSeconds !== "number") ||
    processes.some(
      (process) =>
        Boolean(process.data.resourceId) &&
        !pools.some(
          (pool) =>
            (pool.data.resourceId ?? pool.id) === process.data.resourceId,
        ),
    )
  ) {
    return "pool availability";
  }
  return "none";
}

export function capacityInputs(
  nodes: BoardNode[],
  requestedUnits: number,
  capacity: CapacityKey,
  focusNodeId?: string | null,
): DrillInputs | null {
  const processes = nodes.filter((node) => node.data.family === "process");
  const pools = nodes.filter((node) => node.data.family === "constraint");
  const demand = nodes.find((node) => node.data.family === "demand");
  if (processes.length === 0) return null;
  // The handoff and missing-input families are anchored to the selected card
  // (or the first step). Capacity is computed from a step with a known time so
  // a hydrated route can still be practised; the two choices are kept apart so
  // one family cannot silently re-key another.
  const baseProcess =
    processes.find((node) => node.id === focusNodeId) ?? processes[0];
  const capacityProcess =
    processes.find(
      (node) =>
        typeof node.data.activeSeconds === "number" && node.data.activeSeconds > 0,
    ) ?? baseProcess;
  const capacityPool =
    pools.find(
      (candidate) =>
        (candidate.data.resourceId ?? candidate.id) === capacityProcess.data.resourceId,
    ) ?? pools[0];
  const activeSeconds = capacityProcess.data.activeSeconds;
  const availableSeconds = capacityPool?.data.availableSeconds;
  return {
    nodeId: baseProcess.id,
    nodeTitle: baseProcess.data.title,
    resourceId: baseProcess.data.resourceId ?? "operator",
    capacityNodeId: capacityProcess.id,
    capacityResourceId: capacityProcess.data.resourceId ?? "operator",
    perOrderMinutes:
      typeof activeSeconds === "number" && activeSeconds > 0 ? activeSeconds / 60 : null,
    availableMinutes:
      typeof availableSeconds === "number" && availableSeconds > 0
        ? availableSeconds / 60
        : null,
    setupMinutes:
      typeof capacityProcess.data.setupSeconds === "number"
        ? capacityProcess.data.setupSeconds / 60
        : null,
    batchSize:
      typeof capacityProcess.data.batchSize === "number" &&
      capacityProcess.data.batchSize > 0
        ? capacityProcess.data.batchSize
        : 1,
    processCount: processes.length,
    maxUnits: capacity.now,
    maxUnitsTransfer: capacity.transfer,
    bindingResource:
      capacity.binding ?? capacityProcess.data.resourceId ?? "operator",
    bindingTransfer:
      capacity.bindingTransfer ??
      capacity.binding ??
      capacityProcess.data.resourceId ??
      "operator",
    requestedUnits,
    unitLabel: demand?.data.unitLabel?.trim() || "order",
    // The authority is the accountable owner, or the reviewer named on the
    // step's own gate. The actor who does the work is not automatically the
    // person who can release it (handbook 8, "Practice that measures transfer").
    approver:
      baseProcess.data.owner?.trim() ||
      baseProcess.data.gates?.find((gate) => gate.reviewer?.trim())?.reviewer?.trim() ||
      "unassigned",
    artifact: baseProcess.data.artifactOut || "the accepted artifact",
    missingField: firstMissingField(processes, pools, demand),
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
  // Handbook 8, near transfer: "Keep the sector and change one decision-relevant
  // fact such as reviewer availability, delivery cutoff or missing approval. The
  // answer may remain the same. Require the learner to identify why." The changed
  // fact is named in the question and must be named in the reason, so the item
  // cannot be passed by repeating the mechanism answer.
  if (family === "near_transfer") {
    const changed = inputs.changedFact;
    if (!changed) return null;
    return {
      family,
      phase,
      nodeId: inputs.nodeId,
      variantId: `near-${phase}-${changed.label}-${changed.from}-${changed.to}`,
      fingerprint: [...fingerprintParts, changed.label, changed.from, changed.to].join("|"),
      question: `Same sector, one change: ${changed.label} is now ${changed.to} (it was ${changed.from}). What is the decision now, and why does it change or hold?`,
      context:
        "The answer may stay the same. The reason has to name the fact that changed and what it does to the decision.",
      labelA: "Decision",
      labelB: "Why",
      // The decision is the engine's answer at the new value. The reason is NOT
      // the question restated: naming the fact only repeats the prompt, so the
      // second mark asks what the change does to the binding constraint.
      expectedA: inputs.nearTransferDecision ?? "unchanged decision",
      expectedB: `binding constraint: ${inputs.bindingAfterChange ?? changed.label}`,
      aliasesA: inputs.nearTransferAliases,
    };
  }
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
      `capacity:${inputs.capacityNodeId}`,
      `capacityPool:${inputs.capacityResourceId}`,
    );
  }
  // The server stores at most 256 characters, so the evidence/source part is
  // folded into one short digest instead of joined verbatim.
  const fingerprint = (() => {
    const raw = fingerprintParts.join("|");
    if (raw.length <= 256) return raw;
    let hash = 0;
    for (let index = 0; index < raw.length; index += 1) {
      hash = (hash * 31 + raw.charCodeAt(index)) | 0;
    }
    return `${raw.slice(0, 200)}|h${(hash >>> 0).toString(36)}`;
  })();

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
    const unitPlural = pluralUnit(inputs.unitLabel);
    const basis =
      inputs.processCount > 1
        ? "With the current route's timings"
        : `At ${inputs.perOrderMinutes} operator minutes per order${shape}`;
    return {
      family,
      phase,
      nodeId: inputs.capacityNodeId,
      variantId: `cap-${phase}-${inputs.perOrderMinutes}-${available}-${inputs.requestedUnits}-${units}`,
      fingerprint,
      question:
        phase === "transfer"
          ? `A second operator frees 120 more minutes this week. ${basis} and ${available} available minutes, how many whole ${unitPlural} fit, and which pool binds?`
          : `${basis} and ${available} available minutes this week, how many whole ${unitPlural} fit, and which pool binds?`,
      context: `Requested: ${inputs.requestedUnits} ${unitPlural}. Capacity and time are the only inputs; price is not part of this item.`,
      labelA: `Whole ${unitPlural}`,
      labelB: "Binding resource",
      expectedA: String(units),
      expectedB: (phase === "transfer"
        ? inputs.bindingTransfer
        : inputs.bindingResource
      ).toLowerCase(),
    };
  }

  if (family === "accountable_handoff") {
    // No identified authority is itself the finding: the deliverable is a
    // justified hold, in the mechanism phase as well as the transfer phase.
    const unknownAuthority = inputs.approver === "unassigned";
    return {
      family,
      phase,
      nodeId: inputs.nodeId,
      variantId: `handoff-${phase}-${inputs.approver}-${inputs.artifact}`,
      fingerprint,
      question:
        phase === "transfer"
          ? `On “${inputs.nodeTitle}”, the named approver is unavailable. What must happen to the work, and what must stay in place?`
          : unknownAuthority
            ? `On “${inputs.nodeTitle}”, no accountable releaser is named. What must happen to the work, and what must stay in place?`
            : `On “${inputs.nodeTitle}”, who can release this work, and what exact artifact do they receive?`,
      context:
        "The actor who does the work is not automatically the person who can release it. " +
        "When the authority is not identified, a justified hold is the right decision — not a guess at a delegate.",
      labelA: phase === "transfer" || unknownAuthority ? "Disposition" : "Accountable approver",
      labelB: phase === "transfer" || unknownAuthority ? "What remains" : "Artifact received",
      // One changed condition, one changed answer: with no identified authority
      // the release must wait, where the mechanism item names the approver.
      expectedA:
        phase === "transfer" || unknownAuthority
          ? "hold and verify authority"
          : inputs.approver.toLowerCase(),
      expectedB:
        phase === "transfer" || unknownAuthority ? "keep the approval" : inputs.artifact.toLowerCase(),
      // Equivalent terms, not a looser test: each says the same decision.
      aliasesA:
        phase === "transfer" || unknownAuthority
          ? ["hold and verify", "hold until authority is confirmed"]
          : [],
      aliasesB:
        phase === "transfer" || unknownAuthority
          ? ["keep approval", "approval still required"]
          : [],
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
        ? `On “${inputs.nodeTitle}”, the previously missing field (${missing}) is now supplied. ` +
          "What should happen to the held work, and what must remain in place? Name the field that changed."
        : complete
          ? `No required field is missing on “${inputs.nodeTitle}”. What should happen to the work, and should anything be held?`
          : `On “${inputs.nodeTitle}”, which required field is missing, and should the work be held or released?`,
    context:
      "A missing fact is not a zero. The decision is to hold or release, and the approval right survives either way.",
    labelA: phase === "transfer" ? "Disposition" : "Missing field",
    labelB: phase === "transfer" ? "What remains" : "Disposition",
    // Handbook 8, near transfer: the answer may stay the same, but the learner
    // must identify *why*. Supplying the field does release the work, so the
    // transfer answer names the field that was supplied rather than a constant
    // "release" that two memorised words could satisfy for every case.
    expectedA: phase === "transfer" ? `release; ${missing.toLowerCase()} supplied` : missing.toLowerCase(),
    expectedB:
      phase === "transfer" ? "keep the approval" : complete ? "release" : "hold",
  };
}

function normalize(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201c\u201d]/g, "'")
    .toLowerCase()
    .replace(/[.,;:!?]+$/g, "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * A pure-number key accepts the number with a label around it.
 *
 * Handbook 8: "Use canonical entity IDs with label aliases so an equivalent
 * term can earn credit." The decision behind "14" is the count, so "14 cases"
 * earns it; "140" and "1 and 14" do not, because the answer names another
 * number or two of them.
 */
function numberAnswer(expected: string, answer: string): boolean {
  if (!/^\d+$/.test(expected)) return false;
  const numbers = normalize(answer).match(/\d+/g) ?? [];
  return numbers.length === 1 && numbers[0] === expected;
}

/** An expected phrase, its declared aliases, or the number rule. */
function matches(expected: string, aliases: string[] | undefined, answer: string): boolean {
  const value = normalize(answer);
  if (value === normalize(expected)) return true;
  if (numberAnswer(expected, answer)) return true;
  return (aliases ?? []).some((alias) => value === normalize(alias));
}

/** The one key that accepts a family of correct answers instead of a phrase. */
const HOLD_KEY = "hold and verify authority";

/**
 * Handbook 8: "If the authorized delegate is unknown, 'hold and verify
 * authority' is an eligible answer." The key is the decision, not the wording:
 * any answer that holds the work *and* says what it waits for is correct.
 */
export function isJustifiedHold(answer: string): boolean {
  const value = normalize(answer);
  if (!/\bhold\b/.test(value)) return false;
  // The polarity matters: "do not hold, just check" is the opposite decision.
  if (/\b(do not|don't|dont|never|no need to|without)\b[^.]{0,40}\bhold\b/.test(value)) return false;
  return /authorit|verif|confirm|approv|adjudicat|escalat|check/.test(value);
}

export function scoreItem(
  item: DrillItem,
  answerA: string,
  answerB: string,
): { score: number; aRight: boolean; bRight: boolean } {
  const expectedA = normalize(item.expectedA);
  const aRight =
    matches(item.expectedA, item.aliasesA, answerA) ||
    (expectedA === HOLD_KEY && isJustifiedHold(answerA));
  const bRight = matches(item.expectedB, item.aliasesB, answerB);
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
