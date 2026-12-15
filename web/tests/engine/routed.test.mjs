import assert from "node:assert/strict";
import test from "node:test";
import { MAX_OBSERVED_CASES, ROUTED_ENGINE_VERSION, compileRouted, routedFullLoadCut, routedSweepCohort, routedSweepPoint, simulateRouted } from "../../src/engine/routed.mjs";
import { dealClasses, observedClasses, referenceEvaluate } from "./routedReference.mjs";

/**
 * Handbook M3.2: ten eligible cases, one clerk minute of intake each, 20 clerk
 * minutes, a shared reviewer pool, one minute per standard case and six per
 * exception. Every expected number below is the handbook's hand calculation,
 * computed without calling the engine.
 */
function spec(overrides = {}) {
  return {
    engineVersion: ROUTED_ENGINE_VERSION,
    currency: "CAD",
    requestedUnits: 10,
    unitPriceCents: null,
    fixedWeeklyCents: 0,
    variableCentsPerUnit: 0,
    pools: [
      { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
      { id: "reviewer", availableSeconds: 60 * 60, rateCentsPerHour: 0 },
    ],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "std-review", poolId: "reviewer", seconds: 60 }],
      exception: [{ id: "exc-review", poolId: "reviewer", seconds: 360 }],
    },
    cases: { standard: 10, exception: 0 },
    order: "standard_first",
    gates: [],
    ...overrides,
  };
}

function pool(result, id) {
  return result.ledger.pools.find((entry) => entry.id === id);
}

function reviewerMinutes(result) {
  return pool(result, "reviewer").usedSeconds / 60;
}

test("full-load proposals invert per-visit integer rounding; both sides still need replay", () => {
  const b = spec({ cases: { standard: 7, exception: 3 } });
  b.pools[1].availableSeconds = 1140;
  const before = structuredClone(b);
  const cut = routedFullLoadCut(b, ["exc-review"], { coreSeconds: 180, checkSeconds: 23, fullCheckSeconds: 90 });
  assert.deepEqual(cut, { visits: 3, fixedSeconds: 420, availableSeconds: 1140, maxCoreSeconds: 217, minPassBps: 3334 });
  assert.deepEqual(b, before);
  // Enumerate the whole bp domain independently of the inverse.
  for (let bps = 0; bps <= 10000; bps++) {
    const demand = 420 + 3 * (180 + Math.ceil(90 * (10000 - bps) / 10000));
    assert.equal(bps >= cut.minPassBps, demand <= 1140);
  }
});

test("a selected shared step visits both arms exactly once, intake is distinct even when named alike", () => {
  const b = spec({ cases: { standard: 8, exception: 2 } });
  b.arms.standard[0].id = "intake";
  const policy = { coreSeconds: 30, checkSeconds: 5, fullCheckSeconds: 0 };
  assert.equal(routedFullLoadCut(b, "intake", policy).maxCoreSeconds, 115);
  assert.equal(routedFullLoadCut(b, ["intake"], policy).maxCoreSeconds, 355);
  const ids = ["suffix__standard", "suffix__exception"];
  ids.forEach((id, i) => b.arms[i ? "exception" : "standard"].push({ id, poolId: "reviewer", seconds: 60 }));
  assert.deepEqual(routedFullLoadCut(b, ids, policy),
    { visits: 10, fixedSeconds: 1200, availableSeconds: 3600, maxCoreSeconds: 235, minPassBps: null });
  for (const invalid of [[], ["no"], ["intake", "intake"], ["intake", "exc-review"], ["intake", ids[0]]])
    assert.equal(routedFullLoadCut(b, invalid, policy), null);
});

test("no full-load proposal for missing classification, non-passing gates, hidden or exhausted other pools", () => {
  const testCut = (b) => routedFullLoadCut(b, ["exc-review"], { coreSeconds: 180, checkSeconds: 0, fullCheckSeconds: 90 });
  const base = spec({ cases: { standard: 8, exception: 2 } });
  assert.equal(testCut(spec()), null); // no visits
  for (const availableSeconds of [null, 599])
    assert.equal(testCut({ ...base, pools: [{ ...base.pools[0], availableSeconds }, base.pools[1]] }), null);
  for (const state of ["unknown", "fail"])
    assert.equal(testCut({ ...base, gates: [{ id: "release", state }], hold: { gateId: "release" } }), null);
  assert.equal(testCut({ ...base, cases: { standard: 7, exception: 2, missing: 1 }, missing: { disposition: "exception" } }), null);
});

test("a partial-load objective is not monotone when a faster first step spends a later case's capacity", () => {
  const completed = (seconds) => simulateRouted(spec({
    requestedUnits: 3, intake: null, cases: { standard: 2, exception: 1 }, order: "exception_first",
    pools: [{ id: "a", availableSeconds: 10 }, { id: "b", availableSeconds: 0 }],
    arms: {
      standard: [{ id: "s", poolId: "a", seconds: 5 }],
      exception: [{ id: "e", poolId: "a", seconds }, { id: "stop", poolId: "b", seconds: 1 }],
    },
  })).ledger.completed;
  assert.deepEqual([11, 10, 5].map(completed), [2, 0, 1]);
});

test("an unresolved prerequisite cannot promise later cases the same shared capacity", () => {
  const scenario = (precheck) => spec({
    requestedUnits: 7,
    cases: { standard: 6, exception: 1 },
    order: "exception_first",
    intake: null,
    pools: [
      { id: "precheck", availableSeconds: precheck, rateCentsPerHour: 0 },
      { id: "reviewer", availableSeconds: 360, rateCentsPerHour: 0 },
    ],
    arms: {
      standard: [{ id: "std", poolId: "reviewer", seconds: 60 }],
      exception: [
        { id: "check", poolId: "precheck", seconds: 60 },
        { id: "exc", poolId: "reviewer", seconds: 360 },
      ],
    },
  });
  const uncertain = simulateRouted(scenario(null));
  const resolved = [0, 60].map((cap) => simulateRouted(scenario(cap)).ledger.completed);
  assert.deepEqual(resolved, [6, 1]);
  const { min, max } = uncertain.ledger.completedBounds;
  for (const count of resolved) assert.ok(min <= count && count <= max, JSON.stringify({ min, max, count }));
  assert.equal(uncertain.ledger.completed, min);
  assert.equal(uncertain.trace[1].disposition, "capacity_unknown");
  assert.match(uncertain.trace[1].reason, /earlier/);
});

