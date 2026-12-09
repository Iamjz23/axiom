import { ROUTED_ENGINE_VERSION, simulateRouted } from "../engine/routed.mjs";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";

/**
 * The stress library (handbook M5.1).
 *
 * Each patch is versioned and declares its origin, what it observes, where it
 * applies, how many cases it may touch and how to apply it. The suite runs every
 * patch against the SAME frozen baseline, in a deterministic order, and reports
 * passed / failed / skipped / inapplicable with the reason and the affected
 * case ids. Two runs on the same frozen baseline and suite produce byte-identical
 * reports.
 */
export type StressKind = "failure" | "control";

export type FrozenRoutedCase = {
  /** Stable identity of the frozen baseline; a report names it. */
  baselineId: string;
  spec: RoutedSpec;
};

export type StressPatch = {
  id: string;
  version: number;
  title: string;
  origin: string;
  kind: StressKind;
  expectation: "fails_safely" | "observes" | "unchanged" | "serves_at_least";
  breadth: number;
  applies: (frozen: FrozenRoutedCase) => { ok: boolean; reason?: string };
  apply: (spec: RoutedSpec) => RoutedSpec;
};

export type StressOutcome = {
  patchId: string;
  version: number;
  title: string;
  kind: StressKind;
  status: "passed" | "failed" | "skipped" | "inapplicable";
  reason: string;
  caseIds: string[];
  detail: {
    completed: number | null;
    held: number;
    deferred: number;
    unknownGates: string[];
    minutes: number;
    revenueKnown: boolean;
  } | null;
};

