import { checkWalk, type WalkBoard, type WalkSnapshot } from "../api/export";
import { formatCentsExact } from "./format";
import { projectProbe, type ProbeBoard } from "./probe";
import { fromGraphPayload } from "./snapshot";
import type { KpiBinding } from "./studio";
import { constraintChain } from "./synthesis";
import { hudTelemetry, poolLoads } from "./telemetry";
import { diagnose, type XRayKind } from "./xray";
import { planBattleCard } from "./planBattleCard";
import { renderCard } from "./battleCardPdf";
import { ordinaryWalkPools, type WalkPoolNames } from "./walkPoolLabel";

const fmt = new Intl.NumberFormat("en-CA");
const number = (n: number) => fmt.format(n);
const invalid = () => new Error("Check the approved workflow before creating this card.");

const kpis: Record<KpiBinding, string> = {
  revenue_cents: "Revenue", contribution_cents: "Contribution", held_cases: "Held",
  deferred_cases: "Deferred", exception_cases: "Exceptions", released_cases: "Released",
  pool_demand_seconds: "Demand", pool_used_seconds: "Used",
};
const checks: Record<XRayKind, string> = {
  wait: "Wait", rework: "Rework", switch: "Switching", hero: "Single gate",
  shadow: "Shadow work", sensitivity: "Sensitivity",
};

// The server already supplied an approved, pseudonymized snapshot. Keep an
// independent text boundary: only enum labels, static template roles and
// engine quantities enter the renderer. Never copy node IDs, quotes or prose.
function poolName(pools: WalkPoolNames, id?: string) {
  const name = id === undefined ? undefined : pools.get(id);
  if (!name) return "Capacity";
  return name.role ? name.role + " time" : "Pool " + name.alias.slice(1);
}

function metricKey(binding: string, pools: WalkPoolNames, id?: string) {
  if (id === undefined) return binding;
  const name = pools.get(id);
  return name ? binding + ":" + name.alias : null;
}

function project({ graph, meta }: WalkBoard, pools: WalkPoolNames) {
  const { nodes, edges, requestedUnits } = fromGraphPayload(graph);
  const board = projectProbe(nodes, edges, requestedUnits);
  const { derived } = board;
  const engine = derived.routed ? derived.routedRun?.result : derived.projection.result;
  if (!engine || !["CAD", "USD"].includes(engine.currency) ||
      (meta && (!Array.isArray(meta.domain_kpis) || meta.domain_kpis.length !== 2))) throw invalid();
  const live = hudTelemetry(derived, meta?.domain_kpis);
  const peak = live.bottleneck;
  const pool = poolName(pools, peak?.id);
  const ledger = derived.routedRun?.result.ledger;
  const serial = derived.routed ? null : derived.projection.result;
  const served = ledger ? ledger.completedKnown ? ledger.completed : null : serial?.feasible?.units ?? null;
  const outcomes = live.outcomes.map((item, i) => {
    const source = meta?.domain_kpis[i];
    const binding: KpiBinding = source?.binding ?? (i === 0 ? "revenue_cents" : "contribution_cents");
    if (!Object.hasOwn(kpis, binding)) throw invalid();
    const label = source?.pool_id ? poolName(pools, source.pool_id).replace(/ time$/, "") + " " + kpis[binding].toLowerCase()
      : kpis[binding];
    return { label, value: item.value, key: metricKey(binding, pools, source?.pool_id) };
  });
  const stats = [
    { label: "Served / held", value: live.flow.served + " / " + (ledger ? live.flow.held : "N/A"), key: "flow" },
    { label: pool.replace(/ time$/, "") + " load", value: peak?.load ?? "Unknown",
      key: peak ? metricKey("pressure", pools, peak.id) : null }, ...outcomes,
  ];
  const money = ledger ? ledger.contributionCents : serial?.feasible?.profitCents;
  const price = derived.routed ? derived.routed.spec?.unitPriceCents : derived.projection.scenario?.unitPriceCents;
  const contribution = money == null ? null : formatCentsExact(BigInt(money), engine.currency);
  return { board, stats, served, displayed: live.flow.served, requested: engine.requested.units,
    peak, pool, ledger, serial, contribution, currency: engine.currency, price };
}
type Projected = ReturnType<typeof project>;

