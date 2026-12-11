// Deterministic reference module. Works in the browser or Node with no dependencies.
export const ENGINE_VERSION = 'serial-week/1';
const BPS = 10000n;
const COST_SCALE = 3600n * BPS;
const MAX_UNITS = 10000;

function check(test, message) {
  if (!test) throw new Error(message);
}

function checkInt(value, name, max = Number.MAX_SAFE_INTEGER, nullable = false) {
  if (nullable && value === null) return;
  check(Number.isSafeInteger(value) && value >= 0 && value <= max, 'Invalid ' + name);
}

function checkIds(items, name) {
  check(Array.isArray(items) && items.length <= 40, 'Invalid ' + name);
  const ids = new Set();
  for (const item of items) {
    check(item && typeof item.id === 'string' && item.id.length > 0 && !ids.has(item.id),
      'Missing or duplicate ' + name + ' id');
    ids.add(item.id);
  }
  return ids;
}

// The graph editor calls this for the operational trunk. Evidence and design links
// are validated by the editor's separate relation schema. They never carry work.
export function compileSerialPath(nodes, edges) {
  checkIds(nodes, 'nodes');
  const active = nodes.filter(n => ['demand', 'process', 'economics'].includes(n.kind));
  const sources = active.filter(n => n.kind === 'demand');
  const sinks = active.filter(n => n.kind === 'economics');
  check(sources.length === 1 && sinks.length === 1, 'Require one demand and one economics node');
  const kinds = new Map(active.map(n => [n.id, n.kind]));
  const next = new Map();
  const previous = new Set();
  for (const e of edges.filter(e => e.relation === 'flows_to')) {
    check(['demand', 'process'].includes(kinds.get(e.source)) &&
      ['process', 'economics'].includes(kinds.get(e.target)) &&
      e.sourceHandle === 'volume_out' && e.targetHandle === 'volume_in',
      'Incompatible flow edge ' + e.source + ' to ' + e.target);
    check(!next.has(e.source) && !previous.has(e.target), 'Split, merge or duplicate flow edge');
    next.set(e.source, e.target);
    previous.add(e.target);
  }
  const visited = new Set();
  const stepIds = [];
  let id = sources[0].id;
  while (id !== undefined) {
    check(!visited.has(id), 'Cycle at ' + id);
    visited.add(id);
    if (kinds.get(id) === 'process') stepIds.push(id);
    id = next.get(id);
  }
  check(visited.has(sinks[0].id) && visited.size === active.length && stepIds.length > 0,
    'Incomplete serial path or disconnected cycle');
  return stepIds;
}

function validate(s) {
  checkInt(s.requestedUnits, 'requestedUnits', MAX_UNITS);
  check(['CAD', 'USD'].includes(s.currency), 'Select CAD or USD for this two-decimal model');
  checkInt(s.unitPriceCents, 'unitPriceCents', undefined, true);
  if (s.variableCentsPerUnit !== undefined) {
    checkInt(s.variableCentsPerUnit, 'variableCentsPerUnit', undefined, true);
  }
  checkInt(s.fixedWeeklyCents, 'fixedWeeklyCents', undefined, true);
  const resources = checkIds(s.resources, 'resources');
  for (const r of s.resources) checkInt(r.availableSeconds, 'availableSeconds', 1e9, true);
  checkIds(s.steps, 'steps');
  check(s.steps.length > 0, 'Require at least one process step');
  for (const step of s.steps) {
    check(resources.has(step.resourceId), 'Unknown resource for ' + step.id);
    checkInt(step.batchSize, 'batchSize', MAX_UNITS);
    check(step.batchSize > 0, 'batchSize must exceed zero');
    for (const key of ['activeSeconds', 'setupSeconds']) checkInt(step[key], key, 1e7, true);
    checkInt(step.reworkBps, 'reworkBps', 10000, true);
    for (const key of ['rateCentsPerHour', 'unitCents', 'repeatCents', 'setupCents'])
      checkInt(step[key], key, undefined, true);
  }
  checkIds(s.gates, 'gates');
  for (const g of s.gates) check(['pass', 'fail', 'unknown'].includes(g.state), 'Invalid gate');
}

// Integer numerator / denominator, rounded to nearest cent, ties away from zero.
function roundRatio(n, d) {
  const sign = n < 0n ? -1n : 1n;
  const positive = n * sign;
  return (sign * ((2n * positive + d) / (2n * d))).toString();
}

