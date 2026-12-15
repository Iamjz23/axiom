import type { WalkSnapshot } from "../api/export";
import type { RoutedDisposition } from "../engine/routed.mjs";
import type { PlanTrace, VectorClaim, VectorTrace } from "../engine/routedPlan.mjs";
import { formatCentsExact } from "./format";
import { projectPlanWalk, type PlanSide as Side, type PlanWalk as Walk } from "./planComparison";
import { hudTelemetry } from "./telemetry";

type Row = PlanTrace | VectorTrace;
const fmt = new Intl.NumberFormat("en-CA");
const count = (n: number) => fmt.format(n);
const seconds = (n: number | null) => n === null ? "Unknown" : count(n) + " s";
const invalid = () => new Error("Check the approved plan and comparison scope.");

// The renderer receives only numeric text, ordinal references and a closed
// vocabulary. No graph ID, reviewer, engine reason, or user prose is a label.
function pool(walk: Walk, id: string) {
  const name = walk.poolNames[id];
  if (typeof name !== "string" ||
      !/^(?:Pool [1-9]\d{0,2}|Clerk|Reviewer|Signer|Translator)$/.test(name)) throw invalid();
  return name;
}

function project(side: Side, walk: Walk) {
  const { result, spec } = side;
  const { ledger } = result;
  const arrivals = new Map<string, number>();
  const uncertainArrivals = new Set<string>();
  // A known classification is not a visit. The two decisions lie on every
  // complete path. A capacity stop upstream leaves later reach unresolved.
  for (const { id } of spec.decisions) {
    let reached = 0;
    for (const row of result.trace) {
      if (row.nodeIds.includes(id)) reached++;
      else if (row.disposition === "capacity_unknown") uncertainArrivals.add(id);
    }
    arrivals.set(id, reached);
  }
  const reach = { arrivals, uncertainArrivals, volumes: new Map<string, number>(), issues: [] };
  const view = spec.engineVersion === "routed-week/3" && result.engineVersion === spec.engineVersion
    ? { atomic: { ...reach, spec, result } }
    : spec.engineVersion === "routed-week/2" && result.engineVersion === spec.engineVersion
      ? { sequential: { ...reach, spec, result } } : null;
  if (!view) throw invalid();
  const hud = hudTelemetry({ ...view, routed: null, routedRun: null, projection: { scenario: null, result: null } });
  const peak = hud.bottleneck;
  if (!peak) throw invalid();
  const name = pool(walk, peak.id);
  const stats = [
    { label: "Completed / held", value: hud.flow.served + " / " + hud.flow.held },
    { label: "Peak planned load", value: peak.load },
    ...hud.outcomes.map(({ label, value }) => ({ label, value })),
  ];
  function reached(id: string) {
    const n = arrivals.get(id)!;
    return uncertainArrivals.has(id) && !n ? "Reach unknown"
      : (uncertainArrivals.has(id) ? ">=" : "") + count(n) + " reached";
  }
  const map = {
    kind: "plan" as const, source: spec.basis === "observed" ? "Ordered" : "Scenario", count: count(ledger.arrived),
    first: reached(spec.decisions[0].id), second: reached(spec.decisions[1].id),
    served: hud.flow.served, held: hud.flow.held + " held", peak: name, pressure: peak.load,
  };
  return { stats, map, peak };
}

const state = {
  charged: "Charged", deferred: "Short", capacity_unknown: "Unknown", withheld: "Withheld",
};
const disposition: Record<RoutedDisposition, string> = {
  completed: "completed", held: "held", rejected: "rejected", deferred: "deferred", capacity_unknown: "unresolved",
};