test("release feasibility cannot pass or depend on price when a gate stops the case", () => {
  for (const unitPriceCents of [null, 100]) {
    const run = (state) => simulateRouted(spec({
      unitPriceCents,
      gates: [{ id: "release", state }],
      requiredGates: ["release"],
    }));
    assert.equal(run("fail").feasible.status, "blocked");
    assert.equal(run("unknown").feasible.status, "unknown");
    assert.equal(run("pass").feasible.status, "pass");
    assert.equal(run("fail").requested.status, "pass"); // capacity overlay only
  }
});

test("a negative repeat count cannot send the fast sweep backwards", (t) => {
  // Model an overdrawn pool without weakening the spend guard. Inject only
  // once, so a regressed loop still terminates and reports a failed assertion.
  t.mock.method(Math, "floor", () => -1, { times: 1 });
  assert.throws(() => routedSweepPoint(spec(), "reviewer"), /invalid sweep repeat count/);
});

test("the fast sweep matches the full trace for all orders, early stops and repeated pool visits", () => {
  for (const order of ["standard_first", "exception_first", "interleaved"]) {
    for (const capacity of [0, 300, 601, 3600, null]) {
      for (const state of ["fail", "unknown", "pass"]) {
        for (const placement of ["before_exception", "after_exception"]) {
          for (let exception = 0; exception <= 12; exception += 1) {
            const plan = spec({
              requestedUnits: 14,
              cases: { standard: 12 - exception, exception, missing: 2 },
              missing: { disposition: exception % 2 === 0 ? "hold" : "exception" },
              order,
              pools: [
                { id: "clerk", availableSeconds: 550 },
                { id: "reviewer", availableSeconds: capacity },
              ],
              intake: { poolId: "clerk", seconds: 30 },
              arms: {
                standard: [{ id: "std", poolId: "reviewer", seconds: 31 }],
                exception: [
                  { id: "exc", poolId: "reviewer", seconds: 62 },
                  { id: "return", poolId: "clerk", seconds: 60 },
                  { id: "exc2", poolId: "reviewer", seconds: 1 },
                ],
              },
              gates: [{ id: "ok", state }],
              hold: { gateId: "ok", placement },
            });
            const full = simulateRouted(plan);
            const firstStop = full.trace.findIndex((entry) => entry.disposition !== "completed");
            const cohort = routedSweepCohort(plan, "reviewer");
            assert.equal(cohort.leadingCompletions, firstStop === -1 ? full.trace.length : firstStop);
            assert.equal(cohort.stopped, full.ledger.held > 0 || full.ledger.rejected > 0);
            for (const pool of full.ledger.pools) {
              assert.deepEqual(routedSweepPoint(plan, pool.id), {
                completed: full.ledger.completed, seconds: pool.usedSeconds, known: full.ledger.completedKnown,
              }, JSON.stringify({ order, capacity, state, placement, exception, pool }));
            }
          }
        }
      }
    }
  }
});

test("the mix table: candidate reviewer minutes are 10 + 5e and all ten complete", () => {
  for (const exceptions of [0, 2, 3, 4, 5, 10]) {
    const result = simulateRouted(
      spec({ cases: { standard: 10 - exceptions, exception: exceptions } }),
    );
    assert.equal(result.ledger.completed, 10, "all ten complete at 60 reviewer minutes");
    assert.equal(result.ledger.arrived, 10);
    assert.equal(reviewerMinutes(result), 10 + 5 * exceptions);
    assert.equal(pool(result, "clerk").usedSeconds / 60, 10);
    // No price is known: revenue and contribution are withheld, not zero.
    assert.equal(result.ledger.revenueCents, null);
    assert.equal(result.ledger.contributionCents, null);
    assert.equal(result.ledger.billedUnits, 10);
    assert.equal(result.ledger.completedKnown, true);
  }
});

test("the requested-load overlay shows demand even when capacity defers work", () => {
  const result = simulateRouted(
    spec({
      pools: [
        { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 19 * 60, rateCentsPerHour: 0 },
      ],
      cases: { standard: 8, exception: 2 },
    }),
  );
  assert.equal(result.ledger.completed, 9);
  assert.equal(result.ledger.deferred, 1);
  assert.equal(result.ledger.deferredByStep["exc-review"], 1);
  assert.equal(reviewerMinutes(result), 14);
  // Eight standard + two exception cases would need 20 minutes.
  assert.equal(pool(result, "reviewer").demandSeconds, 20 * 60);
  assert.equal(pool(result, "reviewer").state, "blocked");
  assert.equal(result.requested.status, "blocked");
});

test("capacity of 19 completes eight standard and one exception, in arrival order", () => {
  const result = simulateRouted(
    spec({
      pools: [
        { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 19 * 60, rateCentsPerHour: 0 },
      ],
      cases: { standard: 8, exception: 2 },
      order: "standard_first",
    }),
  );
  assert.equal(result.ledger.released.standard, 8);
  assert.equal(result.ledger.released.exception, 1);
  assert.equal(result.trace.filter((entry) => entry.disposition === "deferred").length, 1);
  const last = result.trace.at(-1);
  assert.equal(last.disposition, "deferred");
  assert.equal(last.deferredAt, "exc-review");
  // Intake was completed for all ten even though one was deferred later.
  assert.equal(pool(result, "clerk").usedSeconds / 60, 10);
});

