/**
 * An independent, deliberately slow reference evaluator for the routed week.
 *
 * Written from the handbook rules (M3.2 and "Verification targets"), not from
 * routed.mjs: it imports nothing from src/engine. It shares no data shape with the
 * engine either; the test translates one scenario into both. Where the engine
 * keeps a "used" counter per pool this keeps a "remaining" balance, builds the
 * arrival sequence by dealing from queues, and does money with its own rational
 * arithmetic, so a slip in one implementation is not copied into the other.
 *
 * Rules it encodes:
 *  - cases arrive in a declared sequence; every case first takes its intake
 *    minute from the clerk pool;
 *  - a case whose classification is missing stops at the named hold terminal
 *    after intake (or, when the board says so, is treated as an exception);
 *  - an exception meets the authority gate either before or after its review;
 *    a refused (failed) gate rejects, an unknown gate holds;
 *  - a step takes all of its seconds from its pool or the case is deferred there;
 *    a pool with no recorded capacity leaves the case unresolved;
 *  - a completed case also needs the release gate to pass;
 *  - a deferred case does not block later cases.
 *
 * scenario = {
 *   classes: ["S" | "E" | "M", ...]            arrival sequence, already ordered
 *   intake: { pool, seconds } | null
 *   standard: [{ pool, seconds }], exception: [{ pool, seconds }]
 *   capacity: { [pool]: seconds | null }
 *   rateCentsPerHour: { [pool]: cents | null }
 *   authority: { state: "pass"|"unknown"|"fail", placement: "before"|"after" } | null
 *   release: "pass"|"unknown"|"fail"           the required release gate
 *   missing: "hold" | "exception" | null
 *   priceCents: number | null, fixedCents: number, variableCents: number
 * }
 */
export function referenceEvaluate(scenario) {
  const remaining = {};
  const spent = {};
  for (const [pool, seconds] of Object.entries(scenario.capacity)) {
    remaining[pool] = seconds;
    spent[pool] = 0;
  }

  /** Take seconds from a pool: "ok", "short" or "unrecorded". */
  function take(pool, seconds) {
    if (seconds === 0) return "ok";
    if (remaining[pool] === null) return "unrecorded";
    if (remaining[pool] < seconds) return "short";
    remaining[pool] -= seconds;
    spent[pool] += seconds;
    if (remaining[pool] < 0) throw new Error("reference: negative remaining capacity in " + pool);
    return "ok";
  }

  const outcome = { completed: [], held: [], rejected: [], deferred: [], unresolved: [] };
  const heldBecause = {};
  const rejectedBecause = {};
  const heldAt = [];

  scenario.classes.forEach((kind, position) => {
    const id = "case-" + (position + 1);
    // 1. intake, for every arrival.
    if (scenario.intake) {
      const got = take(scenario.intake.pool, scenario.intake.seconds);
      if (got === "short") return void outcome.deferred.push(id);
      if (got === "unrecorded") return void outcome.unresolved.push(id);
    }
    // 2. a missing classification is never silently standard.
    let arm = kind;
    if (kind === "M") {
      if (scenario.missing === "exception") arm = "E";
      else {
        outcome.held.push(id);
        heldBecause.missing_classification = (heldBecause.missing_classification ?? 0) + 1;
        heldAt.push(id);
        return;
      }
    }
    // 3. the authority gate, when it sits before the review.
    const authority = arm === "E" ? scenario.authority : null;
    const refuse = (gate, state) => {
      if (state === "fail") {
        outcome.rejected.push(id);
        rejectedBecause[gate] = (rejectedBecause[gate] ?? 0) + 1;
      } else {
        outcome.held.push(id);
        heldBecause[gate] = (heldBecause[gate] ?? 0) + 1;
      }
    };
    if (authority && authority.state !== "pass" && authority.placement === "before") {
      return void refuse("authority", authority.state);
    }
    // 4. the review steps of the chosen arm.
    for (const step of arm === "E" ? scenario.exception : scenario.standard) {
      const got = take(step.pool, step.seconds);
      if (got === "short") return void outcome.deferred.push(id);
      if (got === "unrecorded") return void outcome.unresolved.push(id);
    }
    // 5. the authority gate, when it sits after the review.
    if (authority && authority.state !== "pass" && authority.placement === "after") {
      return void refuse("authority", authority.state);
    }
    // 6. the release gate every completion needs.
    if (scenario.release !== "pass") return void refuse("release", scenario.release);
    outcome.completed.push(id);
  });

  // Money as exact fractions of a cent: labour is seconds x cents-per-hour / 3600.
  const completedCount = BigInt(outcome.completed.length);
  let labourOver3600 = 0n;
  let labourKnown = true;
  for (const pool of Object.keys(spent)) {
    const rate = scenario.rateCentsPerHour[pool];
    if (rate === null || rate === undefined) {
      if (spent[pool] > 0 || outcome.unresolved.length > 0) labourKnown = false;
    } else {
      if (rate > 0 && outcome.unresolved.length > 0) labourKnown = false;
      labourOver3600 += BigInt(spent[pool]) * BigInt(rate);
    }
  }
  const unresolved = outcome.unresolved.length > 0;
  const priceKnown = scenario.priceCents !== null && (!unresolved || scenario.priceCents === 0);
  const variableKnown = !unresolved || scenario.variableCents === 0;
  let revenue = null;
  let contribution = null;
  if (priceKnown) revenue = BigInt(scenario.priceCents) * completedCount;
  if (priceKnown && labourKnown && variableKnown) {
    const wholeCents = revenue - BigInt(scenario.fixedCents) - BigInt(scenario.variableCents) * completedCount;
    const numerator = wholeCents * 3600n - labourOver3600;
    // nearest cent, halves away from zero
    const magnitude = numerator < 0n ? -numerator : numerator;
    const rounded = (magnitude * 2n + 3600n) / 7200n;
    contribution = (numerator < 0n ? -rounded : rounded).toString();
  }

  return {
    completed: outcome.completed,
    held: outcome.held,
    rejected: outcome.rejected,
    deferred: outcome.deferred,
    unresolved: outcome.unresolved,
    heldBecause,
    rejectedBecause,
    spent,
    revenue: revenue === null ? null : revenue.toString(),
    contribution,
  };
}

/** Deal an arrival sequence from queues, the way the handbook describes each order. */
export function dealClasses(counts, order) {
  const queues = {
    S: Array(counts.standard).fill("S"),
    E: Array(counts.exception).fill("E"),
  };
  const dealt = [];
  if (order === "standard_first") dealt.push(...queues.S, ...queues.E);
  else if (order === "exception_first") dealt.push(...queues.E, ...queues.S);
  else {
    // interleaved: alternate, starting with a standard case, skipping an empty queue.
    let turn = "S";
    while (queues.S.length + queues.E.length > 0) {
      if (queues[turn].length === 0) turn = turn === "S" ? "E" : "S";
      dealt.push(queues[turn].shift());
      turn = turn === "S" ? "E" : "S";
    }
  }
  // Cases without a classification arrive after the classified ones.
  for (let i = 0; i < counts.missing; i += 1) dealt.push("M");
  return dealt;
}

/**
 * Observed mode (handbook step 3): the arrival sequence is the observed list, in
 * list order. An unknown observation is a missing classification ("M"): it is never
 * dealt as a standard case.
 */
export function observedClasses(observed) {
  return observed.map((entry) =>
    entry.route === "standard" ? "S" : entry.route === "exception" ? "E" : "M",
  );
}