function witness(walk: Walk) {
  const { result, spec } = walk.current;
  const rows: Row[] = result.trace;
  // Show the first true stop. If all cases complete, prefer the case
  // recovered from a stop in the baseline, then an actual retry/joint step.
  const recovered = walk.changes.find(c => c.after === "completed");
  const row = rows.find(r => r.disposition !== "completed")
    ?? (recovered && rows[recovered.ordinal - 1])
    ?? rows.find(r => "visits" in r && r.visits.some(v => v.attempt === 2))
    ?? rows.find(r => "visits" in r && r.visits.some(v => v.claims.length > 1))
    ?? rows[0];
  if (!row) return { title: "No arrivals", detail: "No case to trace", claims: [],
    message: "No demand was modeled this week. Test an actual case mix before judging capacity." };

  const status = row.disposition;
  const total = row.attempts.reduce((sum, a) => a.chargedSeconds + sum, 0);
  const reason = row.gateId ? status === "rejected" ? "Authority refused" : "Authority not confirmed"
    : status === "held" && !("retryStop" in row && row.retryStop) ? "Classification missing" : null;
  const visits = "visits" in row ? row.visits : [];
  const visit = status === "completed" ?
    visits.find(v => v.attempt === 2) ?? visits.find(v => v.claims.length > 1) ?? visits.filter(v => v.claims.length).at(-1)
    : visits.at(-1);
  const last = row.attempts.at(-1);
  const claims: VectorClaim[] = reason ? [] : visit?.claims ?? (last ? [last] : []);
  const node = reason ? row.stopNodeId : visit?.nodeId ?? last?.nodeId;
  const index = node ? row.nodeIds.indexOf(node) : -1;
  const at = (id: string) => row.nodeIds.includes(id) && row.nodeIds.indexOf(id) <= index;
  const stage = node === spec.outcomeId ? "Outcome" : at(spec.decisions[1].id) ? "Decision 2"
    : at(spec.decisions[0].id) ? "Decision 1" : "Intake";
  const attempt = visit?.attempt !== 2 ? "Attempt 1" : "Attempt 2 / " +
    (visit.outcome === "pass" ? "Retry passed" : visit.outcome === "fail" ? "Retry exhausted" :
      visit.outcome === "unknown" ? "Retry unconfirmed" : status === "deferred" ? "Retry deferred" : "Retry unresolved");
  const label = stage + " / " + (reason ?? attempt);
  const totalWork = seconds(total) + (status === "completed" ? " total work" : " kept");
  const pools = new Map(result.ledger.pools.map(p => [p.id, p]));
  const retry = visit?.attempt === 2;
  const note = status === "capacity_unknown"
    ? "Unconfirmed work: no debit is established for this attempt. Verify capacity before counting a completion."
    : retry ? "The first verification failed. Only one repeat is allowed; both attempts retain their actual charges."
    : claims.length > 1 ? status === "deferred"
      ? "No partial charge: one short pool blocks this entire step. Earlier work stays charged."
      : "The pools work together. Their charges add resource use, not elapsed time."
    : status === "deferred" ? "This step did not fit. Earlier work stays charged."
      : "The table shows one operation. Total work counts all charged steps on this case.";
  return { title: "Case #" + row.ordinal + " / " + disposition[status], detail: label + " / " + totalWork,
    message: row.gateId ? "No authority to proceed. Earlier work remains charged. Check the sign-off rule with its owner."
      : reason ? "No work was inferred after this stop. Check the missing classification before routing the case." : note,
    claims: claims.map(c => {
      const p = pools.get(c.poolId);
      if (!p) throw invalid();
      return { pool: pool(walk, c.poolId), need: seconds(c.requiredSeconds), left: seconds(c.remainingSeconds),
        charged: seconds(c.chargedSeconds), state: state[c.status], plan: seconds(p.demandSeconds),
        capacity: seconds(p.availableSeconds), used: seconds(p.usedSeconds) };
    }),
  };
}

function headline(walk: Walk, served: string) {
  if (!walk.before) return walk.comparison === "stale" ? "The earlier revision is stale. No change is claimed."
    : "Unpaired model. " + served + " of " + count(walk.current.result.ledger.arrived) + " cases complete. No baseline is available.";
  if (walk.deltaCompleted === null) return "Capacity is unresolved. No exact change in completion count is claimed.";
  const gained = walk.changes.filter(c => c.after === "completed");
  const lost = walk.changes.filter(c => c.before === "completed");
  const one = (list: Walk["changes"]) => list.length === 1 ? " (#" + list[0].ordinal + ")" : "";
  const old = new Map(walk.before.result.ledger.pools.map(p => [p.id, p.availableSeconds]));
  const changed = walk.current.result.ledger.pools.filter(p => old.get(p.id) !== p.availableSeconds);
  const capacity = changed.length === 1 ? pool(walk, changed[0].id) + " capacity: " +
    seconds(old.get(changed[0].id)!) + " to " + seconds(changed[0].availableSeconds) + ". " : "";
  return capacity + "Same ordered cases: " + count(walk.before.result.ledger.completed) + " to " + served + " completed. " +
    count(gained.length) + " gained" + one(gained) + ", " + count(lost.length) + " lost" + one(lost) + ".";
}

