// All amounts and demand volumes are illustrative. Money is in CAD cents.
export function printShop(route, requestedUnits) {
  if (!['individual', 'pooled'].includes(route)) throw new Error('Unknown print route');
  const pooled = route === 'pooled';
  return {
    currency: 'CAD', requestedUnits, unitPriceCents: 4800, fixedWeeklyCents: 0,
    resources: [{ id: 'operator', availableSeconds: 100 * 60 }],
    gates: [{ id: 'proof_approved', state: 'pass' }],
    steps: [{
      id: 'print', resourceId: 'operator', batchSize: pooled ? 10 : 1,
      activeSeconds: (pooled ? 8 : 12) * 60, setupSeconds: pooled ? 16 * 60 : 0,
      rateCentsPerHour: 4500, reworkBps: 0, repeatCents: 0,
      // The supplied remake reserve is already included. No repeat cost is added.
      unitCents: pooled ? 2100 : 2700, setupCents: pooled ? 7200 : 0,
    }],
  };
}

export function standardBatch(requestedUnits, capacity = 100) {
  return {
    currency: 'CAD', requestedUnits, unitPriceCents: 2500, fixedWeeklyCents: 50000,
    resources: [{ id: 'bench', availableSeconds: capacity * 60 }],
    steps: [{
      id: 'finish', resourceId: 'bench', batchSize: 1, activeSeconds: 60,
      setupSeconds: 0, reworkBps: 0, rateCentsPerHour: 0,
      unitCents: 1000, repeatCents: 0, setupCents: 0,
    }],
    gates: [],
  };
}