export type StressReport = {
  baselineId: string;
  engineVersion: string;
  outcomes: StressOutcome[];
  counts: { passed: number; failed: number; skipped: number; inapplicable: number; total: number };
  statement: string;
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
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

export const STRESS_PATCHES: StressPatch[] = [
  {
    id: "missing_capacity",
    version: 1,
    title: "Missing capacity data",
    origin: "Desktop review: the capacity export omits the reviewer pool.",
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    applies: ({ spec }) => {
      const pool = reviewPool(spec);
      return pool
        ? { ok: true }
        : { ok: false, reason: "the route has no reviewing pool to leave unknown" };
    },
    apply: (spec) => setPool(spec, reviewPool(spec)!, null),
  },
  {
    id: "coupled_mix",
    version: 1,
    title: "Coupled volume and exception mix",
    origin: "Desktop review: the same weekly volume arrives with two more exceptions.",
    kind: "failure",
    expectation: "observes",
    breadth: 10,
    applies: ({ spec }) =>
      spec.cases.exception > 0 && spec.cases.exception < spec.requestedUnits
        ? { ok: true }
        : { ok: false, reason: "the route has no exception mix to shift" },
    apply: (spec) => {
      const next = clone(spec);
      next.cases.standard -= 2;
      next.cases.exception += 2;
      return next;
    },
  },
  {
    id: "reviewer_absent",
    version: 1,
    title: "Reviewer absent",
    origin: "Operator interview: the only reviewer is away for the week.",
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    applies: ({ spec }) => {
      const pool = reviewPool(spec);
      return pool ? { ok: true } : { ok: false, reason: "the route has no reviewing pool" };
    },
    apply: (spec) => setPool(spec, reviewPool(spec)!, 0),
  },
  {
    id: "delayed_approval",
    version: 1,
    title: "Delayed approval",
    origin: "Operator interview: the release authority is on leave; the gate is undecided.",
    kind: "failure",
    expectation: "fails_safely",
    breadth: 10,
    applies: ({ spec }) =>
      spec.hold ? { ok: true } : { ok: false, reason: "the route has no hold gate to delay" },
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
    version: 1,
    title: "Budget refusal",
    origin: "Commercial review: the buyer refuses to fund the work this week.",
    kind: "failure",
    expectation: "observes",
    breadth: 10,
    applies: () => ({ ok: true }),
    apply: (spec) => {
      const next = clone(spec);
      next.unitPriceCents = 0;
      return next;
    },
  },
  {
    id: "incumbent_response",
    version: 1,
    title: "Incumbent response",
    origin: "Competitive review: the current route shortens its standard step by a quarter.",
    kind: "failure",
    expectation: "observes",
    breadth: 10,
    applies: ({ spec }) =>
      spec.arms.standard.length > 0
        ? { ok: true }
        : { ok: false, reason: "the route has no standard step to shorten" },
    apply: (spec) => {
      const next = clone(spec);
      next.arms.standard = next.arms.standard.map((step) => ({
        ...step,
        seconds: Math.max(1, Math.round(step.seconds * 0.75)),
      }));
      return next;
    },
  },
  {
    id: "malformed_capacity",
    version: 1,
    title: "Malformed capacity value",
    origin: "Desktop review: the export prints a negative capacity for the reviewer.",
    kind: "failure",
    expectation: "observes",
    breadth: 10,
    applies: () => ({ ok: true }),
    apply: (spec) => {
      const pool = reviewPool(spec);
      return setPool(spec, pool ?? spec.pools[0].id, -60);
    },
  },
  {
    id: "control_normal",
    version: 1,
    title: "Control: the normal week",
    origin: "Control: the baseline itself must reproduce its own result.",
    kind: "control",
    expectation: "unchanged",
    breadth: 10,
    applies: () => ({ ok: true }),
    apply: (spec) => clone(spec),
  },
  {
    id: "control_success",
    version: 1,
    title: "Control: a larger reviewing pool",
    origin: "Control: a known improvement must be visible, not hidden by the suite.",
    kind: "control",
    expectation: "serves_at_least",
    breadth: 10,
    applies: ({ spec }) => {
      const pool = reviewPool(spec);
      return pool ? { ok: true } : { ok: false, reason: "the route has no reviewing pool" };
    },
    apply: (spec) => {
      const pool = spec.pools.find((entry) => entry.id === reviewPool(spec));
      return setPool(spec, reviewPool(spec)!, (pool?.availableSeconds ?? 0) + 3600);
    },
  },
];

function minutes(result: RoutedResult): number {
  return Math.round((result.ledger.pools.reduce((total, pool) => total + pool.usedSeconds, 0) / 60) * 10) / 10;
}

export function runStressSuite(
  frozen: FrozenRoutedCase,
  options: { maxCases?: number; patchIds?: string[] } = {},
): StressReport {
  const maxCases = options.maxCases ?? frozen.spec.requestedUnits;
  const base = baseline(frozen.spec);
  const wanted = options.patchIds
    ? new Set(options.patchIds)
    : new Set(STRESS_PATCHES.map((patch) => patch.id));
  const outcomes: StressOutcome[] = [];
  for (const patch of [...STRESS_PATCHES].sort((left, right) => left.id.localeCompare(right.id))) {
    if (!wanted.has(patch.id)) continue;
    const applicability = patch.applies(frozen);
    if (!applicability.ok) {
      outcomes.push({
        patchId: patch.id,
        version: patch.version,
        title: patch.title,
        kind: patch.kind,
        status: "inapplicable",
        reason: applicability.reason ?? "not applicable to this route",
        caseIds: [],
        detail: null,
      });
      continue;
    }
    if (patch.breadth > maxCases) {
      outcomes.push({
        patchId: patch.id,
        version: patch.version,
        title: patch.title,
        kind: patch.kind,
        status: "skipped",
        reason:
          "its breadth (" + patch.breadth + " cases) exceeds this run's maximum of " + maxCases,
        caseIds: [],
        detail: null,
      });
      continue;
    }
    let patched: RoutedSpec;
    let result: RoutedResult;
    try {
      patched = patch.apply(frozen.spec);
      result = simulateRouted(patched);
    } catch (error) {
      outcomes.push({
        patchId: patch.id,
        version: patch.version,
        title: patch.title,
        kind: patch.kind,
        status: "failed",
        reason:
          "the engine refused the malformed case: " +
          (error instanceof Error ? error.message : String(error)),
        caseIds: [],
        detail: null,
      });
      continue;
    }
    const detail = {
      completed: result.ledger.completed,
      held: result.ledger.held,
      deferred: result.ledger.deferred,
      unknownGates: (patched.gates ?? [])
        .filter((gate) => gate.state === "unknown")
        .map((gate) => gate.id),
      minutes: minutes(result),
      revenueKnown: result.ledger.revenueKnown,
    };
    const pool = reviewPool(frozen.spec);
    const caseIds = caseIdsFor(result, pool, patch.breadth);
    let status: "passed" | "failed" = "passed";
    let reason = "";
    if (patch.expectation === "fails_safely") {
      const releasedMore = result.ledger.completed > base.completed;
      const noticed = result.requested.status !== "pass" || result.ledger.completed < base.completed;
      if (releasedMore || !noticed) {
        status = "failed";
        reason = "the design did not notice the stress: " + result.ledger.completed + " still released";
      } else {
        reason =
          "stopped safely (" + result.ledger.completed + " released, " + result.ledger.held + " held)";
      }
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
    outcomes.push({
      patchId: patch.id,
      version: patch.version,
      title: patch.title,
      kind: patch.kind,
      status,
      reason,
      caseIds,
      detail,
    });
  }
  const counts = {
    passed: outcomes.filter((entry) => entry.status === "passed").length,
    failed: outcomes.filter((entry) => entry.status === "failed").length,
    skipped: outcomes.filter((entry) => entry.status === "skipped").length,
    inapplicable: outcomes.filter((entry) => entry.status === "inapplicable").length,
    total: outcomes.length,
  };
  return {
    baselineId: frozen.baselineId,
    engineVersion: ROUTED_ENGINE_VERSION,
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
      counts.skipped +
      " skipped, " +
      counts.inapplicable +
      " inapplicable.",
  };
}
