import { ROUTED_ENGINE_VERSION, simulateRouted } from "../engine/routed.mjs";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import { gateSourceId } from "./gateSource";
import { routedSpecCounts } from "./routedProjection";

/**
 * The stress library (handbook M5.1, drift D-40).
 *
 * Every patch is versioned and carries what a reader needs to judge it: the TYPED
 * UNIT of the quantity it moves, the CARD IDS it acts on, an ORIGIN that says
 * whether it is a design assumption or a recorded source (a patch may not claim
 * an interview that did not happen), a typed applicability check, its MAXIMUM
 * BREADTH, a deterministic order and the REVERSAL OBSERVATION that would show its
 * premise is false.
 *
 * The suite runs every patch against the SAME frozen baseline, in one fixed order,
 * and reports passed / failed / refused / skipped / inapplicable with the reason
 * and the affected case ids. Two runs on the same frozen baseline and library
 * produce byte-identical reports.
 *
 * A failure patch may actually fail the design: the design that ignores a stress
 * it should feel is reported as **failed** ("the design did not notice"), never as
 * a pass. A malformed input the engine correctly refuses is **refused** — the
 * engine behaved, the candidate did not fail.
 *
 * A buyer scenario (a refused fee, an incumbent's rival offer) drives a typed
 * acceptance gate. A recorded refusal fails the design, a sourced acceptance
 * passes it, and no recorded value at all is **blocked pending evidence**: the
 * suite opens the demand question instead of calling an unknown a pass (handbook
 * AI-1/AI-2). Every failed or blocked scenario keeps its exact patched inputs and
 * the resulting metrics as a structured counterexample that the solver reproduces.
 */
export const STRESS_LIBRARY_VERSION = "stress-library/3";

export type StressKind = "failure" | "control";

/** The unit of the quantity a patch moves. A change is never reported unitless. */
export type StressUnit =
  | "seconds"
  | "cases"
  | "cents"
  | "ratio"
  | "gate_state"
  | "none";

/**
 * Where a patch came from. A stimulus is either a stated design assumption or a
 * recorded source; there is no third origin that implies an interview.
 */
export type StressOrigin =
  | { kind: "design_assumption"; detail: string }
  | { kind: "recorded_source"; detail: string; sourceId: string }
  | { kind: "control"; detail: string };

/** What the patch measures: the design must feel it, or be unchanged by it. */
export type StressExpectation =
  | "fails_safely"
  | "costs_more"
  | "observes"
  | "unchanged"
  | "serves_at_least"
  | "refuses"
  | "buyer_gate";

/** Where the patch acts, so its affected card ids are resolvable. */
export type StressTarget =
  | { kind: "pool"; poolId: string }
  | { kind: "arm"; arm: "standard" | "exception" }
  | { kind: "gate"; gateId: string }
  | { kind: "cases" }
  | { kind: "money"; gateId?: string }
  | { kind: "none" };

/** A typed refusal to apply a patch, so "why not" is machine-readable. */
export type StressApplicability =
  | { ok: true }
  | {
      ok: false;
      code:
        | "no_reviewing_pool"
        | "no_exception_mix"
        | "no_hold_gate"
        | "no_standard_arm"
        | "no_fee"
        | "no_price"
        | "no_affected_card";
      reason: string;
    };

/** The cards this frozen baseline was compiled from, for the affected-card list. */
export type StressCards = {
  /** The split card that records the two class counts. */
  split?: string | null;
  /** The demand card that records the price. */
  demand?: string | null;
  /** Routed pool id -> the constraint card that owns it. */
  pools?: Record<string, string>;
  /** Gate id -> the card that carries the gate. */
  gates?: Record<string, string>;
};

export type FrozenRoutedCase = {
  /** Stable identity of the frozen baseline; a report names it. */
  baselineId: string;
  spec: RoutedSpec;
  /** Optional: the cards the spec came from, so a patch names the ones it touches. */
  cards?: StressCards;
};

/** A declared scenario value that is not a field of the route (a rival's price). */
export type StressParameters = Record<string, number>;

export type StressPatch = {
  id: string;
  version: number;
  title: string;
  origin: StressOrigin;
  kind: StressKind;
  expectation: StressExpectation;
  /** Maximum number of cases a report may name for this patch. */
  breadth: number;
  unit: StressUnit;
  /** What the patch changes, in that unit. */
  change: string;
  /** The observation that would show this stimulus is not the week's condition. */
  reversal: string;
  /** The acceptance gate a buyer scenario drives (expectation "buyer_gate"). */
  gateId?: string;
  /** The demand question a buyer scenario opens when its gate has no recorded value. */
  question?: (spec: RoutedSpec) => string;
  /** Declared scenario values the patch supplies besides the spec fields it edits. */
  parameters?: (spec: RoutedSpec) => StressParameters;
  target: (frozen: FrozenRoutedCase) => StressTarget;
  applies: (frozen: FrozenRoutedCase) => StressApplicability;
  apply: (spec: RoutedSpec) => RoutedSpec;
};

