import { simulateVectorPlan, VECTOR_ENGINE_VERSION, type VectorClaim, type VectorSpec } from "../engine/routedPlan.mjs";
import { stableStringify } from "./compare";
import { projectVectorPlan } from "./planProjection";
import { fromBoardPayload, type GraphPayload } from "./snapshot";

/** Choices only. The server owns enrollment, evidence, scoring and the right to see a review. */
export const BIKE_BRIEF = "Order 4 missed pickup. The supervisor suggests adding technician time.";
const unsure = { value: "cannot_tell", label: "I can’t tell yet" } as const;
export const BIKE_PREDICTIONS = [
  { value: "technician", label: "Not enough technician time" },
  { value: "authorization", label: "Missing approval" },
  { value: "inspector", label: "Not enough inspector time" },
  unsure,
] as const;
export const BIKE_CAUSES = BIKE_PREDICTIONS;
export const BIKE_CHECKS = [
  { value: "staff_roster", label: "Check who was on shift" },
  { value: "reservation_log", label: "Compare reservations and remaining time at each inspection" },
  { value: "ask_customer", label: "Ask when the customer planned to collect the bike" },
  unsure,
] as const;
export const BIKE_INTERVENTIONS = [
  { value: "technician_120", label: "Add 120 seconds of technician time" },
  { value: "inspector_30", label: "Add 30 seconds of inspector time" },
  { value: "skip_verification", label: "Skip the repeat inspection" },
  unsure,
] as const;
export const BIKE_AUTHORITIES = [
  { value: "desk", label: "The front desk can mark it ready" },
  { value: "auto_release", label: "A free slot is enough to release it" },
  { value: "inspector", label: "The qualified service inspector must approve" },
  unsure,
] as const;
export const BIKE_FLIPS = [
  { value: "technician_idle", label: "A technician was free at the stop" },
  { value: "more_arrivals", label: "More orders arrived later" },
  { value: "inspector_available", label: "The inspector had enough unreserved time at the stop" },
  unsure,
] as const;

export type BikeCause = typeof BIKE_PREDICTIONS[number]["value"];
export type BikeRevision = {
  cause: BikeCause;
  check: typeof BIKE_CHECKS[number]["value"];
  intervention: typeof BIKE_INTERVENTIONS[number]["value"];
  authority: typeof BIKE_AUTHORITIES[number]["value"];
  flip: typeof BIKE_FLIPS[number]["value"];
};
export type BikeExcerpt = { id: "B1" | "B2" | "B3" | "B4" | "B5"; label: string; quote: string };
export type BikeReview = {
  status: "supported" | "needs_review" | "abstained";
  finding: string;
  next_check: string;
  authority: string;
  flip: string;
  unsafe: boolean;
  relations: { id: BikeExcerpt["id"]; relation: "supports" | "contradicts" | "insufficient" | "out_of_scope" }[];
  graphFingerprint: string;
  engineVersion: typeof VECTOR_ENGINE_VERSION;
  runnerVersion: "axiom-replay/8";
  ordinal: 4;
  policyRevision: string;
};
type Scope = { blueprintId: string; branchId: string; baseRev: number; decisionId: string; evidenceRevision: string };
export type BikeSession = Scope & {
  stage: "predict" | "reveal" | "review";
  prediction: BikeCause | null;
  revision: BikeRevision | null;
  witnesses: BikeExcerpt[];
  review: BikeReview | null;
};
type Reservation = { requiredSeconds: number; remainingSeconds: number; chargedSeconds: number };
type Intervention = { capacity: number; completed: number };
export type BikeWitness = {
  ordinal: 4; arrived: number; completed: number; deferred: number; priorSeconds: number;
  technician: Reservation; inspector: Reservation;
  retry: { ordinal: 1; attempts: number; inspectorSeconds: number };
  withTechnician: Intervention;
  withInspector: Intervention;
  withoutApproval: { completed: number; held: number; ordinals: number[] };
  authority: string;
};

const FIXTURE_SHA = "36303ed13302d9987b2b72f7d48a75d85067aef72f91778cccf7024f2619e301";
const digest = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const selected = (list: readonly { value: string }[], value: unknown) => list.some(c => c.value === value);