test("a missing authority holds the exceptions, and its placement changes the work", () => {
  const before = simulateRouted(
    spec({
      cases: { standard: 8, exception: 2 },
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    }),
  );
  assert.equal(before.ledger.completed, 8);
  assert.equal(before.ledger.held, 2);
  assert.equal(before.ledger.heldByReason.authorized_release, 2);
  assert.equal(reviewerMinutes(before), 8);
  assert.equal(pool(before, "clerk").usedSeconds / 60, 10);

  const after = simulateRouted(
    spec({
      cases: { standard: 8, exception: 2 },
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "after_exception" },
    }),
  );
  assert.equal(after.ledger.completed, 8);
  assert.equal(after.ledger.held, 2);
  assert.equal(reviewerMinutes(after), 20);
});

test("a known price earns once per completed case; an unknown price stays unknown", () => {
  const paid = simulateRouted(spec({ unitPriceCents: 100 }));
  assert.equal(paid.ledger.revenueCents, "1000");
  assert.equal(paid.ledger.contributionCents, "1000");
  assert.equal(paid.ledger.revenueKnown, true);

  const unpriced = simulateRouted(spec({ unitPriceCents: null }));
  assert.equal(unpriced.ledger.revenueCents, null);
  assert.equal(unpriced.ledger.contributionKnown, false);
});

test("an unknown cost input withholds contribution but keeps the counts", () => {
  const result = simulateRouted(
    spec({
      unitPriceCents: 100,
      variableCentsPerUnit: null,
    }),
  );
  assert.equal(result.ledger.completed, 10);
  assert.equal(result.ledger.revenueCents, "1000");
  assert.equal(result.ledger.contributionCents, null);
  assert.equal(result.ledger.costKnown, false);
});

test("conservation holds: every arrival has exactly one terminal disposition", () => {
  const result = simulateRouted(
    spec({
      pools: [
        { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 19 * 60, rateCentsPerHour: 0 },
      ],
      cases: { standard: 8, exception: 2 },
    }),
  );
  assert.equal(
    result.ledger.arrived,
    result.ledger.completed +
      result.ledger.held +
      result.ledger.rejected +
      result.ledger.deferred +
      result.ledger.capacityUnknown,
  );
  assert.equal(result.ledger.routeVisits.standard + result.ledger.routeVisits.exception, 10);
  assert.equal(
    result.ledger.released.standard + result.ledger.released.exception,
    result.ledger.completed,
  );
});

test("arrival order does not change counts or pool totals when capacity is ample", () => {
  const first = simulateRouted(spec({ cases: { standard: 8, exception: 2 } }));
  const second = simulateRouted(
    spec({ cases: { standard: 8, exception: 2 }, order: "exception_first" }),
  );
  assert.equal(first.ledger.completed, second.ledger.completed);
  assert.equal(reviewerMinutes(first), reviewerMinutes(second));
  assert.equal(pool(first, "clerk").usedSeconds, pool(second, "clerk").usedSeconds);
});

test("an empty cohort is a result, not a crash", () => {
  const result = simulateRouted(spec({ requestedUnits: 0, cases: { standard: 0, exception: 0 } }));
  assert.equal(result.ledger.arrived, 0);
  assert.equal(result.ledger.completed, 0);
  assert.equal(reviewerMinutes(result), 0);
});

test("the compiler refuses an unsupported or contradictory plan by name", () => {
  assert.throws(() => compileRouted(spec({ cases: { standard: 5, exception: 3 } })), /do not add up/);
  assert.throws(
    () => compileRouted(spec({ cases: { standard: 8, exception: 0, missing: 2 } })),
    /explicit disposition/,
  );
  assert.throws(
    () =>
      compileRouted(
        spec({
          arms: {
            standard: [{ id: "s", poolId: "reviewer", seconds: 60, batchSize: 4 }],
            exception: [],
          },
        }),
      ),
    /does not support/,
  );
  assert.throws(
    () =>
      compileRouted(
        spec({ arms: { standard: [{ id: "s", poolId: "nowhere", seconds: 60 }], exception: [] } }),
      ),
    /unknown pool/,
  );
  assert.throws(
    () =>
      compileRouted(
        spec({ pools: [
          { id: "clerk", availableSeconds: 60 },
          { id: "clerk", availableSeconds: 120 },
        ] }),
      ),
    /one definition per pool/,
  );
  assert.throws(
    () => compileRouted(spec({ hold: { gateId: "not_recorded", placement: "before_exception" } })),
    /does not carry/,
  );
  assert.throws(
    () => compileRouted(spec({ requiredGates: ["extra_approval"] })),
    /not recorded/,
  );
  assert.throws(() => compileRouted(spec({ cases: [{ id: "A1" }] })), /not supported/);
});

// ---------------------------------------------------------------------------
// W1a: unknown versus zero, refused versus missing, exact money, and the
// independent reference evaluator.
// ---------------------------------------------------------------------------

