/**
 * The routed week (handbook M3.2), engine version `routed-week/1`.
 *
 * V1 grammar: one demand, one binary exclusive triage (standard / exception),
 * optional intake, one named hold terminal and one outcome boundary. Each arm is
 * a finite ordered list of steps drawing on named pools. Unsupported topology is
 * refused by the compiler with a named reason, never approximated.
 *
 * The serial engine remains the money authority for old projects. This engine
 * owns counts, occupied time, gates and the ledger; revenue is reported only when
 * a price is known, and contribution only when every cost input is known.
 *
 * Money is exact: seconds, cents and rates are summed as integers (BigInt) and a
 * labour cost stays a ratio over 3600 until one rounding at the end (ties away
 * from zero, the serial engine's rule). Money is returned as decimal strings so
 * a cent above 2^53 survives the boundary.
 */

export const ROUTED_ENGINE_VERSION = "routed-week/1";

const CURRENCIES = new Set(["CAD", "USD"]);
const GATE_STATES = new Set(["pass", "fail", "unknown"]);
const ORDERS = new Set(["standard_first", "exception_first", "interleaved"]);
const PLACEMENTS = new Set(["before_exception", "after_exception"]);
const MISSING_DISPOSITIONS = new Set(["hold", "exception"]);
/** The pseudo gate id under which a missing-classification hold is counted. */
export const MISSING_CLASSIFICATION = "missing_classification";
const STEP_KEYS = new Set(["id", "poolId", "seconds", "title"]);
/** What an observation may say about a case's route. */
const OBSERVED_ROUTES = new Set(["standard", "exception", "unknown"]);
const OBSERVED_KEYS = new Set(["id", "route", "source"]);
/** The bound on an observed case list (handbook step 3: a bounded ordered list). */
export const MAX_OBSERVED_CASES = 10_000;
const MAX_OBSERVED_SOURCE_LENGTH = 200;

function fail(message) {
  throw new Error(message);
}

function integer(value, name, { max = 1_000_000_000, nullable = false } = {}) {
  if (value === null && nullable) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    fail(name + " must be a whole, non-negative number");
  }
  if (value > max) fail(name + " is above the supported range");
  return value;
}

function stepsOf(arm, label, poolIds, seen) {
  if (!Array.isArray(arm)) fail("the " + label + " arm must be a list of steps");
  return arm.map((step) => {
    if (!step || typeof step !== "object") fail("a step in the " + label + " arm is not an object");
    for (const key of Object.keys(step)) {
      if (!STEP_KEYS.has(key)) {
        fail(
          "step " + (step.id ?? "?") + " uses “" + key + "”, which routed-week/1 does not support " +
            "(batching, setup and rework belong to the serial contract)"
        );
      }
    }
    if (typeof step.id !== "string" || !step.id.trim()) fail("a step needs an id");
    if (seen.has(step.id)) fail("duplicate step id " + step.id);
    seen.add(step.id);
    if (!poolIds.has(step.poolId)) fail("step " + step.id + " uses an unknown pool " + step.poolId);
    return {
      id: step.id,
      title: typeof step.title === "string" ? step.title : step.id,
      poolId: step.poolId,
      seconds: integer(step.seconds, "step " + step.id + " seconds", { max: 86_400 }),
    };
  });
}

/**
 * Validate an observed case list: a bounded, ordered list of eligible case ids,
 * each with the route that was observed (standard, exception or unknown) and an
 * optional source reference. An unknown route is not a standard one: it follows
 * the declared missing-data disposition. The list order is the arrival order, so
 * nothing about it is synthesized or re-sorted.
 */