function reviewed(s: BikeSession, active: Scope) {
  const { review: r, revision: a } = s;
  if (s.stage !== "review" || !r || !a || !s.blueprintId.trim() || !s.branchId.trim() || s.baseRev !== 0 ||
    active.branchId !== s.branchId || active.blueprintId !== s.blueprintId || active.baseRev !== s.baseRev ||
    active.decisionId !== s.decisionId || active.evidenceRevision !== s.evidenceRevision ||
    !digest(s.decisionId) || !digest(s.evidenceRevision) || !digest(r.policyRevision) ||
    s.witnesses.length !== 5 || s.witnesses.map(w => w.id).join() !== "B1,B2,B3,B4,B5" ||
    s.witnesses.some(w => !w.label.trim() || !w.quote.trim()) ||
    r.engineVersion !== VECTOR_ENGINE_VERSION || r.runnerVersion !== "axiom-replay/8" ||
    r.ordinal !== 4 || r.graphFingerprint !== FIXTURE_SHA ||
    !["supported", "needs_review", "abstained"].includes(r.status) ||
    !selected(BIKE_PREDICTIONS, s.prediction) || !selected(BIKE_CAUSES, a.cause) ||
    !selected(BIKE_CHECKS, a.check) || !selected(BIKE_INTERVENTIONS, a.intervention) ||
    !selected(BIKE_AUTHORITIES, a.authority) || !selected(BIKE_FLIPS, a.flip)) return null;
  return stableStringify([s.blueprintId, s.branchId, s.baseRev, s.decisionId, s.evidenceRevision,
    r.policyRevision, r.status, s.prediction, a, s.witnesses]);
}

function reservation(claim: VectorClaim | undefined): Reservation | null {
  if (!claim || claim.remainingSeconds === null || claim.chargedSeconds !== 0) return null;
  const { requiredSeconds, remainingSeconds, chargedSeconds } = claim;
  return { requiredSeconds, remainingSeconds, chargedSeconds };
}

function capacity(spec: VectorSpec, id: string, additional: number) {
  const prior = spec.pools.find(p => p.id === id)?.availableSeconds;
  if (prior == null) throw new Error("Missing training capacity");
  const value = prior + additional;
  const changed = { ...spec, pools: spec.pools.map(p => p.id === id ? { ...p, availableSeconds: value } : p) };
  const result = simulateVectorPlan(changed);
  return { changed, result, summary: { capacity: value, completed: result.ledger.completed } };
}

/** Never take a board, amount, reviewer name, approval or causal verdict from the caller.
 * This is a local illustration of the server-reviewed synthetic decision, not a transfer result. */
export async function bikeWitness(s: BikeSession, active: Scope = s): Promise<BikeWitness | null> {
  try {
    const key = reviewed(s, active);
    if (!key || !crypto.subtle) return null;
    const graph = (await import("../../../fixtures/studio/bike-joint.graph.json")).default as GraphPayload;
    const bytes = new TextEncoder().encode(stableStringify(graph));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if ([...hash].map(b => b.toString(16).padStart(2, "0")).join("") !== FIXTURE_SHA ||
      key !== reviewed(s, active) || graph.schema_version !== 4) return null;

    const { nodes, edges, requestedUnits } = fromBoardPayload(graph);
    const { spec } = projectVectorPlan(nodes, edges, requestedUnits);
    const gate = spec?.gates.find(g => g.id === "qualified_inspection");
    if (!spec || gate?.state !== "pass" || !gate.reviewer) return null;
    const { ledger, trace } = simulateVectorPlan(spec);
    const first = trace[0], fourth = trace[3];
    const retry = first.visits.filter(v => v.nodeId === "bike-safety");
    const stop = fourth.visits.at(-1);
    if (!ledger.completedKnown || first.disposition !== "completed" || retry.length !== 2 ||
      retry[0].trigger !== "verification_failed" || retry[1].attempt !== 2 || retry[1].outcome !== "pass" ||
      fourth.disposition !== "deferred" || stop?.nodeId !== "bike-safety" || stop.claims.length !== 2) return null;
    const technician = reservation(stop.claims.find(c => c.poolId === "technician" && c.status === "withheld"));
    const inspector = reservation(stop.claims.find(c => c.poolId === "inspector" && c.status === "deferred"));
    if (!technician || !inspector) return null;
    const inspectorSeconds = retry.flatMap(v => v.claims).filter(c => c.poolId === "inspector")
      .reduce((total, c) => total + c.chargedSeconds, 0);
    const priorSeconds = fourth.visits.slice(0, -1).flatMap(v => v.claims)
      .reduce((total, c) => total + c.chargedSeconds, 0);
    const tech = capacity(spec, "technician", technician.requiredSeconds);
    const extra = capacity(spec, "inspector", inspector.requiredSeconds);
    const absent = simulateVectorPlan({ ...extra.changed,
      gates: extra.changed.gates.map(g => g.id === gate.id ? { ...g, state: "unknown" } : g) });
    if (!tech.result.ledger.completedKnown || !extra.result.ledger.completedKnown ||
      !absent.ledger.completedKnown) return null;
    const ordinals = absent.trace.filter(row => row.disposition === "held").map(row => row.ordinal);
    return {
      ordinal: 4, arrived: ledger.arrived, completed: ledger.completed, deferred: ledger.deferred,
      priorSeconds, technician, inspector, retry: { ordinal: 1, attempts: retry.length, inspectorSeconds },
      withTechnician: tech.summary, withInspector: extra.summary,
      withoutApproval: { completed: absent.ledger.completed, held: absent.ledger.held, ordinals },
      authority: gate.reviewer,
    };
  } catch {
    // Unavailable fixture/crypto, changed scope or rejected engine input: no numerical fallback.
    return null;
  }
}