function assignments({ spec }: Side) {
  const n = { standard: 0, first: 0, second: 0, both: 0, unknown: 0 };
  for (const { first, second } of spec.cases) {
    if (first === "unknown" || second === "unknown") n.unknown++;
    else if (first === "exception" && second === "exception") n.both++;
    else if (first === "exception") n.first++;
    else if (second === "exception") n.second++;
    else n.standard++;
  }
  return "Assigned: " + count(n.standard) + " standard twice. Exceptions: " + count(n.first) + " first only, " +
    count(n.second) + " second only, " + count(n.both) + " both." + (n.unknown ? " Incomplete: " + count(n.unknown) + "." : "");
}

function staffing(side: Side, id: string) {
  const p = side.result.ledger.pools.find(item => item.id === id);
  if (!p) throw invalid();
  if (p.availableSeconds === null) return "Verify staffing before promising volume.";
  const margin = p.availableSeconds - p.demandSeconds;
  if (!p.demandSeconds) return "Test a nonzero workload before staffing.";
  if (margin < 0) return "The plan is " + seconds(-margin) + " above capacity.";
  if (!margin) return "No margin for additional work.";
  return seconds(margin) + " beyond planned demand.";
}

/** Structured-only, single-run projection. The shared walk compiler verifies
 * eligibility, versions, ordered cohort, retries and authority before pairing. */
export function planBattleCard(snapshot: WalkSnapshot) {
  const walk = projectPlanWalk(snapshot);
  const now = project(walk.current, walk);
  const prior = walk.before ? project(walk.before, walk) : null;
  const { spec, result } = walk.current;
  const { ledger } = result;
  const { arrived, rejected, deferred, capacityUnknown, held, contributionCents } = ledger;
  const counts = [count(held) + " held", count(rejected) + " rejected", count(deferred) + " deferred",
    count(capacityUnknown) + " unresolved"].join(" / ");
  const retries = "retryAttempts" in ledger ? "    Retries: " + count(ledger.retryAttempts) + " (" +
    count(ledger.retryExhausted) + " exhausted, " + count(ledger.retryUnconfirmed) + " unconfirmed)" : "";
  const peak = now.peak;
  const evidence = witness(walk);
  const authority = rejected ? "Extra capacity cannot reverse a refusal. Check the release policy with its owner."
    : held ? "Review the hold with its owner. Spare capacity cannot override it."
    : !ledger.completedKnown ? "Resolve the capacity gaps and verify authority before release."
    : spec.gates.length ? "Keep sign-off in place. Completion alone is not authorization."
    : "No approval gate was modeled. Confirm who can authorize release.";
  const economics = spec.unitPriceCents === null
    ? "Needs Price Anchor. Check a paid invoice and verify costs. Cash collected is unknown."
    : contributionCents === null
      ? "Contribution is unknown. Check the cost inputs and release volume. Cash collected is unknown."
      : formatCentsExact(BigInt(contributionCents), result.currency) +
        " modeled contribution. This is not measured savings. Cash collected is unknown.";
  return {
    synthetic: walk.synthetic, matched: !!prior, method: result.engineVersion === "routed-week/3" ? "Joint work" : "Two decisions",
    intro: headline(walk, now.map.served), mix: assignments(walk.current), currency: result.currency,
    stats: now.stats.map((s, i) => ({ ...s, prior: prior?.stats[i].value ?? null })),
    before: prior?.map ?? null, after: now.map, witness: evidence,
    chain: { text: counts + retries, active: held + rejected + deferred + capacityUnknown > 0 },
    objections: [
      { node: now.map.peak, question: "Is the planned load the same as occupied time?",
        answer: peak.detail.replaceAll(" · ", ", ") + ". " + staffing(walk.current, peak.id) },
      { node: "Release", question: "Does completing the work authorize release?",
        answer: now.map.served + " of " + count(arrived) + " complete. " + authority },
      { node: "Outcome", question: "What did the business actually earn?", answer: economics },
    ],
  };
}
