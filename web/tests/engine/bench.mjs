import { performance } from 'node:perf_hooks';
import { printShop } from '../../src/engine/fixtures.mjs';
import { simulate } from '../../src/engine/simulate.mjs';

// Timing covers two branch calculations per edit. The browser paint gate is separate.
function build(label) {
  const s = printShop('individual', 10);
  s.resources = Array.from({ length: 4 }, (_, i) =>
    ({ id: 'r' + i, availableSeconds: 4500 + 300 * i }));
  const step = s.steps[0];
  s.steps = Array.from({ length: 30 }, (_, i) => ({
    ...step, id: label + i, resourceId: 'r' + (i % 4), activeSeconds: 30 + i,
    setupSeconds: 75, batchSize: 8, unitCents: i, reworkBps: 100,
  }));
  return s;
}

const baseline = build('b');
const changed = build('a');
changed.steps[0].activeSeconds = 10;
const samples = [];
for (let i = 0; i < 1100; i++) {
  baseline.requestedUnits = changed.requestedUnits = 10 + (i % 191);
  const start = performance.now();
  simulate(baseline);
  simulate(changed);
  if (i >= 100) samples.push(performance.now() - start);
}
samples.sort((a, b) => a - b);
function percentile(p) {
  return samples[Math.ceil(p * samples.length) - 1].toFixed(3);
}
console.log('Two branches × 30 steps, 4 shared pools each, ' + samples.length + ' measured edits');
console.log('Node ' + process.version + ', p50 ' + percentile(0.50) + ' ms, p95 ' +
  percentile(0.95) + ' ms, p99 ' + percentile(0.99) + ' ms');
