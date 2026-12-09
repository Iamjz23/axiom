import assert from "node:assert/strict";
import test from "node:test";
import { ROUTED_ENGINE_VERSION, compileRouted, simulateRouted } from "../../src/engine/routed.mjs";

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
  assert.equal(paid.ledger.revenueCents, 1000);
  assert.equal(paid.ledger.contributionCents, 1000);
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
  assert.equal(result.ledger.revenueCents, 1000);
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
    result.ledger.completed + result.ledger.held + result.ledger.deferred,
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