function stepAt(step, units) {
  if (units === 0) return { ticks: 0n, timeKnown: true, cost: 0n, costKnown: true };
  const q = BigInt(units);
  const batches = BigInt(Math.ceil(units / step.batchSize));
  const repeats = q * BigInt(step.reworkBps ?? 0);
  const active = BigInt(step.activeSeconds ?? 0);
  const ticks = batches * BigInt(step.setupSeconds ?? 0) * BPS + active * (q * BPS + repeats);
  const timeKnown = step.setupSeconds !== null && step.activeSeconds !== null &&
    (step.activeSeconds === 0 || step.reworkBps !== null);
  const repeatKnown = step.repeatCents === 0 || step.reworkBps === 0 ||
    (step.repeatCents !== null && step.reworkBps !== null);
  const laborKnown = step.rateCentsPerHour === 0 || (timeKnown && ticks === 0n) ||
    (timeKnown && step.rateCentsPerHour !== null);
  const costKnown = laborKnown && repeatKnown && step.unitCents !== null && step.setupCents !== null;
  const cost = ticks * BigInt(step.rateCentsPerHour ?? 0) +
    (q * BigInt(step.unitCents ?? 0) + batches * BigInt(step.setupCents ?? 0)) * COST_SCALE +
    repeats * BigInt(step.repeatCents ?? 0) * 3600n;
  return { ticks, timeKnown, cost, costKnown };
}

function evaluate(s, units) {
  const poolLoads = new Map(s.resources.map(r => [r.id, { ticks: 0n, timeKnown: true }]));
  let cost = BigInt(s.fixedWeeklyCents ?? 0) * COST_SCALE;
  let costKnown = s.fixedWeeklyCents !== null;
  // Per-unit variable cost: a supplier charge, a carrier fee, a refund allowance
  // and acquisition spend are not labour, so they are charged per served unit
  // rather than folded into a step's seconds. Absent means "not modeled"; an
  // explicit null means the operator says it is unknown, which makes cost unknown.
  if (s.variableCentsPerUnit === null) costKnown = false;
  else if (typeof s.variableCentsPerUnit === "number") {
    cost += BigInt(s.variableCentsPerUnit) * BigInt(units) * COST_SCALE;
  }
  for (const step of s.steps) {
    const line = stepAt(step, units);
    const pool = poolLoads.get(step.resourceId);
    pool.ticks += line.ticks;
    pool.timeKnown &&= line.timeKnown;
    cost += line.cost;
    costKnown &&= line.costKnown;
  }
  const pools = s.resources.map(r => {
    const load = poolLoads.get(r.id);
    const over = r.availableSeconds !== null && load.ticks > BigInt(r.availableSeconds) * BPS;
    let state = 'pass';
    if (over) state = 'blocked';
    else if (!load.timeKnown || (r.availableSeconds === null && load.ticks > 0n)) state = 'unknown';
    return {
      id: r.id, state, availableSeconds: r.availableSeconds,
      // Exact load as a string in 1/10000-second ticks. Null means incomplete.
      usedTicks: load.timeKnown ? load.ticks.toString() : null,
      minimumTicks: load.ticks.toString(),
    };
  });
  const failedGates = units ? s.gates.filter(g => g.state === 'fail').map(g => g.id) : [];
  const unknownGates = units ? s.gates.filter(g => g.state === 'unknown').map(g => g.id) : [];
  let status = 'pass';
  if (failedGates.length || pools.some(p => p.state === 'blocked')) status = 'blocked';
  else if (unknownGates.length || pools.some(p => p.state === 'unknown')) status = 'unknown';
  const revenue = units === 0 ? 0n :
    s.unitPriceCents === null ? null : BigInt(s.unitPriceCents) * BigInt(units) * COST_SCALE;
  const profit = costKnown && revenue !== null ? revenue - cost : null;
  return {
    units, status, pools, failedGates, unknownGates,
    revenueCents: revenue === null ? null : roundRatio(revenue, COST_SCALE),
    costCents: costKnown ? roundRatio(cost, COST_SCALE) : null,
    profitCents: profit === null ? null : roundRatio(profit, COST_SCALE),
    unitCostCents: costKnown && units > 0 ? roundRatio(cost, COST_SCALE * BigInt(units)) : null,
    coversCosts: profit === null ? null : profit >= 0n,
  };
}

export function simulate(s) {
  validate(s);
  const requested = evaluate(s, s.requestedUnits);
  const result = { engineVersion: ENGINE_VERSION, currency: s.currency, requested, feasible: null };
  if (requested.status === 'pass') return { ...result, feasible: requested };
  if (requested.failedGates.length) return { ...result, feasible: evaluate(s, 0) };
  // Distinguish unknown from impossible even when one known pool is overloaded.
  // If one unit is unknown, it is unsound to guess the feasible boundary.
  let low = 0;
  let high = s.requestedUnits;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const state = evaluate(s, mid).status;
    if (state === 'unknown') return result;
    if (state === 'pass') low = mid;
    else high = mid - 1;
  }
  return { ...result, feasible: evaluate(s, low) };
}

// Does the first nonempty, feasible, cost-covering quantity occur in [1,limit]?
// The scan handles upward cost jumps at new batches. Schedule outside pointermove.
export function firstBreakEven(s, limit = s.requestedUnits) {
  validate(s);
  checkInt(limit, 'break-even horizon', MAX_UNITS);
  for (let q = 1; q <= limit; q++) {
    const r = evaluate(s, q);
    if (r.status === 'blocked') break;
    if (r.status === 'unknown' || r.coversCosts === null) return { state: 'unknown', units: null };
    if (r.coversCosts) return { state: 'found', units: q };
  }
  return { state: 'none_in_range', units: null };
}