function observedList(entries, declaredOrder) {
  if (declaredOrder !== undefined && declaredOrder !== null && declaredOrder !== "observed") {
    fail(
      "An observed case list arrives in list order; the declared order “" + declaredOrder +
        "” applies to an assumed mix only and is not supported here",
    );
  }
  if (entries.length > MAX_OBSERVED_CASES) {
    fail(
      "An observed case list is bounded at " + MAX_OBSERVED_CASES + " cases; this one has " +
        entries.length + ". Split the cohort or use declared class counts",
    );
  }
  const ids = new Set();
  const counts = { standard: 0, exception: 0, missing: 0 };
  const list = entries.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      fail("Observed case " + (index + 1) + " is not an object; this is not supported");
    }
    for (const key of Object.keys(entry)) {
      if (!OBSERVED_KEYS.has(key)) {
        fail("Observed case " + (entry.id ?? index + 1) + " uses “" + key + "”, which is not supported");
      }
    }
    if (typeof entry.id !== "string" || !entry.id.trim()) {
      fail("Observed case " + (index + 1) + " needs an id");
    }
    if (ids.has(entry.id)) fail("Observed case id " + entry.id + " appears twice; each eligible case is counted once");
    ids.add(entry.id);
    if (!OBSERVED_ROUTES.has(entry.route)) {
      fail(
        "Observed case " + entry.id + " records the route “" + String(entry.route) +
          "”, which is not supported; observe standard, exception or unknown",
      );
    }
    let source = null;
    if (entry.source !== undefined && entry.source !== null) {
      if (typeof entry.source !== "string" || entry.source.length > MAX_OBSERVED_SOURCE_LENGTH) {
        fail(
          "The source reference of observed case " + entry.id + " must be text of at most " +
            MAX_OBSERVED_SOURCE_LENGTH + " characters",
        );
      }
      source = entry.source.trim() ? entry.source : null;
    }
    if (entry.route === "unknown") counts.missing += 1;
    else counts[entry.route] += 1;
    return { id: entry.id, route: entry.route, source };
  });
  return { list, counts };
}

/**
 * Validate and normalize the plan. Called once per semantic edit; throws on an
 * unsupported or contradictory plan with the reason a person can act on.
 */