/**
 * One exact input change a scenario made: the path into the frozen route spec,
 * the recorded value and the patched value. Replaying these on the same
 * route reproduces the scenario's result (`replayStressInputs`).
 */
export type StressInput = { path: string; before: unknown; after: unknown };

export const COUNTEREXAMPLE_VERSION = "counterexample/1";

/**
 * The exact counterexample of a failed (or blocked) scenario: the scenario id,
 * the patched input values and the metric values they produced. It is data, not
 * prose, so a reader can re-run it; it is kept compact because a notebook stores
 * it as one short line.
 */
export type StressCounterexample = {
  v: typeof COUNTEREXAMPLE_VERSION;
  scenario: string;
  /** The version of the scenario's patch; the library and engine versions live on the run. */
  patch: number;
  inputs: StressInput[];
  parameters: StressParameters;
  /**
   * For a buyer scenario: the acceptance gate it drives and the value the route
   * records for it (null when the route carries no such gate). A recorded refusal
   * is a fact, not a patch, so it appears here and not among the inputs.
   */
  gate?: { id: string; recorded: "pass" | "fail" | "unknown" | null };
  /** True when a stored line was too long to keep the inputs; they are then not replayable. */
  inputsOmitted?: true;
  metrics: {
    completed: number;
    held: number;
    rejected: number;
    deferred: number;
    capacityUnknown: number;
    minutes: number;
  };
};

export type StressOutcome = {
  patchId: string;
  version: number;
  title: string;
  kind: StressKind;
  /** The fixed position in the library's deterministic order (0-based). */
  order: number;
  unit: StressUnit;
  change: string;
  origin: StressOrigin;
  reversal: string;
  breadth: number;
  affectedCardIds: string[];
  status: "passed" | "failed" | "refused" | "skipped" | "inapplicable" | "blocked_pending_evidence";
  reason: string;
  /** The exact inputs and resulting metrics of a failed or blocked scenario. */
  counterexample?: StressCounterexample | null;
  caseIds: string[];
  detail: {
    completed: number | null;
    held: number;
    rejected: number;
    deferred: number;
    capacityUnknown: number;
    unknownGates: string[];
    minutes: number;
    revenueKnown: boolean;
  } | null;
};

export type StressReport = {
  baselineId: string;
  /** The digest of the frozen baseline that was replayed, not of the live graph. */
  baselineDigest: string;
  engineVersion: string;
  libraryVersion: string;
  outcomes: StressOutcome[];
  counts: {
    passed: number;
    failed: number;
    refused: number;
    skipped: number;
    inapplicable: number;
    blocked: number;
    total: number;
  };
  statement: string;
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** JSON with sorted keys at every depth: the input of every digest here. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const record = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(record)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + stableStringify(record[key]))
      .join(",") +
    "}"
  );
}

/**
 * A deterministic 64-bit content hash (FNV-1a over the stable encoding), in hex.
 *
 * This is an identity for "the same candidate" and "the same frozen baseline", not
 * a cryptographic signature: it is computed in the browser so a duplicate can be
 * caught before anything is replayed.
 */
