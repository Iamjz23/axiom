import test from 'node:test';
import assert from 'node:assert/strict';
import { simulate, firstBreakEven, compileSerialPath } from '../../src/engine/simulate.mjs';
import { printShop, standardBatch } from '../../src/engine/fixtures.mjs';

const minutes = result => Number(result.pools[0].usedTicks) / 600000;
const flow = (a, b) => ({
  source: a, target: b, relation: 'flows_to', sourceHandle: 'volume_out', targetHandle: 'volume_in',
});
const trunk = [
  { id: 'd', kind: 'demand' }, { id: 'p', kind: 'process' }, { id: 'e', kind: 'economics' },
];

test('the V2.1 single-fixed-cost examples survive the projection', () => {
  for (const [q, profitCents] of [[33, '-500'], [34, '1000'], [50, '25000']]) {
    const s = standardBatch(q);
    assert.equal(simulate(s).feasible.profitCents, profitCents);
  }
  assert.equal(simulate(standardBatch(50)).feasible.unitCostCents, '2000');
  assert.deepEqual(firstBreakEven(standardBatch(50)), { state: 'found', units: 34 });
});

test('a positive requested margin does not imply feasibility or break-even', () => {
  const s = standardBatch(50, 30);
  const { requested, feasible } = simulate(s);
  assert.equal(requested.status, 'blocked');
  assert.equal(requested.profitCents, '25000');
  assert.equal(feasible.units, 30);
  assert.equal(feasible.profitCents, '-5000');
  assert.equal(firstBreakEven(s, 50).state, 'none_in_range');
});

test('the same six paid orders can go down two feasible routes', () => {
  const a = simulate(printShop('individual', 6)).feasible;
  const b = simulate(printShop('pooled', 6)).feasible;
  assert.deepEqual([minutes(a), a.profitCents], [72, '7200']);
  assert.deepEqual([minutes(b), b.profitCents], [64, '4200']);
});

test('at ten, individual saturates at eight and the pool serves all ten', () => {
  const a = simulate(printShop('individual', 10));
  const b = simulate(printShop('pooled', 10));
  assert.deepEqual([a.requested.status, minutes(a.requested)], ['blocked', 120]);
  assert.deepEqual([a.feasible.units, minutes(a.feasible), a.feasible.profitCents], [8, 96, '9600']);
  assert.deepEqual([b.feasible.units, minutes(b.feasible), b.feasible.profitCents], [10, 96, '12600']);
  assert.deepEqual(firstBreakEven(printShop('pooled', 10)), { state: 'found', units: 4 });
});

test('unfilled cohort, equality at cap and a new batch obey boundary conditions', () => {
  const b = printShop('pooled', 11);
  const r = simulate(b);
  assert.equal(minutes(r.requested), 120);
  assert.equal(r.requested.profitCents, '6300');
  assert.equal(r.feasible.units, 10);
  b.resources[0].availableSeconds = 120 * 60;
  assert.equal(simulate(b).feasible.units, 11);
  assert.equal(simulate(printShop('pooled', 0)).feasible.costCents, '0');
  assert.equal(simulate(standardBatch(0)).feasible.profitCents, '-50000');
  assert.equal(simulate(standardBatch(0)).feasible.unitCostCents, null);
});

test('several operations drawing from one human share a clock', () => {
  const s = printShop('individual', 10);
  s.steps = ['intake', 'review'].map(id =>
    ({ ...s.steps[0], id, activeSeconds: 6 * 60, unitCents: 0 }));
  assert.equal(simulate(s).requested.status, 'blocked');
  assert.equal(simulate(s).feasible.units, 8);
});

test('review and failure costs follow an AI swap', () => {
  const s = printShop('individual', 8);
  s.resources.push({ id: 'model', availableSeconds: 3600 });
  const [human] = s.steps;
  s.steps = [
    { ...human, id: 'generation', resourceId: 'model', rateCentsPerHour: 0,
      activeSeconds: 30, unitCents: 25, reworkBps: 2500, repeatCents: 25 },
    { ...human, id: 'review', activeSeconds: 60, unitCents: 0, reworkBps: 2500 },
  ];
  const r = simulate(s).feasible;
  // Ten expected machine passes cost CAD 2.50. Ten reviewer minutes cost CAD 7.50.
  assert.equal(r.costCents, '1000');
  assert.equal(minutes(r), 10);
  assert.equal(r.pools[1].usedTicks, '3000000');
});

test('a failed sign-off, a missing approval, and an equality cap have different states', () => {
  const s = printShop('individual', 6);
  s.gates[0].state = 'unknown';
  assert.equal(simulate(s).feasible, null);
  assert.equal(simulate(s).requested.status, 'unknown');
  s.gates[0].state = 'fail';
  assert.equal(simulate(s).feasible.units, 0);
  s.gates[0].state = 'pass';
  s.resources[0].availableSeconds = 72 * 60;
  assert.equal(simulate(s).requested.status, 'pass');
  s.resources[0].availableSeconds = 0;
  assert.equal(simulate(s).feasible.units, 0);
});