export function compileRouted(spec) {
  if (!spec || typeof spec !== "object") fail("A routed scenario is required");
  const version = spec.engineVersion ?? ROUTED_ENGINE_VERSION;
  if (version !== ROUTED_ENGINE_VERSION) fail("Unsupported routed engine version " + version);
  if (!CURRENCIES.has(spec.currency)) fail("Select CAD or USD for this model");
  // Two modes, never mixed. Scenario mode takes integer class counts and a declared
  // order (an assumed mix). Observed mode takes a bounded ordered list of case ids,
  // each with the route that was observed for it; its arrival order is the list.
  const observed = Array.isArray(spec.cases) ? observedList(spec.cases, spec.order) : null;
  const requestedUnits = integer(spec.requestedUnits, "requestedUnits", { max: 10_000 });
  const cases = observed ? observed.counts : (spec.cases ?? {});
  const standard = integer(cases.standard ?? 0, "standard cases", { max: 10_000 });
  const exception = integer(cases.exception ?? 0, "exception cases", { max: 10_000 });
  const missing = integer(cases.missing ?? 0, "cases with a missing attribute", { max: 10_000 });
  let missingRule = null;
  if (spec.missing !== undefined && spec.missing !== null) {
    if (typeof spec.missing !== "object" || !MISSING_DISPOSITIONS.has(spec.missing.disposition)) {
      fail("The missing-classification disposition must be hold or exception");
    }
    missingRule = {
      disposition: spec.missing.disposition,
      reason:
        typeof spec.missing.reason === "string" && spec.missing.reason.trim()
          ? spec.missing.reason
          : "classification missing",
    };
  }
  if (missing > 0 && !missingRule) {
    fail(
      "A case whose triage attribute is missing needs an explicit disposition in the graph; " +
        "routed-week/1 will not classify it silently"
    );
  }
  if (standard + exception + missing !== requestedUnits) {
    fail(
      "The declared classes (" + standard + " standard + " + exception + " exception" +
        (missing > 0 ? " + " + missing + " missing classification" : "") + ") do not add up to " +
        "the " + requestedUnits + " requested cases"
    );
  }
  const order = observed ? "observed" : (spec.order ?? "standard_first");
  if (!observed && !ORDERS.has(order)) fail("Unknown arrival order " + order);

  if (!Array.isArray(spec.pools) || spec.pools.length === 0) fail("At least one pool is required");
  const pools = new Map();
  for (const pool of spec.pools) {
    if (!pool || typeof pool.id !== "string" || !pool.id.trim()) fail("a pool needs an id");
    if (pools.has(pool.id)) {
      fail("Two pools describe “" + pool.id + "”; the routed model needs one definition per pool");
    }
    // An absent or null rate is an unknown rate. Only an explicit 0 is a known
    // zero; coercing absence to 0 would report an unpriced pool as free.
    const rate = pool.rateCentsPerHour === undefined ? null : pool.rateCentsPerHour;
    pools.set(pool.id, {
      id: pool.id,
      availableSeconds: integer(pool.availableSeconds, "pool " + pool.id + " availableSeconds", {
        nullable: true,
      }),
      rateCentsPerHour: integer(rate, "pool " + pool.id + " rate", { nullable: true }),
    });
  }

  let intake = null;
  if (spec.intake) {
    if (!pools.has(spec.intake.poolId)) fail("The intake step uses an unknown pool " + spec.intake.poolId);
    intake = {
      poolId: spec.intake.poolId,
      seconds: integer(spec.intake.seconds, "intake seconds", { max: 86_400 }),
    };
  }

  const seen = new Set();
  const arms = spec.arms ?? {};
  const normalizedArms = {
    standard: stepsOf(arms.standard ?? [], "standard", new Set(pools.keys()), seen),
    exception: stepsOf(arms.exception ?? [], "exception", new Set(pools.keys()), seen),
  };

  const gateStates = new Map();
  for (const gate of spec.gates ?? []) {
    if (!gate || typeof gate.id !== "string" || !gate.id.trim()) fail("a gate needs an id");
    if (gateStates.has(gate.id)) fail("duplicate gate id " + gate.id);
    if (!GATE_STATES.has(gate.state)) fail("gate " + gate.id + " has an invalid state");
    gateStates.set(gate.id, gate.state);
  }
  let hold = null;
  if (spec.hold) {
    if (!gateStates.has(spec.hold.gateId)) {
      fail("The hold names gate “" + spec.hold.gateId + "”, which the branch does not carry");
    }
    const placement = spec.hold.placement ?? "before_exception";
    if (!PLACEMENTS.has(placement)) fail("Unknown hold placement " + placement);
    hold = {
      gateId: spec.hold.gateId,
      placement,
      reason: typeof spec.hold.reason === "string" ? spec.hold.reason : "evidence missing",
    };
  }

  const requiredGates = Array.isArray(spec.requiredGates) ? spec.requiredGates : [];
  for (const gateId of requiredGates) {
    if (!gateStates.has(gateId)) {
      fail("A required release gate “" + gateId + "” is not recorded on this branch");
    }
  }

  return {
    engineVersion: ROUTED_ENGINE_VERSION,
    currency: spec.currency,
    requestedUnits,
    unitPriceCents:
      spec.unitPriceCents === null || spec.unitPriceCents === undefined
        ? null
        : integer(spec.unitPriceCents, "unitPriceCents", { max: 10 ** 12 }),
    fixedWeeklyCents:
      spec.fixedWeeklyCents === null || spec.fixedWeeklyCents === undefined
        ? null
        : integer(spec.fixedWeeklyCents, "fixedWeeklyCents", { max: 10 ** 12 }),
    variableCentsPerUnit:
      spec.variableCentsPerUnit === undefined
        ? undefined
        : spec.variableCentsPerUnit === null
          ? null
          : integer(spec.variableCentsPerUnit, "variableCentsPerUnit", { max: 10 ** 12 }),
    pools: [...pools.values()],
    intake,
    arms: normalizedArms,
    cases: { standard, exception, missing },
    /** The ordered observed cases, or null for an assumed (scenario) mix. */
    observed: observed ? observed.list : null,
    missing: missingRule,
    order,
    gates: [...gateStates.entries()].map(([id, state]) => ({ id, state })),
    gateStates,
    hold,
    requiredGates,
  };
}

/** Same rule as simulate.mjs: nearest integer, ties away from zero. */
function roundRatio(numerator, denominator) {
  const sign = numerator < 0n ? -1n : 1n;
  const positive = numerator * sign;
  return sign * ((2n * positive + denominator) / (2n * denominator));
}