function poolsOf(overrides = {}) {
  return [
    { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
    { id: "reviewer", availableSeconds: 60 * 60, rateCentsPerHour: 0 },
  ].map((entry) => ({ ...entry, ...(overrides[entry.id] ?? {}) }));
}

test("an absent labour rate is unknown, never zero", () => {
  // Neither pool records a rate. Ten standard cases use 600 reviewer seconds and
  // 600 clerk seconds; the cost of that work cannot be stated.
  const unrecorded = simulateRouted(
    spec({
      unitPriceCents: 100,
      pools: [
        { id: "clerk", availableSeconds: 1200 },
        { id: "reviewer", availableSeconds: 3600 },
      ],
    }),
  );
  assert.equal(unrecorded.ledger.completed, 10);
  assert.equal(unrecorded.ledger.revenueCents, "1000");
  assert.equal(unrecorded.ledger.labourKnown, false);
  assert.equal(unrecorded.ledger.costKnown, false);
  assert.equal(unrecorded.ledger.contributionKnown, false);
  assert.equal(unrecorded.ledger.contributionCents, null);
  assert.equal(pool(unrecorded, "reviewer").rateCentsPerHour, null);

  // An explicit zero is a known zero: the same plan now has a known contribution.
  const free = simulateRouted(spec({ unitPriceCents: 100 }));
  assert.equal(free.ledger.contributionKnown, true);
  assert.equal(free.ledger.contributionCents, "1000");
  assert.equal(pool(free, "reviewer").rateCentsPerHour, 0);

  // A pool that does no work does not need a rate.
  const spare = simulateRouted(
    spec({
      unitPriceCents: 100,
      pools: [...poolsOf(), { id: "spare", availableSeconds: 600 }],
    }),
  );
  assert.equal(spare.ledger.contributionCents, "1000");

  // 3600 cents an hour is one cent a second: 600 reviewer seconds cost 600 cents.
  const paid = simulateRouted(
    spec({ unitPriceCents: 100, pools: poolsOf({ reviewer: { rateCentsPerHour: 3600 } }) }),
  );
  assert.equal(paid.ledger.labourCents, "600");
  assert.equal(paid.ledger.contributionCents, "400");
});

test("a held case still pays for the intake it consumed", () => {
  const result = simulateRouted(
    spec({
      cases: { standard: 8, exception: 2 },
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    }),
  );
  const held = result.trace.filter((entry) => entry.disposition === "held");
  assert.deepEqual(held.map((entry) => entry.id), ["case-9", "case-10"]);
  for (const entry of held) assert.deepEqual(entry.charged, { clerk: 60 });
  // The clerk pool carries all ten intake minutes, and what it shows is exactly
  // what the traces charged.
  assert.equal(pool(result, "clerk").usedSeconds, 600);
  const charged = result.trace.reduce((total, entry) => total + (entry.charged.clerk ?? 0), 0);
  assert.equal(charged, 600);
});

test("a gate that failed rejects; a gate that is unknown holds", () => {
  const eight = { standard: 8, exception: 2 };
  const refused = simulateRouted(
    spec({
      cases: eight,
      gates: [{ id: "authorized_release", state: "fail" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    }),
  );
  assert.equal(refused.ledger.completed, 8);
  assert.equal(refused.ledger.rejected, 2);
  assert.equal(refused.ledger.held, 0);
  assert.deepEqual(refused.ledger.rejectedByReason, { authorized_release: 2 });
  assert.deepEqual(refused.ledger.heldByReason, {});
  assert.equal(reviewerMinutes(refused), 8);
  const refusedCase = refused.trace.at(-1);
  assert.equal(refusedCase.disposition, "rejected");
  assert.equal(refusedCase.rejectedAt, "authorized_release");
  assert.equal(refusedCase.reason, "refused");

  const unknown = simulateRouted(
    spec({
      cases: eight,
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    }),
  );
  assert.equal(unknown.ledger.held, 2);
  assert.equal(unknown.ledger.rejected, 0);

  // The placement still decides the work consumed: refused after review costs 20.
  const refusedAfter = simulateRouted(
    spec({
      cases: eight,
      gates: [{ id: "authorized_release", state: "fail" }],
      hold: { gateId: "authorized_release", placement: "after_exception" },
    }),
  );
  assert.equal(refusedAfter.ledger.rejected, 2);
  assert.equal(reviewerMinutes(refusedAfter), 20);

  // A release gate every completion needs: all ten are reviewed (8 + 12 minutes)
  // and then refused or held. A refusal outranks an unknown among several gates.
  const release = (states) =>
    simulateRouted(
      spec({
        cases: eight,
        gates: states.map(([id, state]) => ({ id, state })),
        requiredGates: states.map(([id]) => id),
      }),
    );
  const noRelease = release([["release_ok", "fail"]]);
  assert.equal(noRelease.ledger.rejected, 10);
  assert.equal(noRelease.ledger.completed, 0);
  assert.equal(reviewerMinutes(noRelease), 20);
  const waiting = release([["release_ok", "unknown"]]);
  assert.equal(waiting.ledger.held, 10);
  assert.equal(waiting.ledger.rejected, 0);
  const both = release([
    ["a_unknown", "unknown"],
    ["b_failed", "fail"],
  ]);
  assert.deepEqual(both.ledger.rejectedByReason, { b_failed: 10 });
  assert.equal(both.ledger.held, 0);
});

test("a missing classification consumes intake and stops at the named hold", () => {
  // 6 standard + 2 exception + 2 missing. The missing cases arrive last (cases 9
  // and 10), take their clerk minute, and go no further.
  const missing = { disposition: "hold" };
  const result = simulateRouted(
    spec({ cases: { standard: 6, exception: 2, missing: 2 }, missing }),
  );
  assert.equal(result.ledger.arrived, 10);
  assert.equal(result.ledger.completed, 8);
  assert.equal(result.ledger.held, 2);
  assert.deepEqual(result.ledger.heldByReason, { missing_classification: 2 });
  assert.deepEqual(result.ledger.routeVisits, { standard: 6, exception: 2, hold: 2 });
  assert.equal(pool(result, "clerk").usedSeconds, 600);
  assert.equal(pool(result, "reviewer").usedSeconds, 6 * 60 + 2 * 360);
  for (const id of ["case-9", "case-10"]) {
    const entry = result.trace.find((candidate) => candidate.id === id);
    assert.equal(entry.disposition, "held");
    assert.equal(entry.route, "hold");
    assert.equal(entry.classification, "missing");
    assert.equal(entry.heldAt, "missing_classification");
    assert.deepEqual(entry.charged, { clerk: 60 });
  }

  // Declared as exceptions instead, they take the exception arm and its review.
  const asException = simulateRouted(
    spec({ cases: { standard: 6, exception: 2, missing: 2 }, missing: { disposition: "exception" } }),
  );
  assert.equal(asException.ledger.completed, 10);
  assert.equal(asException.ledger.released.exception, 4);
  assert.equal(pool(asException, "reviewer").usedSeconds, 6 * 60 + 4 * 360);
  assert.equal(asException.trace.at(-1).classification, "missing");
  assert.equal(asException.trace.at(-1).route, "exception");

  // With nine clerk minutes the last arrival (a missing case) cannot even enter.
  const tight = simulateRouted(
    spec({
      pools: poolsOf({ clerk: { availableSeconds: 9 * 60 } }),
      cases: { standard: 6, exception: 2, missing: 2 },
      missing,
    }),
  );
  assert.equal(tight.ledger.held, 1);
  assert.equal(tight.ledger.deferred, 1);
  assert.equal(tight.ledger.deferredByStep.intake, 1);
  assert.equal(tight.trace.at(-1).deferredAt, "intake");
});

test("an unknown pool capacity is its own outcome, not a deferral and not a zero", () => {
  const unknown = simulateRouted(
    spec({
      unitPriceCents: 100,
      pools: poolsOf({ reviewer: { availableSeconds: null } }),
      cases: { standard: 8, exception: 2 },
    }),
  );
  assert.equal(unknown.ledger.arrived, 10);
  assert.equal(unknown.ledger.capacityUnknown, 10);
  assert.equal(unknown.ledger.deferred, 0);
  assert.equal(unknown.ledger.completed, 0);
  assert.equal(unknown.ledger.completedKnown, false);
  assert.deepEqual(unknown.ledger.completedBounds, { min: 0, max: 10 });
  assert.deepEqual(unknown.ledger.capacityUnknownByPool, { reviewer: 10 });
  assert.ok(unknown.trace.every((entry) => entry.disposition === "capacity_unknown"));
  assert.equal(pool(unknown, "clerk").usedSeconds, 600);
  assert.equal(pool(unknown, "reviewer").usedSeconds, 0);
  // Completions are unknown, so revenue and contribution are unknown too.
  assert.equal(unknown.ledger.revenueCents, null);
  assert.equal(unknown.ledger.contributionCents, null);
  assert.equal(unknown.requested.status, "unknown");

  // A recorded zero is different: ten cases defer and the completed count is known.
  const none = simulateRouted(
    spec({
      unitPriceCents: 100,
      pools: poolsOf({ reviewer: { availableSeconds: 0 } }),
      cases: { standard: 8, exception: 2 },
    }),
  );
  assert.equal(none.ledger.deferred, 10);
  assert.equal(none.ledger.capacityUnknown, 0);
  assert.equal(none.ledger.completedKnown, true);
  assert.equal(none.ledger.revenueCents, "0");

  // Only the exception arm draws on the pool with no recorded capacity.
  const partial = simulateRouted(
    spec({
      pools: [...poolsOf(), { id: "specialist", availableSeconds: null, rateCentsPerHour: 0 }],
      arms: {
        standard: [{ id: "std-review", poolId: "reviewer", seconds: 60 }],
        exception: [{ id: "exc-review", poolId: "specialist", seconds: 360 }],
      },
      cases: { standard: 8, exception: 2 },
    }),
  );
  assert.equal(partial.ledger.completed, 8);
  assert.equal(partial.ledger.capacityUnknown, 2);
  assert.deepEqual(partial.ledger.completedBounds, { min: 8, max: 10 });
});

test("an empty cohort is flagged apart from zero completions", () => {
  const empty = simulateRouted(spec({ requestedUnits: 0, cases: { standard: 0, exception: 0 } }));
  assert.equal(empty.ledger.emptyCohort, true);
  const none = simulateRouted(spec({ pools: poolsOf({ reviewer: { availableSeconds: 0 } }) }));
  assert.equal(none.ledger.emptyCohort, false);
});

test("money is exact above 2^53 and rounded once, not per pool", () => {
  // 9,999 cases at 999,999,999,999 cents. The product is 9998999999990001, which
  // a JavaScript number cannot hold (it lands on ...0000 or ...0002).
  assert.notEqual(String(999999999999 * 9999), "9998999999990001");
  const big = simulateRouted({
    currency: "CAD",
    requestedUnits: 9999,
    unitPriceCents: 999999999999,
    fixedWeeklyCents: 0,
    variableCentsPerUnit: 0,
    pools: [{ id: "ops", availableSeconds: 9999 * 3600, rateCentsPerHour: 999999999 }],
    arms: { standard: [{ id: "work", poolId: "ops", seconds: 3600 }], exception: [] },
    cases: { standard: 9999, exception: 0 },
  });
  assert.equal(big.ledger.completed, 9999);
  assert.equal(big.ledger.revenueCents, "9998999999990001");
  // Labour: 9,999 hours at 999,999,999 cents an hour.
  assert.equal(big.ledger.labourCents, "9998999990001");
  // 9,998,999,999,990,001 - 9,998,999,990,001
  assert.equal(big.ledger.contributionCents, "9989001000000000");

  // Two pools each cost half a cent. Rounding each pool gives 1 + 1 = 2 cents;
  // the exact total is one cent, rounded once.
  const halves = simulateRouted({
    currency: "CAD",
    requestedUnits: 1,
    unitPriceCents: 100,
    fixedWeeklyCents: 0,
    variableCentsPerUnit: 0,
    pools: [
      { id: "a", availableSeconds: 1800, rateCentsPerHour: 1 },
      { id: "b", availableSeconds: 1800, rateCentsPerHour: 1 },
    ],
    arms: {
      standard: [
        { id: "step-a", poolId: "a", seconds: 1800 },
        { id: "step-b", poolId: "b", seconds: 1800 },
      ],
      exception: [],
    },
    cases: { standard: 1, exception: 0 },
  });
  assert.equal(halves.ledger.labourCents, "1");
  assert.equal(halves.ledger.contributionCents, "99");
});

// --- The independent reference evaluator -----------------------------------

const GATE_STATES = ["pass", "unknown", "fail"];
const ARRIVAL_ORDERS = ["standard_first", "exception_first", "interleaved"];

function enumerate(visit) {
  for (let arrivals = 0; arrivals <= 6; arrivals += 1) {
    for (let standard = 0; standard <= arrivals; standard += 1) {
      for (let exception = 0; exception <= arrivals - standard; exception += 1) {
        const missing = arrivals - standard - exception;
        for (const order of ARRIVAL_ORDERS) {
          for (const missingMode of missing > 0 ? ["hold", "exception"] : ["hold"]) {
            visit({ arrivals, standard, exception, missing, order, missingMode });
          }
        }
      }
    }
  }
}

function pair(mix, reviewerCap, clerkCap, authority, placement, release) {
  const exceptionLike = mix.exception + (mix.missingMode === "exception" ? mix.missing : 0);
  const reviewerDemand = 60 * mix.standard + 360 * exceptionLike;
  const clerkDemand = 60 * mix.arrivals;
  const capacity = {
    clerk: clerkCap === "below" ? Math.max(clerkDemand - 1, 0) : clerkDemand,
    reviewer:
      reviewerCap === "unknown" ? null : reviewerCap === "below" ? Math.max(reviewerDemand - 1, 0) : reviewerDemand,
  };
  const rates = { clerk: 333, reviewer: 777 };
  const engineSpec = {
    currency: "CAD",
    requestedUnits: mix.arrivals,
    unitPriceCents: 1001,
    fixedWeeklyCents: 5,
    variableCentsPerUnit: 3,
    pools: [
      { id: "clerk", availableSeconds: capacity.clerk, rateCentsPerHour: rates.clerk },
      { id: "reviewer", availableSeconds: capacity.reviewer, rateCentsPerHour: rates.reviewer },
    ],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "std-review", poolId: "reviewer", seconds: 60 }],
      exception: [{ id: "exc-review", poolId: "reviewer", seconds: 360 }],
    },
    cases: { standard: mix.standard, exception: mix.exception, missing: mix.missing },
    missing: mix.missing > 0 ? { disposition: mix.missingMode } : null,
    order: mix.order,
    gates: [
      { id: "authorized_release", state: authority },
      { id: "release_ok", state: release },
    ],
    hold: { gateId: "authorized_release", placement: placement + "_exception" },
    requiredGates: ["release_ok"],
  };
  const reference = referenceEvaluate({
    classes: dealClasses(mix, mix.order),
    intake: { pool: "clerk", seconds: 60 },
    standard: [{ pool: "reviewer", seconds: 60 }],
    exception: [{ pool: "reviewer", seconds: 360 }],
    capacity,
    rateCentsPerHour: rates,
    authority: { state: authority, placement },
    release,
    missing: mix.missing > 0 ? mix.missingMode : null,
    priceCents: 1001,
    fixedCents: 5,
    variableCents: 3,
  });
  return { engineSpec, reference, capacity };
}