function processMap(side: Projected) {
  const { requested, displayed, board, ledger, serial } = side;
  const { routed, projection } = board.derived;
  const spec = routed?.spec;
  const demand = board.nodes.find((n) => n.data.family === "demand")?.data.title;
  const source = demand === "Invoices arriving" ? "Invoices" : demand === "Onboarding tickets" ? "Tickets" : "Requests";
  const common = {
    source, count: number(requested), served: displayed, pressure: side.stats[1].value,
    peak: side.pool, held: ledger ? number(ledger.held) + " held" : "Holds N/A",
  };
  if (spec && ledger) {
    const mix = board.derived.routedRun!.result.requested.cases;
    const seconds = (arm: "standard" | "exception") => number(spec.arms[arm].reduce((n, s) => n + s.seconds, 0)) + " s";
    return { ...common, kind: "routed" as const,
      work: spec.intake ? "Intake " + number(spec.intake.seconds) + " s" : "Classify",
      split: mix.missing ? "Split / " + number(mix.missing) + " missing" : "Split",
      standard: number(mix.standard) + " standard / " + seconds("standard"),
      exception: spec.missing?.disposition === "exception" && mix.missing
        ? number(mix.exception) + " + " + number(mix.missing) + " missing / " + seconds("exception")
        : number(mix.exception) + (mix.exception === 1 ? " exception / " : " exceptions / ") + seconds("exception"),
    };
  }
  const steps = projection.scenario?.steps;
  if (!serial || !steps?.length) throw invalid();
  const known = steps.every((s) => s.activeSeconds != null);
  const seconds = steps.reduce((n, s) => n + (s.activeSeconds ?? 0), 0);
  return { ...common, kind: "serial" as const, work: number(steps.length) + (steps.length === 1 ? " step" : " steps"),
    touch: known ? number(seconds) + " s" : "Unknown",
    gates: serial.requested.failedGates.length ? "Gate failed" : serial.requested.unknownGates.length ? "Gate unknown" : "Gates clear",
  };
}

function diagnostics(board: ProbeBoard, meta: WalkBoard["meta"]) {
  const findings = diagnose({ ...board, meta });
  return (Object.keys(checks) as XRayKind[]).map((kind) => {
    const group = findings.filter((f) => f.kind === kind);
    const state = group.some((f) => f.status === "flag") ? "Flag"
      : !group.length || group.some((f) => f.status === "unknown") ? "Unknown" : "No flag";
    return { label: checks[kind], state };
  });
}

function chain(before: Projected | null, now: Projected, pools: WalkPoolNames) {
  const list = constraintChain(before?.board ?? now.board, now.board);
  if (!list.length) return { active: false, text: now.peak ? now.pool + " / " + now.peak.load + " / " + now.peak.state : "Capacity unknown" };
  const old = before ? poolLoads(before.board.derived) : null;
  const label = { fixed: "Fixed", active: "Active", at_capacity: "At capacity", unknown: "Unknown" };
  const steps = list.slice(0, 2).map((s) => {
    const prior = old?.get(s.poolId)?.load;
    const load = prior && prior !== s.load ? prior + " to " + s.load : s.load;
    return poolName(pools, s.poolId) + ": " + label[s.status] + (load === "Unknown" ? "" : " / " + load);
  });
  return { active: list.some((s) => s.status !== "fixed"),
    text: steps.join("   >   ") + (list.length > 2 ? "   +" + (list.length - 2) + " more" : "") };
}

function objections(now: Projected) {
  const { displayed, peak, pool, ledger, serial, contribution, price, currency } = now;
  const volume = number(now.requested);
  const pressure = peak ? peak.detail.replace(" · ", ", ") : "Capacity unknown";
  const poolRow = ledger?.pools.find((p) => p.id === peak?.id);
  const difference = poolRow?.availableSeconds == null ? null : poolRow.availableSeconds - poolRow.demandSeconds;
  const margin = difference === null ? "This is a workload test, not a delivery deadline."
    : difference < 0 ? "Demand exceeds capacity by " + number(-difference) + " s. Check the staffing window."
    : difference === 0 ? "There is no slack for extra work."
    : "That leaves " + number(difference) + " s of margin. Check for unrecorded work.";
  const capacity = !peak || peak.state === "Unknown"
    ? pressure + ". Confirm available time before promising a release count."
    : pressure + " (" + peak.load + "). " + margin;
  const authority = now.board.derived.routed?.spec?.gates?.length ? "Keep the release checks in place."
    : "No approval gate is modeled. Confirm who signs off.";
  const release = ledger
    ? displayed + " of " + volume + " served. " + number(ledger.held) + " held, " + number(ledger.rejected) +
      " rejected, " + number(ledger.deferred) + " deferred" +
      (ledger.capacityUnknown ? ", " + number(ledger.capacityUnknown) + " unresolved" : "") +
      ". " + authority
    : displayed + " of " + volume + " feasible. " + number(serial!.requested.failedGates.length) + " failed and " +
      number(serial!.requested.unknownGates.length) + " unknown gates. Individual holds are not tracked.";
  const economics = price == null
    ? "Needs Price Anchor. No price is recorded for " + displayed + " modeled releases. Check a paid invoice before estimating value."
    : contribution == null
      ? "At " + formatCentsExact(BigInt(price), currency) + " per unit, contribution is still unknown. Verify volume and cost inputs."
      : contribution + " modeled contribution on " + displayed + " served. This is not measured savings or cash collected.";
  return [
    { node: pool, question: "Can the busiest resource handle this load?", answer: capacity },
    { node: ledger ? "Split" : "Release", question: "Does every arrival get through?", answer: release },
    { node: "Outcome", question: "What is the financial case?", answer: economics },
  ];
}

