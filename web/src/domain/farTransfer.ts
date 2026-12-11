import { bindingPoolId } from "./project";
import { simulate } from "../engine/simulate.mjs";
import type { DrillItem, DrillPhase } from "./mastery";

/**
 * Far transfer (handbook section 8, "Practice that measures transfer").
 *
 * "Change sector and vocabulary while preserving the causal structure... Ask
 * what carries over and which input must be remeasured locally."
 *
 * Each case below is a real structure from the catalogue — a shared release
 * pool that limits how many cases leave in a week — restated in another
 * sector's vocabulary. The arithmetic is still the engine's: the key is
 * computed here from the case, never written by hand.
 */

export type FarCase = {
  id: string;
  /** The sector the learner is asked about, in that sector's own words. */
  sector: string;
  unit: string;
  requested: number;
  resourceId: string;
  pool: string;
  availableMinutes: number;
  activeMinutes: number;
  setupMinutes: number;
  batchSize: number;
  /** The mechanism that carries over from the learner's own case. */
  carriesOver: string;
  /** The input that must be measured again in the new sector. */
  remeasure: string;
};

export const FAR_CASES: FarCase[] = [
  {
    id: "ap-exception",
    sector: "invoice exceptions",
    unit: "exception",
    requested: 20,
    resourceId: "reviewer",
    pool: "reviewer minutes",
    availableMinutes: 42,
    activeMinutes: 3,
    setupMinutes: 0,
    batchSize: 1,
    carriesOver: "one shared release pool decides how many cases can leave",
    remeasure: "reviewer minutes available before the weekly cutoff",
  },
  {
    id: "freight-load",
    sector: "freight loads",
    unit: "load",
    requested: 25,
    resourceId: "coordinator",
    pool: "coordinator minutes",
    availableMinutes: 300,
    activeMinutes: 18,
    setupMinutes: 0,
    batchSize: 1,
    carriesOver: "one shared release pool decides how many cases can leave",
    remeasure: "coordinator minutes per load on the quoted lane",
  },
  {
    id: "glazing-release",
    sector: "measured openings",
    unit: "opening",
    requested: 12,
    resourceId: "office",
    pool: "release-review minutes",
    availableMinutes: 200,
    activeMinutes: 15,
    setupMinutes: 0,
    batchSize: 1,
    carriesOver: "one shared release pool decides how many cases can leave",
    remeasure: "release-review minutes per opening on this job type",
  },
  {
    id: "presales-config",
    sector: "reseller configurations",
    unit: "configuration",
    requested: 18,
    resourceId: "engineer",
    pool: "sales-engineer minutes",
    availableMinutes: 150,
    activeMinutes: 9,
    setupMinutes: 0,
    batchSize: 1,
    carriesOver: "one shared review pool decides how many cases can leave",
    remeasure: "sales-engineer minutes per configuration in this partner tier",
  },
];

export function farScenario(caseOf: FarCase, extraMinutes = 0) {
  return {
    currency: "CAD" as const,
    requestedUnits: caseOf.requested,
    unitPriceCents: null,
    fixedWeeklyCents: null,
    resources: [
      { id: caseOf.resourceId, availableSeconds: (caseOf.availableMinutes + extraMinutes) * 60 },
    ],
    gates: [],
    steps: [
      {
        id: caseOf.id,
        resourceId: caseOf.resourceId,
        activeSeconds: caseOf.activeMinutes * 60,
        setupSeconds: caseOf.setupMinutes * 60,
        batchSize: caseOf.batchSize,
        reworkBps: 0,
        rateCentsPerHour: null,
        unitCents: 0,
        repeatCents: 0,
        setupCents: 0,
      },
    ],
  };
}

/** The engine's answer for one far case, now and with one more shift. */
export function farCapacity(caseOf: FarCase): {
  now: number | null;
  transfer: number | null;
  binding: string | null;
} {
  const now = simulate(farScenario(caseOf));
  const transfer = simulate(farScenario(caseOf, 120));
  return {
    now: now.feasible?.units ?? null,
    transfer: transfer.feasible?.units ?? null,
    binding: bindingPoolId(now),
  };
}

/** A stable index into the catalogue for one branch, so the item does not drift. */
export function farCaseFor(seed: string): FarCase {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  }
  return FAR_CASES[Math.abs(hash) % FAR_CASES.length];
}

/**
 * One cross-sector item: the same structure, another sector's vocabulary.
 * The two answers stay deterministic — the engine's units and the binding pool.
 */
export function makeFarItem(
  seed: string,
  phase: DrillPhase,
  caseOf: FarCase = farCaseFor(seed),
  nodeId: string = caseOf.id,
): DrillItem | null {
  const capacity = farCapacity(caseOf);
  const units = phase === "transfer" ? capacity.transfer : capacity.now;
  if (units === null) return null;
  const minutes = phase === "transfer" ? caseOf.availableMinutes + 120 : caseOf.availableMinutes;
  return {
    family: "cross_sector",
    phase,
    // A drill attempt is anchored to a node in this branch, so the item points
    // at the learner's own step and names the far case in its variant instead.
    nodeId,
    variantId: `far-${caseOf.id}-${phase}-${minutes}`,
    // The fingerprint is phase-independent, as the capacity family's is: the
    // same case at the same inputs is one key, and the two phases are two
    // variants of it. A phase-dependent key would keep mastery permanently open.
    fingerprint: `cross_sector|${caseOf.id}|${caseOf.availableMinutes}|${capacity.now}|${capacity.binding ?? "?"}`,
    question:
      phase === "transfer"
        ? `The same ${caseOf.sector} route now has 120 more ${caseOf.pool}: ${caseOf.requested} ${caseOf.unit}s, ${minutes} minutes available, ${caseOf.activeMinutes} minutes per ${caseOf.unit}. How many whole ${caseOf.unit}s fit, and which pool binds?`
        : `A ${caseOf.sector} route has the same shape as your own: ${caseOf.requested} ${caseOf.unit}s, ${minutes} ${caseOf.pool} a week, ${caseOf.activeMinutes} minutes per ${caseOf.unit}. How many whole ${caseOf.unit}s fit, and which pool binds?`,
    context:
      `Different sector, same mechanism: ${caseOf.carriesOver}. The numbers do not travel — ` +
      `remeasure ${caseOf.remeasure} before reusing any answer here.`,
    labelA: `Whole ${caseOf.unit}s`,
    labelB: "Binding resource",
    expectedA: String(units),
    expectedB: caseOf.resourceId.toLowerCase(),
  };
}

/**
 * The cross-sector item for a branch: the learner's own step anchors it, the
 * catalogue case supplies the other sector's vocabulary and numbers.
 */
export function crossSectorItem(
  nodes: Array<{ id: string; data: { family?: string; unitLabel?: string } }>,
  phase: DrillPhase,
): DrillItem | null {
  const process = nodes.find((node) => node.data.family === "process");
  const demand = nodes.find((node) => node.data.family === "demand");
  const anchor = process?.id ?? demand?.id;
  if (!anchor) return null;
  const units = Number((demand?.data as { requestedUnits?: unknown } | undefined)?.requestedUnits ?? 0);
  const label = demand?.data.unitLabel ?? "order";
  return makeFarItem(`${anchor}|${units}|${label}`, phase, undefined, anchor);
}