const idsOf = (result, disposition) =>
  result.trace.filter((entry) => entry.disposition === disposition).map((entry) => entry.id);

test("the engine agrees with the independent reference over 0-6 arrivals, mixes, capacities and gates", () => {
  let scenarios = 0;
  enumerate((mix) => {
    for (const reviewerCap of ["exact", "below", "unknown"]) {
      for (const clerkCap of ["exact", "below"]) {
        for (const authority of GATE_STATES) {
          for (const placement of ["before", "after"]) {
            for (const release of GATE_STATES) {
              const { engineSpec, reference, capacity } = pair(
                mix, reviewerCap, clerkCap, authority, placement, release,
              );
              const label = JSON.stringify({ mix, reviewerCap, clerkCap, authority, placement, release });
              const result = simulateRouted(engineSpec);
              scenarios += 1;

              // Terminal case ids, by disposition.
              assert.deepEqual(idsOf(result, "completed"), reference.completed, label);
              assert.deepEqual(idsOf(result, "held"), reference.held, label);
              assert.deepEqual(idsOf(result, "rejected"), reference.rejected, label);
              assert.deepEqual(idsOf(result, "deferred"), reference.deferred, label);
              assert.deepEqual(idsOf(result, "capacity_unknown"), reference.unresolved, label);
              // Counts and reasons.
              assert.equal(result.ledger.completed, reference.completed.length, label);
              assert.equal(result.ledger.held, reference.held.length, label);
              assert.equal(result.ledger.rejected, reference.rejected.length, label);
              assert.equal(result.ledger.deferred, reference.deferred.length, label);
              assert.equal(result.ledger.capacityUnknown, reference.unresolved.length, label);
              assert.equal(result.ledger.completedKnown, reference.unresolved.length === 0, label);
              const named = { authority: "authorized_release", release: "release_ok" };
              const rename = (counts) =>
                Object.fromEntries(Object.entries(counts).map(([key, count]) => [named[key] ?? key, count]));
              assert.deepEqual(result.ledger.heldByReason, rename(reference.heldBecause), label);
              assert.deepEqual(result.ledger.rejectedByReason, rename(reference.rejectedBecause), label);
              // Occupied seconds per pool, and never past a recorded capacity.
              for (const id of ["clerk", "reviewer"]) {
                assert.equal(pool(result, id).usedSeconds, reference.spent[id], label + id);
                if (capacity[id] !== null) assert.ok(pool(result, id).usedSeconds <= capacity[id], label + id);
              }
              // Money, exactly.
              assert.equal(result.ledger.revenueCents, reference.revenue, label);
              assert.equal(result.ledger.contributionCents, reference.contribution, label);

              // Conservation: every arrival has exactly one terminal disposition.
              assert.equal(result.trace.length, mix.arrivals, label);
              assert.equal(new Set(result.trace.map((entry) => entry.id)).size, mix.arrivals, label);
              assert.equal(
                result.ledger.completed + result.ledger.held + result.ledger.rejected +
                  result.ledger.deferred + result.ledger.capacityUnknown,
                result.ledger.arrived,
                label,
              );
              // No double billing: what the traces charged is what the pools show.
              for (const id of ["clerk", "reviewer"]) {
                const charged = result.trace.reduce((sum, entry) => sum + (entry.charged[id] ?? 0), 0);
                assert.equal(charged, pool(result, id).usedSeconds, label + id);
              }
            }
          }
        }
      }
    }
  });
  // 84 count triples x 3 orders, a second missing rule where cases are missing,
  // x 6 capacity pairs x 3 authority states x 2 placements x 3 release states.
  assert.ok(scenarios > 40_000, "enumerated " + scenarios);
});