export function contentHash(value: unknown): string {
  const text = stableStringify(value);
  const fnv = (input: string, seed: number) => {
    let hash = seed >>> 0;
    for (let index = 0; index < input.length; index += 1) {
      hash ^= input.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  };
  // Two directions of the same text: a local identity, not a signature.
  const forward = fnv(text, 0x811c9dc5);
  const backward = fnv([...text].reverse().join(""), 0x01000193);
  return forward.toString(16).padStart(8, "0") + backward.toString(16).padStart(8, "0");
}

export function originText(origin: StressOrigin): string {
  const prefix =
    origin.kind === "design_assumption"
      ? "Design assumption"
      : origin.kind === "recorded_source"
        ? "Recorded source " + origin.sourceId
        : "Control";
  return prefix + ": " + origin.detail;
}

function reviewPool(spec: RoutedSpec) {
  return spec.pools.find((pool) => pool.id !== spec.intake?.poolId)?.id ?? null;
}

function setPool(spec: RoutedSpec, poolId: string, availableSeconds: number | null): RoutedSpec {
  const next = clone(spec);
  for (const pool of next.pools) {
    if (pool.id === poolId) pool.availableSeconds = availableSeconds;
  }
  return next;
}

function caseIdsFor(result: RoutedResult, poolId: string | null, limit: number): string[] {
  const touched = result.trace
    .filter((entry) =>
      poolId === null
        ? true
        : Object.keys(entry.charged).includes(poolId) || entry.disposition === "deferred",
    )
    .map((entry) => entry.id);
  return touched.slice(0, limit);
}

function baseline(spec: RoutedSpec) {
  const result = simulateRouted(spec);
  return {
    result,
    completed: result.ledger.completed,
    held: result.ledger.held,
    deferred: result.ledger.deferred,
  };
}

function poolTarget(frozen: FrozenRoutedCase): StressTarget {
  const pool = reviewPool(frozen.spec);
  return pool ? { kind: "pool", poolId: pool } : { kind: "none" };
}

function gateTarget(frozen: FrozenRoutedCase): StressTarget {
  return frozen.spec.hold ? { kind: "gate", gateId: frozen.spec.hold.gateId } : { kind: "none" };
}

function noPool(): StressApplicability {
  return { ok: false, code: "no_reviewing_pool", reason: "the route has no reviewing pool" };
}

/** The acceptance gate a refused fee drives: the buyer's willingness to pay. */
export const BUYER_FEE_GATE = "buyer_accepts_fee";
/** The acceptance gate a rival offer drives: evidence the buyer stays at this price. */
export const SWITCHING_COST_GATE = "switching_cost_evidenced";
/** The rival's price in the declared incumbent scenario: one fifth below the candidate's. */
const RIVAL_PRICE_PERCENT = 80;

function feeCents(spec: RoutedSpec): number {
  return typeof spec.unitPriceCents === "number" && spec.unitPriceCents > 0 ? spec.unitPriceCents : 0;
}

function rivalPriceCents(spec: RoutedSpec): number {
  return Math.floor((feeCents(spec) * RIVAL_PRICE_PERCENT) / 100);
}

/** Set a gate to a state and make it a condition of release, on a copy. */
function withRequiredGate(spec: RoutedSpec, gateId: string, state: "pass" | "fail" | "unknown"): RoutedSpec {
  const next = clone(spec);
  const gates = next.gates ?? [];
  const gate = gates.find((entry) => entry.id === gateId);
  if (gate) gate.state = state;
  else gates.push({ id: gateId, state });
  next.gates = gates;
  const required = next.requiredGates ?? [];
  if (!required.includes(gateId)) required.push(gateId);
  next.requiredGates = required;
  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function diffInto(path: string, before: unknown, after: unknown, out: StressInput[]) {
  if (stableStringify(before) === stableStringify(after)) return;
  if (Array.isArray(before) && Array.isArray(after)) {
    const length = Math.max(before.length, after.length);
    for (let index = 0; index < length; index += 1) {
      diffInto(path + "[" + index + "]", before[index], after[index], out);
    }
    return;
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
      diffInto(path ? path + "." + key : key, before[key], after[key], out);
    }
    return;
  }
  out.push({ path, before: before ?? null, after: after ?? null });
}

/**
 * The exact input changes between a frozen route and its patched copy, as paths
 * in a fixed (sorted-key, indexed-array) order. This is what makes a failed
 * scenario reproducible: the inputs are values, not a description of them.
 */
export function stressInputs(before: RoutedSpec, after: RoutedSpec): StressInput[] {
  const out: StressInput[] = [];
  diffInto("", JSON.parse(JSON.stringify(before)), JSON.parse(JSON.stringify(after)), out);
  return out;
}

function setAtPath(root: Record<string, unknown>, path: string, value: unknown) {
  const tokens = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((match) =>
    match[2] !== undefined ? Number(match[2]) : match[1],
  );
  let cursor: unknown = root;
  tokens.forEach((token, index) => {
    const last = index === tokens.length - 1;
    const container = cursor as Record<string | number, unknown>;
    if (last) {
      container[token] = value;
      return;
    }
    if (container[token] === undefined || container[token] === null) {
      container[token] = typeof tokens[index + 1] === "number" ? [] : {};
    }
    cursor = container[token];
  });
}

/** Apply recorded counterexample inputs to a route: the inverse of `stressInputs`. */
export function applyStressInputs(spec: RoutedSpec, inputs: ReadonlyArray<StressInput>): RoutedSpec {
  const next = clone(spec) as unknown as Record<string, unknown>;
  for (const input of inputs) setAtPath(next, input.path, input.after === null ? undefined : input.after);
  return JSON.parse(JSON.stringify(next)) as RoutedSpec;
}

/**
 * Re-run a recorded counterexample's inputs through the solver on the route it
 * came from and return the metric values it produces. A counterexample whose
 * replay does not equal its stored metrics is not reproducible.
 */
export function replayStressInputs(
  spec: RoutedSpec,
  counterexample: Pick<StressCounterexample, "inputs">,
): StressCounterexample["metrics"] {
  const result = simulateRouted(applyStressInputs(spec, counterexample.inputs));
  return metricsOf(result);
}

function metricsOf(result: RoutedResult): StressCounterexample["metrics"] {
  return {
    completed: result.ledger.completed,
    held: result.ledger.held,
    rejected: result.ledger.rejected,
    deferred: result.ledger.deferred,
    capacityUnknown: result.ledger.capacityUnknown,
    minutes: minutes(result),
  };
}

/** The longest line a notebook accepts for one counterexample. */
export const COUNTEREXAMPLE_LINE_LIMIT = 500;

type EncodedCounterexample = {
  scenario: string;
  patch: number;
  inputs?: Array<[string, unknown, unknown]>;
  parameters?: StressParameters;
  gate?: StressCounterexample["gate"];
  metrics: StressCounterexample["metrics"];
  /** Set when the inputs did not fit one line and were left out of it. */
  omitted?: true;
};

/**
 * The one-line form a notebook stores: a version tag, then compact JSON (inputs as
 * [path, before, after] triples). A line is at most 500 characters. A counterexample
 * that does not fit drops its optional parts in a fixed order - the scenario's
 * parameters, then the gate, then the inputs (marked `omitted`) - and always keeps
 * the scenario id, the patch version and the metric values.
 */
export function encodeCounterexample(counterexample: StressCounterexample): string {
  const build = (parts: { parameters: boolean; gate: boolean; inputs: boolean }): string => {
    const body: EncodedCounterexample = {
      scenario: counterexample.scenario,
      patch: counterexample.patch,
      ...(parts.inputs
        ? { inputs: counterexample.inputs.map((input) => [input.path, input.before, input.after] as [string, unknown, unknown]) }
        : { omitted: true as const }),
      ...(parts.parameters && Object.keys(counterexample.parameters).length > 0
        ? { parameters: counterexample.parameters }
        : {}),
      ...(parts.gate && counterexample.gate ? { gate: counterexample.gate } : {}),
      metrics: counterexample.metrics,
    };
    return COUNTEREXAMPLE_VERSION + " " + JSON.stringify(body);
  };
  for (const parts of [
    { parameters: true, gate: true, inputs: true },
    { parameters: false, gate: true, inputs: true },
    { parameters: false, gate: false, inputs: true },
    { parameters: false, gate: false, inputs: false },
  ]) {
    const line = build(parts);
    if (line.length <= COUNTEREXAMPLE_LINE_LIMIT) return line;
  }
  return build({ parameters: false, gate: false, inputs: false });
}

/** Read a stored line back; anything that is not a counterexample is prose. */
export function decodeCounterexample(line: string): StressCounterexample | null {
  if (!line.startsWith(COUNTEREXAMPLE_VERSION + " ")) return null;
  try {
    const parsed = JSON.parse(line.slice(COUNTEREXAMPLE_VERSION.length + 1)) as EncodedCounterexample;
    if (!parsed || typeof parsed.scenario !== "string" || !parsed.metrics) return null;
    return {
      v: COUNTEREXAMPLE_VERSION,
      scenario: parsed.scenario,
      patch: parsed.patch,
      inputs: (parsed.inputs ?? []).map(([path, before, after]) => ({ path, before, after })),
      parameters: parsed.parameters ?? {},
      ...(parsed.gate ? { gate: parsed.gate } : {}),
      ...(parsed.omitted ? { inputsOmitted: true as const } : {}),
      metrics: parsed.metrics,
    };
  } catch {
    return null;
  }
}

export const STRESS_PATCHES: StressPatch[] = [
  {
    id: "missing_capacity",
    version: 2,
    title: "Missing capacity data",
    origin: {
      kind: "design_assumption",
      detail:
        "the capacity export omits the reviewing pool, so its availability is unknown rather than large",
    },
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    unit: "seconds",
    change: "reviewing pool availability: recorded → unknown",
    reversal:
      "If the export still carries a capacity figure for the reviewing pool, this is not the missing-data week; reverse the patch and rerun before judging the design.",
    target: poolTarget,
    applies: ({ spec }) => {
      const pool = reviewPool(spec);
      return pool
        ? { ok: true }
        : { ok: false, code: "no_reviewing_pool", reason: "the route has no reviewing pool to leave unknown" };
    },
    apply: (spec) => setPool(spec, reviewPool(spec)!, null),
  },
  {
    id: "coupled_mix",
    version: 2,
    title: "Coupled volume and exception mix",
    origin: {
      kind: "design_assumption",
      detail:
        "two more cases arrive in the same week and both take the exception arm; the volume and the mix move together",
    },
    kind: "failure",
    expectation: "costs_more",
    breadth: 10,
    unit: "cases",
    change: "exception cases +2 and requested cases +2 (the same week, a heavier mix)",
    reversal:
      "If the week's split shows the same exception count and the same volume, this couple did not happen; reverse the patch and rerun before judging the design.",
    target: () => ({ kind: "cases" }),
    applies: ({ spec }) => {
      const exception = routedSpecCounts(spec.cases).exception;
      return exception > 0 && exception < spec.requestedUnits
        ? { ok: true }
        : { ok: false, code: "no_exception_mix", reason: "the route has no exception mix to shift" };
    },
    apply: (spec) => {
      // The engine requires the classes to add up to the requested cases, so a
      // heavier mix that arrives with more volume moves both: this is a coupled
      // stimulus, not a re-cut of the same week.
      const next = clone(spec);
      if (Array.isArray(next.cases)) {
        next.cases.push(
          { id: `stress-exc-${next.cases.length + 1}`, route: "exception" },
          { id: `stress-exc-${next.cases.length + 2}`, route: "exception" },
        );
      } else {
        next.cases.exception += 2;
      }
      next.requestedUnits += 2;
      return next;
    },
  },
  {
    id: "reviewer_absent",
    version: 2,
    title: "Reviewer absent",
    origin: {
      kind: "design_assumption",
      detail: "the only reviewer is away for the week, so the pool has no availability at all",
    },
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    unit: "seconds",
    change: "reviewing pool availability → 0 seconds",
    reversal:
      "If the roster shows the reviewing pool staffed that week, the absence did not happen; reverse the patch and rerun before judging the design.",
    target: poolTarget,
    applies: ({ spec }) => (reviewPool(spec) ? { ok: true } : noPool()),
    apply: (spec) => setPool(spec, reviewPool(spec)!, 0),
  },
  {
    id: "delayed_approval",
    version: 2,
    title: "Delayed approval",
    origin: {
      kind: "design_assumption",
      detail: "the release authority is on leave, so the hold gate has no decided value",
    },
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    unit: "gate_state",
    change: "the hold gate's state → unknown, and the hold moves before the exception arm",
    reversal:
      "If the release decision was recorded on the day, the approval was not delayed; reverse the patch and rerun before judging the design.",
    target: gateTarget,
    applies: ({ spec }) =>
      spec.hold
        ? { ok: true }
        : { ok: false, code: "no_hold_gate", reason: "the route has no hold gate to delay" },
    apply: (spec) => {
      const next = clone(spec);
      if (next.hold) {
        const gate = next.gates?.find((entry) => entry.id === next.hold!.gateId);
        if (gate) gate.state = "unknown";
        else next.gates = [...(next.gates ?? []), { id: next.hold.gateId, state: "unknown" }];
        next.hold.placement = "before_exception";
      }
      return next;
    },
  },
  {
    id: "budget_refusal",
    version: 3,
    title: "Budget refusal",
    origin: {
      kind: "design_assumption",
      detail:
        "the buyer refuses the stated fee this week, so the acceptance gate for the fee fails and no priced unit is accepted",
    },
    kind: "failure",
    expectation: "buyer_gate",
    breadth: 10,
    unit: "gate_state",
    change: "the buyer's fee acceptance gate (" + BUYER_FEE_GATE + ") → fail, and release requires it",
    reversal:
      "If the purchase order or signed fee acceptance for the week exists, the refusal did not happen; record it as gate " +
      BUYER_FEE_GATE +
      " = pass and rerun before judging the design.",
    gateId: BUYER_FEE_GATE,
    question: (spec) =>
      "Will the buyer pay " + feeCents(spec) + " cents per unit? No sourced willingness-to-buy is recorded.",
    target: () => ({ kind: "money", gateId: BUYER_FEE_GATE }),
    applies: ({ spec }) =>
      feeCents(spec) > 0
        ? { ok: true }
        : {
            ok: false,
            code: "no_fee",
            reason: "the route carries no unit price, so there is no fee for a buyer to refuse",
          },
    apply: (spec) => withRequiredGate(spec, BUYER_FEE_GATE, "fail"),
  },
  {
    id: "incumbent_response",
    version: 3,
    title: "Incumbent response",
    origin: {
      kind: "design_assumption",
      detail:
        "the incumbent answers with a rival offer " +
        (100 - RIVAL_PRICE_PERCENT) +
        "% below the candidate's price, and the buyer stays only with evidence of a switching cost",
    },
    kind: "failure",
    expectation: "buyer_gate",
    breadth: 10,
    unit: "cents",
    change:
      "a rival offer at " +
      RIVAL_PRICE_PERCENT +
      "% of the candidate's unit price; the buyer's switching-cost gate (" +
      SWITCHING_COST_GATE +
      ") → fail, and release requires it",
    reversal:
      "If the incumbent's price is unchanged in the following period, or the buyer's switching cost is on record, no rival offer is in play; record gate " +
      SWITCHING_COST_GATE +
      " = pass (or the rival's actual price) and rerun before judging the design.",
    gateId: SWITCHING_COST_GATE,
    question: (spec) =>
      "What keeps the buyer at " +
      feeCents(spec) +
      " cents when a rival offers " +
      rivalPriceCents(spec) +
      " cents? No switching-cost evidence is recorded.",
    parameters: (spec) => ({
      candidatePriceCents: feeCents(spec),
      rivalPriceCents: rivalPriceCents(spec),
    }),
    target: () => ({ kind: "money", gateId: SWITCHING_COST_GATE }),
    applies: ({ spec }) =>
      feeCents(spec) > 0
        ? { ok: true }
        : {
            ok: false,
            code: "no_price",
            reason: "the route carries no unit price, so there is no price for a rival to undercut",
          },
    apply: (spec) => withRequiredGate(spec, SWITCHING_COST_GATE, "fail"),
  },
  {
    id: "malformed_capacity",
    version: 2,
    title: "Malformed capacity value",
    origin: {
      kind: "design_assumption",
      detail: "the export prints a negative capacity for the reviewing pool",
    },
    kind: "failure",
    expectation: "refuses",
    breadth: 10,
    unit: "seconds",
    change: "reviewing pool availability → −60 seconds",
    reversal:
      "If the engine can no longer refuse a negative capacity, the guard itself has been lost; that is a defect in the product, not a stress on the design.",
    target: poolTarget,
    applies: () => ({ ok: true }),
    apply: (spec) => {
      const pool = reviewPool(spec);
      return setPool(spec, pool ?? spec.pools[0].id, -60);
    },
  },
  {
    id: "control_normal",
    version: 2,
    title: "Control: the normal week",
    origin: { kind: "control", detail: "the baseline itself must reproduce its own result" },
    kind: "control",
    expectation: "unchanged",
    breadth: 10,
    unit: "none",
    change: "nothing",
    reversal: "A control has nothing to reverse; a changed result is the failure.",
    target: () => ({ kind: "none" }),
    applies: () => ({ ok: true }),
    apply: (spec) => clone(spec),
  },
  {
    id: "control_success",
    version: 2,
    title: "Control: a larger reviewing pool",
    origin: {
      kind: "control",
      detail: "a known improvement must be visible, not hidden by the suite",
    },
    kind: "control",
    expectation: "serves_at_least",
    breadth: 10,
    unit: "seconds",
    change: "reviewing pool availability + 1 hour",
    reversal: "A control has nothing to reverse; fewer releases is the failure.",
    target: poolTarget,
    applies: ({ spec }) => (reviewPool(spec) ? { ok: true } : noPool()),
    apply: (spec) => {
      const pool = spec.pools.find((entry) => entry.id === reviewPool(spec));
      return setPool(spec, reviewPool(spec)!, (pool?.availableSeconds ?? 0) + 3600);
    },
  },
];

/**
 * The library in its one deterministic order: by id. Computed per run so a patch
 * added to the library is ordered by its id like every other, never appended.
 */
export function stressOrder(): StressPatch[] {
  return [...STRESS_PATCHES].sort((left, right) => left.id.localeCompare(right.id));
}

export function stressPatchById(id: string): StressPatch | null {
  return STRESS_PATCHES.find((patch) => patch.id === id) ?? null;
}

export function affectedCards(frozen: FrozenRoutedCase, target: StressTarget): string[] {
  const cards = frozen.cards ?? {};
  const steps = [...frozen.spec.arms.standard, ...frozen.spec.arms.exception];
  switch (target.kind) {
    case "pool": {
      const found = new Set<string>();
      const owner = cards.pools?.[target.poolId];
      if (owner) found.add(owner);
      for (const step of steps) if (step.poolId === target.poolId) found.add(step.id);
      return [...found].sort();
    }
    case "arm":
      return [...new Set(frozen.spec.arms[target.arm].map((step) => step.id))].sort();
    case "gate": {
      const owner = cards.gates?.[target.gateId];
      return owner ? [owner] : [];
    }
    case "cases":
      return cards.split ? [cards.split] : [];
    case "money": {
      const found = new Set<string>();
      if (cards.demand) found.add(cards.demand);
      const owner = target.gateId ? cards.gates?.[target.gateId] : undefined;
      if (owner) found.add(owner);
      return [...found].sort();
    }
    case "none":
      return [];
  }
}

export function frozenBaselineDigest(frozen: FrozenRoutedCase): string {
  return contentHash({ baselineId: frozen.baselineId, spec: frozen.spec });
}

function minutes(result: RoutedResult): number {
  return Math.round((result.ledger.pools.reduce((total, pool) => total + pool.usedSeconds, 0) / 60) * 10) / 10;
}

function stops(ledger: RoutedResult["ledger"]): number {
  return ledger.held + ledger.rejected + ledger.deferred + ledger.capacityUnknown;
}

export function runStressSuite(
  frozen: FrozenRoutedCase,
  options: { maxCases?: number; patchIds?: string[] } = {},
): StressReport {
  const maxCases = options.maxCases ?? frozen.spec.requestedUnits;
  const base = baseline(frozen.spec);
  const baseMinutes = minutes(base.result);
  const wanted = options.patchIds
    ? new Set(options.patchIds)
    : new Set(STRESS_PATCHES.map((patch) => patch.id));
  const outcomes: StressOutcome[] = [];
  stressOrder().forEach((patch, order) => {
    if (!wanted.has(patch.id)) return;
    const common = {
      patchId: patch.id,
      version: patch.version,
      title: patch.title,
      kind: patch.kind,
      order,
      unit: patch.unit,
      change: patch.change,
      origin: patch.origin,
      reversal: patch.reversal,
      breadth: patch.breadth,
      affectedCardIds: affectedCards(frozen, patch.target(frozen)),
    };
    const applicability = patch.applies(frozen);
    if (!applicability.ok) {
      outcomes.push({
        ...common,
        status: "inapplicable",
        reason: applicability.reason,
        caseIds: [],
        detail: null,
      });
      return;
    }
    if (patch.breadth > maxCases) {
      outcomes.push({
        ...common,
        status: "skipped",
        reason:
          "its breadth (" + patch.breadth + " cases) exceeds this run's maximum of " + maxCases,
        caseIds: [],
        detail: null,
      });
      return;
    }
    let patched: RoutedSpec;
    let result: RoutedResult;
    try {
      patched = patch.apply(frozen.spec);
      result = simulateRouted(patched);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (patch.expectation === "refuses") {
        // The engine did its job: the malformed input never reached the design.
        outcomes.push({
          ...common,
          status: "refused",
          reason: "the engine refused the malformed case: " + message,
          caseIds: [],
          detail: null,
        });
        return;
      }
      outcomes.push({
        ...common,
        status: "failed",
        reason: "the engine could not evaluate this patch: " + message,
        caseIds: [],
        detail: null,
      });
      return;
    }
    const detail = {
      completed: result.ledger.completed,
      held: result.ledger.held,
      rejected: result.ledger.rejected,
      deferred: result.ledger.deferred,
      capacityUnknown: result.ledger.capacityUnknown,
      unknownGates: (patched.gates ?? [])
        .filter((gate) => gate.state === "unknown")
        .map((gate) => gate.id),
      minutes: minutes(result),
      revenueKnown: result.ledger.revenueKnown,
    };
    const pool = reviewPool(frozen.spec);
    const caseIds = caseIdsFor(result, pool, patch.breadth);
    let status: "passed" | "failed" | "blocked_pending_evidence" = "passed";
    let reason = "";
    if (patch.expectation === "buyer_gate") {
      const gateId = patch.gateId ?? BUYER_FEE_GATE;
      const recordedGate = frozen.spec.gates?.find((gate) => gate.id === gateId);
      // A buyer's pass is evidence only when it names its source (`sourceId`, or the legacy
      // `source <id> · <title>` text on an old board). An unsourced pass is an assumption, so
      // it leaves the demand question open exactly as an unrecorded gate does.
      const sourced = recordedGate ? gateSourceId(recordedGate) !== "" : false;
      const recorded =
        recordedGate?.state === "pass" && !sourced ? null : (recordedGate?.state ?? null);
      const owner = frozen.cards?.gates?.[gateId];
      const where = gateId + (owner ? " on card " + owner : "");
      const exposure =
        result.ledger.completed +
        " released and " +
        result.ledger.rejected +
        " of " +
        result.ledger.arrived +
        " rejected at " +
        gateId;
      if (recorded === "pass") {
        if (base.completed > 0 && result.ledger.completed >= base.completed) {
          status = "failed";
          reason =
            "the design did not notice the buyer: " +
            result.ledger.completed +
            " still released with " +
            gateId +
            " failed";
        } else {
          reason =
            "the buyer's condition is sourced (" +
            where +
            " = pass); if it failed, " +
            exposure +
            ", so the fee is load-bearing";
        }
      } else if (recorded === "fail") {
        status = "failed";
        reason =
          "the buyer's refusal is recorded (" +
          where +
          " = fail): " +
          exposure +
          "; the candidate depends on a fee the buyer will not pay";
      } else {
        status = "blocked_pending_evidence";
        reason =
          "blocked pending evidence: " +
          (patch.question ? patch.question(frozen.spec) : "the buyer's condition has no value") +
          " Gate " +
          where +
          (recordedGate?.state === "pass" && !sourced
            ? " is marked pass but cites no source, so the pass is an assumption and the demand question stays open; if it failed, "
            : " has no decided value, so the demand question stays open; if it failed, ") +
          exposure +
          ".";
      }
    } else if (patch.expectation === "fails_safely") {
      const releasedMore = result.ledger.completed > base.completed;
      const noticed =
        result.requested.status !== "pass" ||
        result.ledger.completed < base.completed ||
        stops(result.ledger) > stops(base.result.ledger);
      if (releasedMore || !noticed) {
        status = "failed";
        reason =
          "the design did not notice the stress: " + result.ledger.completed + " still released";
      } else {
        reason =
          "stopped safely (" + result.ledger.completed + " released, " + result.ledger.held + " held)";
      }
    } else if (patch.expectation === "costs_more") {
      const felt =
        result.ledger.completed < base.completed ||
        detail.minutes > baseMinutes ||
        stops(result.ledger) > stops(base.result.ledger);
      if (!felt) {
        status = "failed";
        reason =
          "the design did not notice the coupled volume and exception mix: " +
          result.ledger.completed +
          " released in " +
          detail.minutes +
          " minutes, the same as the baseline";
      } else {
        reason =
          "felt the heavier week (" +
          result.ledger.completed +
          " released in " +
          detail.minutes +
          " minutes; " +
          (detail.minutes - baseMinutes).toFixed(1) +
          " more than the baseline)";
      }
    } else if (patch.expectation === "refuses") {
      // The engine accepted a value the route cannot mean: the guard is gone.
      status = "failed";
      reason =
        "the engine accepted a malformed capacity and released " + result.ledger.completed + " case(s)";
    } else if (patch.expectation === "unchanged") {
      if (result.ledger.completed !== base.completed || result.ledger.held !== base.held) {
        status = "failed";
        reason = "the control changed the result without a patch";
      } else {
        reason = "the baseline reproduces its own result";
      }
    } else if (patch.expectation === "serves_at_least") {
      if (result.ledger.completed < base.completed) {
        status = "failed";
        reason = "a larger pool served fewer cases";
      } else {
        reason = "served " + result.ledger.completed + " of " + result.requested.units;
      }
    } else {
      reason =
        "observed " + result.ledger.completed + " released, " + result.ledger.deferred + " deferred";
    }
    const counterexample: StressCounterexample | null =
      status === "passed"
        ? null
        : {
            v: COUNTEREXAMPLE_VERSION,
            scenario: patch.id,
            patch: patch.version,
            inputs: stressInputs(frozen.spec, patched),
            parameters: patch.parameters ? patch.parameters(frozen.spec) : {},
            ...(patch.gateId
              ? {
                  gate: {
                    id: patch.gateId,
                    recorded:
                      frozen.spec.gates?.find((entry) => entry.id === patch.gateId)?.state ?? null,
                  },
                }
              : {}),
            metrics: metricsOf(result),
          };
    outcomes.push({ ...common, status, reason, counterexample, caseIds, detail });
  });
  const counts = {
    passed: outcomes.filter((entry) => entry.status === "passed").length,
    failed: outcomes.filter((entry) => entry.status === "failed").length,
    refused: outcomes.filter((entry) => entry.status === "refused").length,
    skipped: outcomes.filter((entry) => entry.status === "skipped").length,
    inapplicable: outcomes.filter((entry) => entry.status === "inapplicable").length,
    blocked: outcomes.filter((entry) => entry.status === "blocked_pending_evidence").length,
    total: outcomes.length,
  };
  return {
    baselineId: frozen.baselineId,
    baselineDigest: frozenBaselineDigest(frozen),
    engineVersion: ROUTED_ENGINE_VERSION,
    libraryVersion: STRESS_LIBRARY_VERSION,
    outcomes,
    counts,
    statement:
      counts.total +
      " scenarios on " +
      frozen.baselineId +
      ": " +
      counts.passed +
      " passed, " +
      counts.failed +
      " failed, " +
      counts.refused +
      " refused, " +
      counts.skipped +
      " skipped, " +
      counts.inapplicable +
      " inapplicable, " +
      counts.blocked +
      " blocked pending evidence.",
  };
}
