import type { Scenario } from './simulate.mjs';
export function printShop(route: 'individual' | 'pooled', requestedUnits: number): Scenario;
export function standardBatch(requestedUnits: number, capacity?: number): Scenario;