// ---------------------------------------------------------------------------
// G3: observed mode (handbook step 3). A bounded, ordered list of eligible case
// ids with the route observed for each; unknown follows the declared missing-data
// disposition; the list order is the arrival order.
// ---------------------------------------------------------------------------

function observedSpec(list, overrides = {}) {
  return spec({
    requestedUnits: list.length,
    cases: list,
    order: undefined,
    ...overrides,
  });
}

/** Ten invoices: seven standard, two exception, one with an unknown route. */
const TEN_OBSERVED = [
  { id: "INV-01", route: "standard", source: "export row 2" },
  { id: "INV-02", route: "standard", source: "export row 3" },
  { id: "INV-03", route: "exception", source: "export row 4" },
  { id: "INV-04", route: "standard" },
  { id: "INV-05", route: "unknown", source: "reviewer note" },
  { id: "INV-06", route: "standard" },
  { id: "INV-07", route: "standard" },
  { id: "INV-08", route: "exception" },
  { id: "INV-09", route: "standard" },
  { id: "INV-10", route: "standard" },
];

test("observed mode: 7 standard, 2 exception, 1 unknown held, by hand", () => {
  // Hand calculation, no engine: reviewer 60 minutes. Standard 7 x 1 = 7 minutes,
  // exception 2 x 6 = 12 minutes, the unknown case is held after intake and is
  // never reviewed. 9 complete, 1 held, clerk 10 x 1 = 10 minutes.
  const result = simulateRouted(observedSpec(TEN_OBSERVED, { missing: { disposition: "hold" } }));
  assert.equal(result.ledger.arrived, 10);
  assert.equal(result.ledger.completed, 9);
  assert.equal(result.ledger.held, 1);
  assert.deepEqual(result.ledger.heldByReason, { missing_classification: 1 });
  assert.equal(result.ledger.released.standard, 7);
  assert.equal(result.ledger.released.exception, 2);
  assert.equal(pool(result, "clerk").usedSeconds / 60, 10);
  assert.equal(reviewerMinutes(result), 7 + 12);
  assert.equal(result.ledger.deferred + result.ledger.rejected + result.ledger.capacityUnknown, 0);
  assert.deepEqual(result.requested.cases, { standard: 7, exception: 2, missing: 1 });
  // The held case is INV-05 and nothing else; it paid its intake minute only.
  const held = result.trace.filter((entry) => entry.disposition === "held");
  assert.deepEqual(held.map((entry) => entry.id), ["INV-05"]);
  assert.deepEqual(held[0].charged, { clerk: 60 });
  assert.equal(held[0].source, "reviewer note");
  // The requested overlay counts the cases the list declares: 7 + 12 reviewer minutes.
  assert.equal(pool(result, "reviewer").demandSeconds / 60, 19);
});