/**
 * Value only the work already charged to this one case (or a verified prefix).
 * The full ledger still rounds once across the entire week; never sum these
 * display numbers. Release cost is per completion, fixed overhead is not.
 */
export function routedTraceToll(spec, entry) {
  let seconds = 0;
  let labour = 0n;
  let known = true;
  for (const [id, used] of Object.entries(entry.charged)) {
    const pool = spec.pools.find((item) => item.id === id);
    if (!pool || !Number.isSafeInteger(used) || used < 0) return null;
    seconds += used;
    if (!Number.isSafeInteger(seconds)) return null;
    if (pool.rateCentsPerHour == null) {
      if (used > 0) known = false;
    } else {
      labour += BigInt(used) * BigInt(pool.rateCentsPerHour);
    }
  }
  const variable = entry.disposition === "completed" ? spec.variableCentsPerUnit : undefined;
  return {
    seconds,
    labourCents: known ? roundRatio(labour, 3600n).toString() : null,
    marginalCents: known && variable !== null
      ? roundRatio(labour + BigInt(variable ?? 0) * 3600n, 3600n).toString()
      : null,
  };
}

/** A scenario queue is at most one alternating run and three single-class runs. */
function scenarioRuns(plan) {
  const { standard, exception, missing } = plan.cases;
  const pairs = plan.order === "interleaved" ? Math.min(standard, exception) : 0;
  const runs = [
    { sequence: ["standard"], count: standard - pairs },
    { sequence: ["exception"], count: exception - pairs },
  ];
  if (plan.order === "exception_first") runs.reverse();
  if (pairs) runs.unshift({ sequence: ["standard", "exception"], count: pairs });
  runs.push({ sequence: ["missing"], count: missing });
  return runs;
}

/**
 * Arrival order is declared, never inferred: the classified cases follow the
 * stated order, then every missing-classification case arrives last (so a case
 * with no usable evidence cannot take intake capacity from a classified one).
 */
function arrivalOrder(plan) {
  // An observed list is its own order: no stable sort, no regrouping by class.
  if (plan.observed) {
    return plan.observed.map((entry) => (entry.route === "unknown" ? "missing" : entry.route));
  }
  const list = [];
  for (const { sequence, count } of scenarioRuns(plan)) {
    for (let i = 0; i < count; i += 1) list.push(...sequence);
  }
  return list;
}

/** Demand at a requested load: what every declared case would consume. */
function requestedOverlay(plan) {
  const demand = new Map(plan.pools.map((pool) => [pool.id, 0]));
  if (plan.intake) demand.set(plan.intake.poolId, demand.get(plan.intake.poolId) + plan.intake.seconds * plan.requestedUnits);
  // A missing-classification case asks for intake only when it is held; one the
  // graph sends to the exception arm asks for that arm too.
  const armCount = {
    standard: plan.cases.standard,
    exception:
      plan.cases.exception + (plan.missing?.disposition === "exception" ? plan.cases.missing : 0),
  };
  for (const route of ["standard", "exception"]) {
    const count = armCount[route];
    for (const step of plan.arms[route]) {
      demand.set(step.poolId, demand.get(step.poolId) + step.seconds * count);
    }
  }
  return plan.pools.map((pool) => {
    const wanted = demand.get(pool.id);
    const state =
      pool.availableSeconds === null
        ? wanted > 0
          ? "unknown"
          : "pass"
        : wanted > pool.availableSeconds
          ? "blocked"
          : "pass";
    return {
      id: pool.id,
      demandSeconds: wanted,
      availableSeconds: pool.availableSeconds,
      state,
    };
  });
}

/**
 * Propose a boundary for ALL arrivals, never for the partial-service objective.
 * With fixed nonnegative visits and no other stops, every prefix fits iff the
 * total fits on each pool. A shared process has one compiled id on each arm.
 * Its extra draft check draws from the SAME pool, once per visit. The caller
 * must replay the proposal and its worse integer neighbor on the actual graph.
 */