test('an unknown price permits throughput but suppresses monetary conclusions', () => {
  const s = printShop('pooled', 10);
  s.unitPriceCents = null;
  assert.equal(simulate(s).feasible.units, 10);
  assert.equal(simulate(s).feasible.profitCents, null);
  assert.equal(firstBreakEven(s).state, 'unknown');
});

test('unknown time gives an incomplete load and a demonstrably excessive lower bound still blocks', () => {
  const s = printShop('individual', 10);
  s.steps[0].setupSeconds = null;
  let r = simulate(s);
  assert.equal(r.requested.status, 'blocked');
  assert.equal(r.requested.pools[0].usedTicks, null);
  assert.equal(r.requested.pools[0].minimumTicks, '72000000');
  assert.equal(r.feasible, null);
  s.requestedUnits = 6;
  r = simulate(s);
  assert.equal(r.requested.status, 'unknown');
});

test('sub-cent losses stay losses in the break-even predicate', () => {
  const s = standardBatch(1);
  Object.assign(s, { unitPriceCents: 0, fixedWeeklyCents: 0 });
  Object.assign(s.steps[0], { activeSeconds: 1, rateCentsPerHour: 1, unitCents: 0 });
  const r = simulate(s).feasible;
  assert.equal(r.profitCents, '0');
  assert.equal(r.coversCosts, false);
  assert.equal(firstBreakEven(s).state, 'none_in_range');
  s.steps[0].rateCentsPerHour = 1800;
  assert.equal(simulate(s).feasible.profitCents, '-1');
});

test('a horizon is not a proof of infinite break-even', () => {
  const s = standardBatch(10);
  assert.equal(firstBreakEven(s, 10).state, 'none_in_range');
  s.unitPriceCents = 1000;
  assert.equal(firstBreakEven(s, 100).state, 'none_in_range');
});

test('a fork is independent and a calculation never mutates its inputs', () => {
  const base = printShop('individual', 6);
  const before = JSON.stringify(base);
  const fork = structuredClone(base);
  fork.requestedUnits = 10;
  simulate(fork);
  assert.equal(JSON.stringify(base), before);
  assert.equal(simulate(base).feasible.profitCents, '7200');
});

test('only connected, serial, typed volume wires carry quantities', () => {
  assert.deepEqual(compileSerialPath(trunk, [flow('d', 'p'), flow('p', 'e'),
    { source: 'p', target: 'p', relation: 'relates_to' }]), ['p']);
  assert.throws(() => compileSerialPath(trunk, [flow('d', 'p'), flow('p', 'p')]));
  assert.throws(() => compileSerialPath(trunk, [flow('d', 'p'), flow('d', 'e')]));
  assert.throws(() => compileSerialPath(trunk, [flow('d', 'e')]));
  assert.throws(() => compileSerialPath(trunk, [flow('d', 'p'), { ...flow('p', 'e'), sourceHandle: 'cash' }]));
  const extra = [...trunk, { id: 'loop', kind: 'process' }];
  assert.throws(() => compileSerialPath(extra, [flow('d', 'p'), flow('p', 'e'), flow('loop', 'loop')]));
});

test('structural errors reject a computation before a value reaches the canvas', () => {
  for (const value of [-1, 1.5, Infinity, NaN, 10001]) {
    assert.throws(() => simulate(standardBatch(value)));
  }
  const s = standardBatch(10);
  s.steps[0].batchSize = 0;
  assert.throws(() => simulate(s));
  s.steps[0].batchSize = 1;
  s.steps[0].resourceId = 'ghost';
  assert.throws(() => simulate(s));
  assert.throws(() => printShop('unknown', 10));
});

test("a per-unit variable cost is charged on every served unit", () => {
  // One free step: the engine needs a route, and this test is about the charge.
  const freeStep = {
    id: "free",
    resourceId: "pool",
    activeSeconds: 0,
    setupSeconds: 0,
    batchSize: 1,
    reworkBps: 0,
    rateCentsPerHour: 0,
    unitCents: 0,
    setupCents: 0,
    repeatCents: 0,
  };
  const base = {
    currency: "CAD",
    requestedUnits: 4,
    unitPriceCents: 4200,
    fixedWeeklyCents: 0,
    resources: [{ id: "pool", availableSeconds: 100000 }],
    gates: [],
    steps: [freeStep],
  };
  const without = simulate(base);
  const withCharge = simulate({ ...base, variableCentsPerUnit: 2900 });
  assert.equal(without.requested.profitCents, "16800");
  assert.equal(withCharge.requested.profitCents, "5200");
  assert.equal(withCharge.requested.costCents, "11600");
  // A charge above the price loses money at every volume, not just at scale.
  assert.equal(
    simulate({ ...base, requestedUnits: 8, variableCentsPerUnit: 4500 }).requested.coversCosts,
    false,
  );
  // An explicit null means unknown, not zero.
  assert.equal(simulate({ ...base, variableCentsPerUnit: null }).requested.profitCents, null);
});