test("observed mode: the list order is the arrival order", () => {
  // Reviewer 19 minutes. Exceptions first: 6 + 6 = 12, then seven standards use the
  // remaining 7 minutes; the eighth standard cannot acquire its minute. The same
  // counts dealt standard-first in scenario mode defer an exception instead.
  const list = [
    { id: "E1", route: "exception" },
    { id: "E2", route: "exception" },
    ...Array.from({ length: 8 }, (_, index) => ({ id: "S" + (index + 1), route: "standard" })),
  ];
  const pools = [
    { id: "clerk", availableSeconds: 20 * 60, rateCentsPerHour: 0 },
    { id: "reviewer", availableSeconds: 19 * 60, rateCentsPerHour: 0 },
  ];
  const observed = simulateRouted(observedSpec(list, { pools }));
  assert.equal(observed.ledger.completed, 9);
  assert.deepEqual(idsOf(observed, "deferred"), ["S8"]);
  assert.equal(reviewerMinutes(observed), 19);
  assert.equal(observed.requested.order, "observed");

  const assumed = simulateRouted(spec({ pools, cases: { standard: 8, exception: 2 } }));
  assert.equal(assumed.ledger.completed, 9);
  assert.deepEqual(idsOf(assumed, "deferred"), ["case-10"]);
  assert.equal(assumed.trace[9].route, "exception");

  // Reordering the same observations changes who is deferred, not how many arrive.
  const reversed = simulateRouted(observedSpec([...list].reverse(), { pools }));
  assert.equal(reversed.ledger.arrived, 10);
  assert.deepEqual(idsOf(reversed, "deferred"), ["E1"]);
});

test("observed mode: an unknown route follows the declared disposition and is never standard", () => {
  const list = [
    { id: "A", route: "unknown" },
    { id: "B", route: "standard" },
  ];
  // Disposition hold: A stops after intake, B is reviewed for 1 minute.
  const held = simulateRouted(observedSpec(list, { missing: { disposition: "hold" } }));
  assert.equal(held.ledger.completed, 1);
  assert.equal(held.ledger.released.standard, 1);
  assert.equal(held.trace[0].route, "hold");
  assert.equal(reviewerMinutes(held), 1);
  // Disposition exception: A takes the exception arm (6 minutes), traced as missing.
  const asException = simulateRouted(observedSpec(list, { missing: { disposition: "exception" } }));
  assert.equal(asException.ledger.completed, 2);
  assert.equal(asException.ledger.released.exception, 1);
  assert.equal(asException.trace[0].route, "exception");
  assert.equal(asException.trace[0].classification, "missing");
  assert.equal(reviewerMinutes(asException), 7);
  // With no declared disposition the compiler refuses by name.
  assert.throws(() => compileRouted(observedSpec(list)), /explicit disposition/);
});

