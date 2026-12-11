// Synthetic subset of a quote desk. No selling price is known for a quote.
import { simulate } from './simulate.mjs'

export function quoteDesk(checkSeconds, supplierMinutes) {
  function step(id, resourceId, activeSeconds) {
    return {
      id, resourceId, activeSeconds, batchSize: 1, setupSeconds: 0,
      reworkBps: 0, rateCentsPerHour: null, unitCents: null,
      repeatCents: 0, setupCents: 0,
    }
  }
  return {
    currency: 'CAD', requestedUnits: 24, unitPriceCents: null, fixedWeeklyCents: null,
    resources: [
      { id: 'operator', availableSeconds: 120 * 60 },
      { id: 'supplier-follow-up', availableSeconds: supplierMinutes * 60 },
    ],
    gates: [{ id: 'authorized-reviewer', state: 'pass' }],
    steps: [step('check', 'operator', checkSeconds), step('availability', 'supplier-follow-up', 240)],
  }
}

export function compareDesk(supplierMinutes) {
  // 2.25 minutes = 1 routine minute + 25% × 5 escalation minutes.
  return [360, 270, 135].map(seconds => simulate(quoteDesk(seconds, supplierMinutes)))
}