export function routedFullLoadCut(spec, selected, policy) {
  const plan = compileRouted(spec);
  if (!plan.requestedUnits || plan.cases.missing || plan.gates.some((g) => g.state !== "pass")) return null;
  const { coreSeconds, checkSeconds, fullCheckSeconds } = policy;
  if (![coreSeconds, checkSeconds, fullCheckSeconds].every((s) => Number.isSafeInteger(s) && s >= 0 && s <= 86400))
    return null;
  let step = plan.intake;
  let visits = plan.requestedUnits;
  if (selected !== "intake") {
    if (!Array.isArray(selected) || !selected.length || selected.length > 2 || new Set(selected).size !== selected.length) return null;
    step = null;
    visits = 0;
    let matched = 0;
    for (const route of ["standard", "exception"]) {
      const hits = plan.arms[route].filter((s) => selected.includes(s.id));
      if (hits.length > 1) return null;
      if (!hits.length) continue;
      if (step && (step.poolId !== hits[0].poolId || step.seconds !== hits[0].seconds)) return null;
      step = hits[0];
      visits += plan.cases[route];
      matched++;
    }
    if (matched !== selected.length) return null;
  }
  if (!step || !visits) return null;
  const pools = requestedOverlay(plan);
  if (pools.some((p) => p.availableSeconds === null || !Number.isSafeInteger(p.demandSeconds) ||
    (p.id !== step.poolId && p.state !== "pass"))) return null;
  const pool = pools.find((p) => p.id === step.poolId);
  const fixedSeconds = pool.demandSeconds - visits * step.seconds;
  if (fixedSeconds < 0 || fixedSeconds > pool.availableSeconds) return null;
  const perVisit = Math.floor((pool.availableSeconds - fixedSeconds) / visits);
  const slack = perVisit - coreSeconds;
  // ceil(fullCheckSeconds * (10000 - bp) / 10000) <= slack.
  // All products here are bounded by 86400 * 10000, including at ties.
  const minPassBps = slack < 0 || slack >= fullCheckSeconds ? null
    : 10000 - Math.floor(slack * 10000 / fullCheckSeconds);
  return { visits, fixedSeconds, availableSeconds: pool.availableSeconds,
    maxCoreSeconds: perVisit - checkSeconds, minPassBps };
}

/**
 * Evaluate the finite case list. Capacity is acquired per case and per step;
 * a step either gets all of its seconds or the case is deferred there. Work
 * already performed is charged, including intake for cases held later.
 *
 * Terminal dispositions (every arrival has exactly one):
 *   completed        released through its arm with every gate passing
 *   held             waiting for evidence: a gate that is unknown, or a
 *                    missing classification
 *   rejected         refused: a gate recorded as failed
 *   deferred         a pool with a known capacity could not supply the step
 *   capacity_unknown capacity or an earlier claim on it is unresolved;
 *                    whether the case completes is unknown, not zero
 */
export function simulateRouted(spec) {
  return runRouted(spec, null);
}

/** One scenario sensitivity point, never a substitute for the case ledger. */
export function routedSweepPoint(spec, poolId) {
  const { completed, seconds, known } = runRouted(spec, poolId);
  return { completed, seconds, known };
}

/** Compare modeled arrival positions without materializing a trace per mix. */
export function routedSweepCohort(spec, poolId) {
  return runRouted(spec, poolId);
}