test("observed mode: the list is bounded and malformed observations are named", () => {
  const many = (count) =>
    Array.from({ length: count }, (_, index) => ({ id: "C" + index, route: "standard" }));
  assert.ok(compileRouted(observedSpec(many(MAX_OBSERVED_CASES))));
  assert.throws(() => compileRouted(observedSpec(many(MAX_OBSERVED_CASES + 1))), /bounded at 10000 cases/);
  assert.throws(
    () => compileRouted(observedSpec([{ id: "A", route: "standard" }, { id: "A", route: "exception" }])),
    /appears twice/,
  );
  assert.throws(() => compileRouted(observedSpec([{ id: "A", route: "maybe" }])), /not supported/);
  assert.throws(() => compileRouted(observedSpec([{ id: "", route: "standard" }])), /needs an id/);
  assert.throws(
    () => compileRouted(observedSpec([{ id: "A", route: "standard", colour: "red" }])),
    /not supported/,
  );
  assert.throws(
    () => compileRouted(observedSpec([{ id: "A", route: "standard" }], { order: "interleaved" })),
    /list order/,
  );
  // The requested volume must be the list: no silent resizing of the denominator.
  assert.throws(
    () => compileRouted(observedSpec([{ id: "A", route: "standard" }], { requestedUnits: 3 })),
    /do not add up/,
  );
  // An empty list is an empty cohort, a result and not a crash.
  const empty = simulateRouted(observedSpec([], { requestedUnits: 0 }));
  assert.equal(empty.ledger.emptyCohort, true);
  assert.equal(empty.ledger.basis, "observed");
});

test("observed and assumed cases stay distinct in the ledger and the trace", () => {
  const observed = simulateRouted(observedSpec(TEN_OBSERVED, { missing: { disposition: "hold" } }));
  assert.equal(observed.ledger.basis, "observed");
  assert.equal(observed.requested.basis, "observed");
  assert.deepEqual(observed.ledger.observed, {
    cases: 10, standard: 7, exception: 2, unknown: 1, sourced: 4,
  });
  assert.ok(observed.trace.every((entry) => entry.basis === "observed"));
  assert.deepEqual(observed.trace.map((entry) => entry.id), TEN_OBSERVED.map((entry) => entry.id));
  assert.equal(observed.trace[0].source, "export row 2");
  assert.equal(observed.trace[3].source, null);
  // An assumed mix never claims to be observed, and its ledger is unchanged: no
  // basis key, so a ledger recorded before observed mode keeps its digest.
  const assumed = simulateRouted(spec({ cases: { standard: 7, exception: 3 } }));
  assert.equal("basis" in assumed.ledger, false);
  assert.equal("basis" in assumed.requested, false);
  assert.equal("observed" in assumed.ledger, false);
  assert.ok(assumed.trace.every((entry) => entry.basis === "scenario" && entry.source === null));
});

test("observed mode agrees with the independent reference over generated lists", () => {
  let seed = 7_321_001;
  const next = (bound) => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return Math.floor((seed / 4294967296) * bound);
  };
  const routes = ["standard", "exception", "unknown"];
  let checked = 0;
  for (let round = 0; round < 300; round += 1) {
    const length = next(13);
    const list = Array.from({ length }, (_, index) => ({ id: "X" + index, route: routes[next(3)] }));
    const missingMode = next(2) === 0 ? "hold" : "exception";
    const reviewerSeconds = [0, 5 * 60, 19 * 60, 60 * 60][next(4)];
    const authority = GATE_STATES[next(3)];
    const placement = next(2) === 0 ? "before" : "after";
    const capacity = { clerk: 20 * 60, reviewer: reviewerSeconds };
    const result = simulateRouted(
      observedSpec(list, {
        pools: [
          { id: "clerk", availableSeconds: capacity.clerk, rateCentsPerHour: 0 },
          { id: "reviewer", availableSeconds: capacity.reviewer, rateCentsPerHour: 0 },
        ],
        missing: list.some((entry) => entry.route === "unknown") ? { disposition: missingMode } : null,
        gates: [{ id: "authorized_release", state: authority }],
        hold: { gateId: "authorized_release", placement: placement + "_exception" },
      }),
    );
    const reference = referenceEvaluate({
      classes: observedClasses(list),
      intake: { pool: "clerk", seconds: 60 },
      standard: [{ pool: "reviewer", seconds: 60 }],
      exception: [{ pool: "reviewer", seconds: 360 }],
      capacity,
      rateCentsPerHour: { clerk: 0, reviewer: 0 },
      authority: { state: authority, placement },
      release: "pass",
      missing: list.some((entry) => entry.route === "unknown") ? missingMode : null,
      priceCents: null,
      fixedCents: 0,
      variableCents: 0,
    });
    const label = JSON.stringify({ list, missingMode, reviewerSeconds, authority, placement });
    assert.deepEqual(idsOf(result, "completed"), reference.completed.map((id) => list[Number(id.slice(5)) - 1].id), label);
    assert.deepEqual(idsOf(result, "held"), reference.held.map((id) => list[Number(id.slice(5)) - 1].id), label);
    assert.deepEqual(idsOf(result, "rejected"), reference.rejected.map((id) => list[Number(id.slice(5)) - 1].id), label);
    assert.deepEqual(idsOf(result, "deferred"), reference.deferred.map((id) => list[Number(id.slice(5)) - 1].id), label);
    for (const id of ["clerk", "reviewer"]) {
      assert.equal(pool(result, id).usedSeconds, reference.spent[id], label + id);
    }
    checked += 1;
  }
  assert.equal(checked, 300);
});