function headline(prior: Projected, now: Projected) {
  if (prior.served == null || now.served == null) return "Release volume is uncertain. No exact change is claimed.";
  if (prior.requested !== now.requested) return "Different arrival volumes. Compare service counts, not savings.";
  const total = number(now.requested);
  const before = prior.board.derived.routed?.spec?.arms;
  const after = now.board.derived.routed?.spec?.arms;
  if (before && after) {
    for (const arm of ["exception", "standard"] as const) {
      const sum = (steps: typeof after.standard) => steps.reduce((n, s) => n + s.seconds, 0);
      const a = sum(before[arm]), b = sum(after[arm]);
      if (a === b) continue;
      const review = after[arm].find((s) => s.title === "Human draft review" || s.title === "Verify prepared inputs");
      return (arm === "exception" ? "Exception" : "Standard") + " work: " + number(a) + " s to " + number(b) +
        " s per case" + (review ? ", including " + number(review.seconds) + " s of review" : "") +
        ". The model serves " + now.displayed + " of " + total + ".";
    }
  }
  return "The model serves " + now.displayed + " of " + total + " arrivals, compared with " + number(prior.served) + " before.";
}

function movement(prior: Projected | null, now: Projected): string | null {
  if (!prior?.ledger || !now.ledger) return null;
  if (!prior.ledger.completedKnown || !now.ledger.completedKnown)
    return "Capacity unresolved. The change in completed cases is unknown.";
  const previous = prior.board.derived.routedRun!.result.trace;
  const current = now.board.derived.routedRun!.result.trace;
  if (previous.length !== current.length) throw invalid();
  const gained: number[] = [], lost: number[] = [];
  current.forEach((row, i) => {
    const old = previous[i];
    if (old.id !== row.id || old.basis !== row.basis || old.classification !== row.classification) throw invalid();
    if (old.disposition === row.disposition) return;
    if (row.disposition === "completed") gained.push(i + 1);
    if (old.disposition === "completed") lost.push(i + 1);
  });
  const changes = (rows: number[], verb: string) =>
    number(rows.length) + " " + verb + (rows.length === 1 ? " (#" + rows[0] + ")" : "");
  return "Completed positions: " + changes(gained, "gained") + ", " + changes(lost, "lost") +
    (gained.length && lost.length ? ". Different cases completed. No winner is implied." : ".");
}

function card(snapshot: WalkSnapshot) {
  checkWalk(snapshot);
  const pools = ordinaryWalkPools(snapshot.current.graph, snapshot.before?.graph);
  const now = project(snapshot.current, pools);
  const prior = snapshot.before ? project(snapshot.before, pools) : null;
  const matched = snapshot.comparison === "matched";
  const intro = !prior
    ? snapshot.comparison === "stale" ? "The earlier revision is stale. No change is claimed."
      : "Unpaired snapshot. No baseline is available for comparison."
    : headline(prior, now);
  return {
    synthetic: snapshot.synthetic, matched, intro, currency: now.currency, movement: movement(prior, now),
    method: now.ledger ? "Routed" : "Serial",
    // Never treat two different pools as the same measure because their
    // captions matched. The identity key is local and never enters the PDF.
    stats: now.stats.map(({ label, value, key }) => ({
      label, value, prior: key === null ? null : prior?.stats.find(s => s.key === key)?.value ?? null,
    })),
    before: prior ? processMap(prior) : null, after: processMap(now),
    chain: chain(prior, now, pools), checks: diagnostics(now.board, snapshot.current.meta), objections: objections(now),
  };
}

export type BattleCard = ReturnType<typeof card> | ReturnType<typeof planBattleCard>;

/** No network, timestamps, storage, trust tokens or embedded project data.
 * Both a one-click bundle and its independent PDF use the same projection. */
export async function buildBattleCard(snapshot: WalkSnapshot): Promise<Uint8Array<ArrayBuffer>> {
  return renderCard(snapshot?.version === 2 ? planBattleCard(snapshot) : card(snapshot));
}
