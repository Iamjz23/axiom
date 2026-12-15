import type { RoutedPool, RoutedPoolResult, RoutedDisposition } from "./routed.mjs";
export const PLAN_ENGINE_VERSION: "routed-week/2";
export const PLAN_LIMITS: Readonly<{cases:10000;stages:64;visits:250000}>;
export type PlanRoute = "standard" | "exception" | "unknown";
export type PlanCase = {id:string;first:PlanRoute;second:PlanRoute};
export type PlanWork = {id:string;via:string;poolId:string;seconds:number};
export type PlanArm = {steps:PlanWork[];exit:string};
export type PlanDecision = {
  id:string; missing:"hold"|"exception";
  hold:{gateId:string;placement:"before_exception"|"after_exception"}|null;
  arms:{standard:PlanArm;exception:PlanArm};
};
export type PlanGate = {id:string;state:"pass"|"fail"|"unknown";reviewer:string|null};
export type PlanSpec = {
  engineVersion:typeof PLAN_ENGINE_VERSION;currency:"CAD"|"USD";requestedUnits:number;
  unitPriceCents:number|null;fixedWeeklyCents:number|null;variableCentsPerUnit:number|null;
  demandId:string;outcomeId:string;prefix:PlanWork[];firstVia:string;
  decisions:[PlanDecision,PlanDecision];gates:PlanGate[];
  basis:"scenario"|"observed";cases:PlanCase[];pools:RoutedPool[];
};
export type PlanAttempt = {
  nodeId:string;poolId:string;requiredSeconds:number;remainingSeconds:number|null;chargedSeconds:number;
  status:"charged"|"deferred"|"capacity_unknown";
};
export type PlanTrace = PlanCase & {
  ordinal:number;basis:PlanSpec["basis"];disposition:RoutedDisposition;
  nodeIds:string[];edgeIds:string[];attempts:PlanAttempt[];
  gateId:string|null;reviewer:string|null;stopNodeId:string|null;reason:string|null;
};
type Status = "pass"|"blocked"|"unknown";
export type PlanResult = {
  engineVersion:typeof PLAN_ENGINE_VERSION;currency:PlanSpec["currency"];
  requested:{units:number;pools:RoutedPoolResult[];status:Status};
  feasible:{units:number;status:Status};
  ledger:{
    arrived:number;completed:number;held:number;rejected:number;deferred:number;capacityUnknown:number;
    completedKnown:boolean;completedBounds:{min:number;max:number};pools:RoutedPoolResult[];
    billedUnits:number;revenueCents:string|null;contributionCents:string|null;labourCents:string|null;
  };
  trace:PlanTrace[];
};
export function validatePlan(spec:PlanSpec):void;
export function simulatePlan(spec:PlanSpec):PlanResult;
export const VECTOR_ENGINE_VERSION: "routed-week/3";
export type ExtraResource = {resourceId:string;activeSeconds:number;rateCentsPerHour:number|null};
export type RetryEvent = {
  ordinal:number;caseId:string;trigger:"verification_failed";secondOutcome:"pass"|"fail"|"unknown";
};
export type VectorWork = PlanWork & {extraResources?:ExtraResource[];retryEvents?:RetryEvent[]};
type VectorArm = {steps:VectorWork[];exit:string};
export type VectorDecision = Omit<PlanDecision,"arms"> & {arms:{standard:VectorArm;exception:VectorArm}};
export type VectorSpec = Omit<PlanSpec,"engineVersion"|"prefix"|"decisions"> & {
  engineVersion:typeof VECTOR_ENGINE_VERSION;prefix:VectorWork[];decisions:[VectorDecision,VectorDecision];
};
export type VectorClaim = Omit<PlanAttempt,"status"> & {status:PlanAttempt["status"]|"withheld"};
export type VectorVisit = {
  nodeId:string;edgeId:string|null;attempt:1|2;trigger:"verification_failed"|null;
  outcome:"pass"|"fail"|"unknown"|null;claims:VectorClaim[];
};
export type VectorTrace = Omit<PlanTrace,"attempts"> & {
  visits:VectorVisit[];attempts:VectorClaim[];retryStop:"exhausted"|"unconfirmed"|null;
};
export type VectorResult = Omit<PlanResult,"engineVersion"|"trace"|"ledger"> & {
  engineVersion:typeof VECTOR_ENGINE_VERSION;
  ledger:PlanResult["ledger"] & {retryAttempts:number;retryExhausted:number;retryUnconfirmed:number};
  trace:VectorTrace[];
};
export function validateVectorPlan(spec:VectorSpec):void;
export function simulateVectorPlan(spec:VectorSpec):VectorResult;
