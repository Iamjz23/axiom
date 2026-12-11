import test from 'node:test'
import assert from 'node:assert/strict'
import { compareDesk } from '../../src/engine/quote-desk.mjs'

test('supplier load decides whether a faster check can produce more quotes', () => {
  for (const [minutes, expected] of [[75,[18,18,18]], [83,[20,20,20]], [84,[20,21,21]], [120,[20,24,24]]]) {
    const outcomes = compareDesk(minutes)
    assert.deepEqual(outcomes.map(r => r.feasible.units), expected)
    assert.ok(outcomes.every(r => r.feasible.profitCents === null))
  }
})

test('84 minutes is the first whole-minute budget at which either redesign serves more', () => {
  for (let minutes = 0; minutes < 84; minutes++) {
    const counts = compareDesk(minutes).map(r => r.feasible.units)
    assert.equal(counts[1], counts[0])
    assert.equal(counts[2], counts[0])
  }
})