function runRouted(spec, summaryPool) {
  const plan = compileRouted(spec);
  const pools = new Map(
    plan.pools.map((pool) => [
      pool.id,
      { ...pool, usedSeconds: 0 },
    ]),
  );
  const ledger = {
    arrived: 0,
    completed: 0,
    held: 0,
    rejected: 0,
    deferred: 0,
    capacityUnknown: 0,
    released: { standard: 0, exception: 0 },
    routeVisits: { standard: 0, exception: 0, hold: 0 },
    heldByReason: {},
    rejectedByReason: {},
    deferredByStep: {},
    capacityUnknownByPool: {},
  };
  const trace = [];

  // If an unresolved case could still take capacity downstream, that capacity
  // cannot be promised to later cases. Track affected pools, not the whole
  // queue: independent arms and work completed before the uncertainty stand.
  const uncertainClaims = new Set();
  const markRemaining = (steps, start) => {
    for (let index = start; index < steps.length; index += 1) {
      if (steps[index].seconds > 0) uncertainClaims.add(steps[index].poolId);
    }
  };
  const consume = (poolId, seconds) => {
    const pool = pools.get(poolId);
    if (seconds === 0) return { ok: true, state: "pass" };
    if (pool.availableSeconds === null) return { ok: false, state: "unknown" };
    if (pool.usedSeconds + seconds > pool.availableSeconds) return { ok: false, state: "blocked" };
    if (uncertainClaims.has(poolId)) return { ok: false, state: "unknown", earlier: true };
    pool.usedSeconds += seconds;
    return { ok: true, state: "pass" };
  };

  /**
   * What a gate does to a case that reaches it: a failed gate refuses (rejected),
   * an unknown or unrecorded one holds. Among several non-passing gates a refusal
   * wins, because it is a definite answer.
   */
  const gateStop = (gateIds) => {
    const stops = gateIds.filter((gateId) => plan.gateStates.get(gateId) !== "pass");
    const refused = stops.find((gateId) => plan.gateStates.get(gateId) === "fail");
    if (refused) return { disposition: "rejected", gateId: refused, reason: "refused" };
    if (stops.length > 0) {
      return {
        disposition: "held",
        gateId: stops[0],
        reason: plan.hold && plan.hold.gateId === stops[0] ? plan.hold.reason : "evidence missing",
      };
    }
    return null;
  };

  const visit = (classification, index) => {
    const observedCase = plan.observed ? plan.observed[index] : null;
    const id = observedCase ? observedCase.id : "case-" + String(index + 1);
    const route =
      classification === "missing"
        ? plan.missing.disposition === "exception"
          ? "exception"
          : "hold"
        : classification;
    ledger.arrived += 1;
    ledger.routeVisits[route] += 1;
    const caseTrace = {
      id,
      basis: observedCase ? "observed" : "scenario",
      source: observedCase ? observedCase.source : null,
      route,
      classification,
      disposition: "completed",
      reason: null,
      charged: {},
      heldAt: null,
      rejectedAt: null,
      deferredAt: null,
      capacityUnknownAt: null,
    };
    trace.push(caseTrace);
    const charge = (poolId, seconds) => {
      caseTrace.charged[poolId] = (caseTrace.charged[poolId] ?? 0) + seconds;
    };
    const stopAt = (taken, stepId, poolId) => {
      if (taken.state === "unknown") {
        ledger.capacityUnknown += 1;
        ledger.capacityUnknownByPool[poolId] = (ledger.capacityUnknownByPool[poolId] ?? 0) + 1;
        caseTrace.disposition = "capacity_unknown";
        caseTrace.capacityUnknownAt = stepId;
        caseTrace.reason = taken.earlier
          ? "an earlier unresolved case may consume capacity at pool " + poolId
          : "pool " + poolId + " has no recorded capacity";
      } else {
        ledger.deferred += 1;
        ledger.deferredByStep[stepId] = (ledger.deferredByStep[stepId] ?? 0) + 1;
        caseTrace.disposition = "deferred";
        caseTrace.deferredAt = stepId;
        caseTrace.reason = "pool " + poolId + " has no capacity left";
      }
    };
    const stopAtGate = (stop) => {
      caseTrace.reason = stop.reason;
      if (stop.disposition === "rejected") {
        ledger.rejected += 1;
        ledger.rejectedByReason[stop.gateId] = (ledger.rejectedByReason[stop.gateId] ?? 0) + 1;
        caseTrace.disposition = "rejected";
        caseTrace.rejectedAt = stop.gateId;
      } else {
        ledger.held += 1;
        ledger.heldByReason[stop.gateId] = (ledger.heldByReason[stop.gateId] ?? 0) + 1;
        caseTrace.disposition = "held";
        caseTrace.heldAt = stop.gateId;
      }
    };

    const holdStop =
      route === "exception" && plan.hold ? gateStop([plan.hold.gateId]) : null;
    const stopsBeforeReview = holdStop && plan.hold.placement === "before_exception";
    if (plan.intake) {
      const intake = consume(plan.intake.poolId, plan.intake.seconds);
      if (!intake.ok) {
        if (intake.state === "unknown" && route !== "hold" && !stopsBeforeReview) {
          markRemaining(plan.arms[route], 0);
        }
        stopAt(intake, "intake", plan.intake.poolId);
        return;
      }
      charge(plan.intake.poolId, plan.intake.seconds);
    }

    // A case with no usable classification consumed its intake and stops at the
    // named hold terminal; it is never silently standard.
    if (route === "hold") {
      caseTrace.disposition = "held";
      caseTrace.heldAt = MISSING_CLASSIFICATION;
      caseTrace.reason = plan.missing.reason;
      ledger.held += 1;
      ledger.heldByReason[MISSING_CLASSIFICATION] =
        (ledger.heldByReason[MISSING_CLASSIFICATION] ?? 0) + 1;
      return;
    }

    if (holdStop && plan.hold.placement === "before_exception") {
      stopAtGate(holdStop);
      return;
    }

    const steps = plan.arms[route];
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      const taken = consume(step.poolId, step.seconds);
      if (!taken.ok) {
        if (taken.state === "unknown") markRemaining(steps, i + 1);
        stopAt(taken, step.id, step.poolId);
        return;
      }
      charge(step.poolId, step.seconds);
    }

    if (holdStop) {
      stopAtGate(holdStop);
      return;
    }

    const releaseStop = gateStop(plan.requiredGates);
    if (releaseStop) {
      stopAtGate(releaseStop);
      return;
    }

    ledger.completed += 1;
    ledger.released[route] += 1;
  };

  if (summaryPool !== null) {
    // Evaluate one period with the same step and gate logic as a full trace.
    // A blocked step stays blocked as capacity falls. Repeat the period only
    // while *all* successful charges still fit and no new uncertainty propagates.
    // The sweep reads just completions, occupied time and whether any case is
    // unresolved. The full ledger and case IDs always take the trace path below.
    if (plan.observed) throw new Error("Sweep points require a scenario, not observations");
    const resources = [...pools.values()];
    let leadingCompletions = null;
    for (const { sequence, count } of scenarioRuns(plan)) {
      let left = count;
      while (left > 0) {
        const before = resources.map((pool) => pool.usedSeconds);
        const priorClaims = uncertainClaims.size;
        const completed = ledger.completed;
        // A skipped period repeats all dispositions. Its first non-completion,
        // if any, already occurred in the explicitly visited period.
        for (const classification of sequence) {
          visit(classification, ledger.arrived);
          if (leadingCompletions === null && trace.at(-1).disposition !== "completed") {
            leadingCompletions = ledger.completed;
          }
        }
        trace.length = 0;
        left -= 1;
        if (priorClaims !== uncertainClaims.size || !left) continue;
        let repeats = left;
        const spent = resources.map((pool, i) => pool.usedSeconds - before[i]);
        resources.forEach((pool, i) => {
          if (spent[i] > 0) {
            repeats = Math.min(repeats, Math.floor((pool.availableSeconds - pool.usedSeconds) / spent[i]));
          }
        });
        // A failed capacity invariant must never make the loop grow its remaining work.
        if (!Number.isSafeInteger(repeats) || repeats < 0 || repeats > left) fail("invalid sweep repeat count");
        resources.forEach((pool, i) => { pool.usedSeconds += repeats * spent[i]; });
        ledger.completed += repeats * (ledger.completed - completed);
        left -= repeats;
      }
    }
    return {
      completed: ledger.completed,
      seconds: pools.get(summaryPool)?.usedSeconds ?? 0,
      known: ledger.capacityUnknown === 0,
      leadingCompletions: leadingCompletions ?? ledger.completed,
      stopped: ledger.held > 0 || ledger.rejected > 0,
    };
  }

  arrivalOrder(plan).forEach(visit);

  if (
    ledger.arrived !==
    ledger.completed + ledger.held + ledger.rejected + ledger.deferred + ledger.capacityUnknown
  ) {
    fail("Conservation failed: every arrival needs exactly one terminal disposition");
  }

  // Money, exactly. Labour is a ratio over 3600 (seconds x cents per hour) and is
  // rounded once, with the rest of the contribution, never per pool.
  const completedKnown = ledger.capacityUnknown === 0;
  const completedBig = BigInt(ledger.completed);
  const revenueKnown =
    plan.unitPriceCents !== null && (completedKnown || plan.unitPriceCents === 0);
  const revenue = revenueKnown ? BigInt(plan.unitPriceCents) * completedBig : null;
  let labourNumerator = 0n;
  let labourKnown = true;
  for (const pool of pools.values()) {
    if (pool.rateCentsPerHour === null) {
      if (pool.usedSeconds > 0 || !completedKnown) labourKnown = false;
      continue;
    }
    if (pool.rateCentsPerHour > 0 && !completedKnown) labourKnown = false;
    labourNumerator += BigInt(pool.usedSeconds) * BigInt(pool.rateCentsPerHour);
  }
  const fixedKnown = plan.fixedWeeklyCents !== null;
  const variableDeclared = plan.variableCentsPerUnit !== null && plan.variableCentsPerUnit !== undefined;
  const variableKnown =
    plan.variableCentsPerUnit === undefined ||
    (variableDeclared && (completedKnown || plan.variableCentsPerUnit === 0));
  const variable = typeof plan.variableCentsPerUnit === "number"
    ? BigInt(plan.variableCentsPerUnit) * completedBig
    : 0n;
  const costKnown = labourKnown && fixedKnown && variableKnown;
  const contributionKnown = revenueKnown && costKnown;
  const contribution = contributionKnown
    ? (revenue - BigInt(plan.fixedWeeklyCents ?? 0) - variable) * 3600n - labourNumerator
    : null;

  const overlay = requestedOverlay(plan);
  return {
    engineVersion: ROUTED_ENGINE_VERSION,
    currency: plan.currency,
    requested: {
      units: plan.requestedUnits,
      cases: plan.cases,
      order: plan.order,
      ...(plan.observed ? { basis: "observed" } : {}),
      pools: overlay,
      status: overlay.some((pool) => pool.state === "blocked")
        ? "blocked"
        : overlay.some((pool) => pool.state === "unknown")
          ? "unknown"
          : "pass",
    },
    feasible: {
      units: ledger.completed,
      // Release, not economics. The requested overlay still answers only
      // whether the declared load fits the pools before gate decisions.
      status:
        ledger.rejected > 0 || ledger.deferred > 0
          ? "blocked"
          : ledger.capacityUnknown > 0 || ledger.held > 0
            ? "unknown"
            : "pass",
    },
    ledger: {
      ...ledger,
      // Present only for an observed list. An assumed (scenario) mix carries no
      // basis key, so ledgers recorded before observed mode keep their digests.
      ...(plan.observed
        ? {
            basis: "observed",
            observed: {
              cases: plan.observed.length,
              standard: plan.cases.standard,
              exception: plan.cases.exception,
              unknown: plan.cases.missing,
              sourced: plan.observed.filter((entry) => entry.source !== null).length,
            },
          }
        : {}),
      /** False when a pool with no recorded capacity left some cases unresolved. */
      completedKnown,
      /** Completions that are certain, and the most that unresolved cases could add. */
      completedBounds: { min: ledger.completed, max: ledger.completed + ledger.capacityUnknown },
      emptyCohort: ledger.arrived === 0,
      billedUnits: ledger.completed,
      revenueCents: revenue === null ? null : revenue.toString(),
      revenueKnown,
      contributionCents: contribution === null ? null : roundRatio(contribution, 3600n).toString(),
      contributionKnown,
      costKnown,
      labourKnown,
      labourCents: roundRatio(labourNumerator, 3600n).toString(),
      variableCents: variable.toString(),
      fixedCents: plan.fixedWeeklyCents === null ? null : String(plan.fixedWeeklyCents),
      pools: [...pools.values()].map((pool) => ({
        id: pool.id,
        usedSeconds: pool.usedSeconds,
        availableSeconds: pool.availableSeconds,
        rateCentsPerHour: pool.rateCentsPerHour,
        demandSeconds: overlay.find((entry) => entry.id === pool.id)?.demandSeconds ?? 0,
        state: overlay.find((entry) => entry.id === pool.id)?.state ?? "pass",
      })),
    },
    trace,
  };
}
