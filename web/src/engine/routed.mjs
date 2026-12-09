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
 */

export const ROUTED_ENGINE_VERSION = "routed-week/1";

const CURRENCIES = new Set(["CAD", "USD"]);
const GATE_STATES = new Set(["pass", "fail", "unknown"]);
const ORDERS = new Set(["standard_first", "exception_first", "interleaved"]);
const PLACEMENTS = new Set(["before_exception", "after_exception"]);
const STEP_KEYS = new Set(["id", "poolId", "seconds", "title"]);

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
 * Validate and normalize the plan. Called once per semantic edit; throws on an
 * unsupported or contradictory plan with the reason a person can act on.
 */
export function compileRouted(spec) {
  if (!spec || typeof spec !== "object") fail("A routed scenario is required");
  const version = spec.engineVersion ?? ROUTED_ENGINE_VERSION;
  if (version !== ROUTED_ENGINE_VERSION) fail("Unsupported routed engine version " + version);
  if (!CURRENCIES.has(spec.currency)) fail("Select CAD or USD for this model");
  const requestedUnits = integer(spec.requestedUnits, "requestedUnits", { max: 10_000 });
  if (spec.cases && Array.isArray(spec.cases)) {
    fail(
      "Observed routed cases are not supported by routed-week/1 yet; state integer class counts " +
        "and a declared order instead of turning a synthetic ordering into an observation"
    );
  }
  const cases = spec.cases ?? {};
  const standard = integer(cases.standard ?? 0, "standard cases", { max: 10_000 });
  const exception = integer(cases.exception ?? 0, "exception cases", { max: 10_000 });
  const missing = integer(cases.missing ?? 0, "cases with a missing attribute", { max: 10_000 });
  if (missing > 0) {
    fail(
      "A case whose triage attribute is missing needs an explicit disposition in the graph; " +
        "routed-week/1 will not classify it silently"
    );
  }
  if (standard + exception !== requestedUnits) {
    fail(
      "The declared classes (" + standard + " standard + " + exception + " exception) do not add up to " +
        "the " + requestedUnits + " requested cases"
    );
  }
  const order = spec.order ?? "standard_first";
  if (!ORDERS.has(order)) fail("Unknown arrival order " + order);

  if (!Array.isArray(spec.pools) || spec.pools.length === 0) fail("At least one pool is required");
  const pools = new Map();
  for (const pool of spec.pools) {
    if (!pool || typeof pool.id !== "string" || !pool.id.trim()) fail("a pool needs an id");
    if (pools.has(pool.id)) {
      fail("Two pools describe “" + pool.id + "”; the routed model needs one definition per pool");
    }
    pools.set(pool.id, {
      id: pool.id,
      availableSeconds: integer(pool.availableSeconds, "pool " + pool.id + " availableSeconds", {
        nullable: true,
      }),
      rateCentsPerHour: integer(pool.rateCentsPerHour ?? 0, "pool " + pool.id + " rate", {
        nullable: true,
      }),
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
    cases: { standard, exception },
    order,
    gates: [...gateStates.entries()].map(([id, state]) => ({ id, state })),
    gateStates,
    hold,
    requiredGates,
  };
}

function arrivalOrder(plan) {
  const list = [];
  if (plan.order === "exception_first") {
    for (let i = 0; i < plan.cases.exception; i += 1) list.push("exception");
    for (let i = 0; i < plan.cases.standard; i += 1) list.push("standard");
    return list;
  }
  if (plan.order === "interleaved") {
    let standardLeft = plan.cases.standard;
    let exceptionLeft = plan.cases.exception;
    let takeStandard = true;
    while (standardLeft > 0 || exceptionLeft > 0) {
      if (takeStandard && standardLeft > 0) {
        list.push("standard");
        standardLeft -= 1;
      } else if (exceptionLeft > 0) {
        list.push("exception");
        exceptionLeft -= 1;
      }
      takeStandard = !takeStandard;
    }
    return list;
  }
  for (let i = 0; i < plan.cases.standard; i += 1) list.push("standard");
  for (let i = 0; i < plan.cases.exception; i += 1) list.push("exception");
  return list;
}

/** Demand at a requested load: what every declared case would consume. */
function requestedOverlay(plan) {
  const demand = new Map(plan.pools.map((pool) => [pool.id, 0]));
  if (plan.intake) demand.set(plan.intake.poolId, demand.get(plan.intake.poolId) + plan.intake.seconds * plan.requestedUnits);
  for (const route of ["standard", "exception"]) {
    const count = plan.cases[route];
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
 * Evaluate the finite case list. Capacity is acquired per case and per step;
 * a step either gets all of its seconds or the case is deferred there. Work
 * already performed is charged, including intake for cases held later.
 */
export function simulateRouted(spec) {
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
    deferred: 0,
    released: { standard: 0, exception: 0 },
    routeVisits: { standard: 0, exception: 0 },
    heldByReason: {},
    deferredByStep: {},
  };
  const trace = [];

  const consume = (poolId, seconds) => {
    const pool = pools.get(poolId);
    if (pool.availableSeconds === null) return { ok: false, state: "unknown" };
    if (pool.usedSeconds + seconds > pool.availableSeconds) return { ok: false, state: "blocked" };
    pool.usedSeconds += seconds;
    return { ok: true, state: "pass" };
  };

  const order = arrivalOrder(plan);
  order.forEach((route, index) => {
    const id = "case-" + String(index + 1);
    ledger.arrived += 1;
    ledger.routeVisits[route] += 1;
    const caseTrace = { id, route, disposition: "completed", charged: {}, heldAt: null, deferredAt: null };
    const charge = (poolId, seconds) => {
      caseTrace.charged[poolId] = (caseTrace.charged[poolId] ?? 0) + seconds;
    };

    if (plan.intake) {
      const intake = consume(plan.intake.poolId, plan.intake.seconds);
      if (!intake.ok) {
        ledger.deferred += 1;
        caseTrace.disposition = "deferred";
        caseTrace.deferredAt = "intake";
        trace.push(caseTrace);
        return;
      }
      charge(plan.intake.poolId, plan.intake.seconds);
    }

    const heldGate =
      route === "exception" && plan.hold && plan.gateStates.get(plan.hold.gateId) !== "pass"
        ? plan.hold
        : null;
    if (heldGate && heldGate.placement === "before_exception") {
      ledger.held += 1;
      ledger.heldByReason[heldGate.gateId] = (ledger.heldByReason[heldGate.gateId] ?? 0) + 1;
      caseTrace.disposition = "held";
      caseTrace.heldAt = heldGate.gateId;
      trace.push(caseTrace);
      return;
    }

    let deferred = false;
    for (const step of plan.arms[route]) {
      const taken = consume(step.poolId, step.seconds);
      if (!taken.ok) {
        ledger.deferred += 1;
        ledger.deferredByStep[step.id] = (ledger.deferredByStep[step.id] ?? 0) + 1;
        caseTrace.disposition = "deferred";
        caseTrace.deferredAt = step.id;
        deferred = true;
        break;
      }
      charge(step.poolId, step.seconds);
    }
    if (deferred) {
      trace.push(caseTrace);
      return;
    }

    if (heldGate) {
      ledger.held += 1;
      ledger.heldByReason[heldGate.gateId] = (ledger.heldByReason[heldGate.gateId] ?? 0) + 1;
      caseTrace.disposition = "held";
      caseTrace.heldAt = heldGate.gateId;
      trace.push(caseTrace);
      return;
    }

    const failedRelease = plan.requiredGates.find((gateId) => plan.gateStates.get(gateId) !== "pass");
    if (failedRelease) {
      ledger.held += 1;
      ledger.heldByReason[failedRelease] = (ledger.heldByReason[failedRelease] ?? 0) + 1;
      caseTrace.disposition = "held";
      caseTrace.heldAt = failedRelease;
      trace.push(caseTrace);
      return;
    }

    ledger.completed += 1;
    ledger.released[route] += 1;
    trace.push(caseTrace);
  });

  if (ledger.arrived !== ledger.completed + ledger.held + ledger.deferred) {
    fail("Conservation failed: every arrival needs exactly one terminal disposition");
  }

  const revenueKnown = plan.unitPriceCents !== null;
  const revenueCents = revenueKnown ? plan.unitPriceCents * ledger.completed : null;
  let labourCents = 0;
  let labourKnown = true;
  for (const pool of pools.values()) {
    if (pool.usedSeconds === 0) continue;
    if (pool.rateCentsPerHour === null) {
      labourKnown = false;
      continue;
    }
    labourCents += Math.round((pool.usedSeconds * pool.rateCentsPerHour) / 3600);
  }
  const fixedKnown = plan.fixedWeeklyCents !== null;
  const variableKnown = plan.variableCentsPerUnit !== null && plan.variableCentsPerUnit !== undefined;
  const variableCents =
    typeof plan.variableCentsPerUnit === "number" ? plan.variableCentsPerUnit * ledger.completed : 0;
  const costKnown = labourKnown && fixedKnown && (variableKnown || plan.variableCentsPerUnit === undefined);
  const contributionKnown = revenueKnown && costKnown;
  const contributionCents = contributionKnown
    ? revenueCents - (plan.fixedWeeklyCents ?? 0) - variableCents - labourCents
    : null;

  const overlay = requestedOverlay(plan);
  return {
    engineVersion: ROUTED_ENGINE_VERSION,
    currency: plan.currency,
    requested: {
      units: plan.requestedUnits,
      cases: plan.cases,
      order: plan.order,
      pools: overlay,
      status: overlay.some((pool) => pool.state === "blocked")
        ? "blocked"
        : overlay.some((pool) => pool.state === "unknown")
          ? "unknown"
          : "pass",
    },
    feasible: {
      units: ledger.completed,
      status:
        overlay.some((pool) => pool.state === "unknown") || !revenueKnown
          ? "unknown"
          : overlay.some((pool) => pool.state === "blocked")
            ? "blocked"
            : "pass",
    },
    ledger: {
      ...ledger,
      billedUnits: ledger.completed,
      revenueCents,
      revenueKnown,
      contributionCents,
      contributionKnown,
      costKnown,
      labourCents,
      variableCents,
      fixedCents: plan.fixedWeeklyCents,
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
