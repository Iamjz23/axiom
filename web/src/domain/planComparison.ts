import type { Branch } from "../api/client";
import { checkWalk, type WalkSnapshot } from "../api/export";
import type { RoutedDisposition } from "../engine/routed.mjs";
import { PLAN_ENGINE_VERSION, simulatePlan, simulateVectorPlan,
  type PlanArm, type PlanCase, type PlanResult, type PlanRoute, type PlanSpec,
  type VectorResult, type VectorSpec, type VectorWork } from "../engine/routedPlan.mjs";
import { projectPlan, projectVectorPlan } from "./planProjection";
import { fromBoardPayload, type GraphPayload } from "./snapshot";

export type PlanSide = { spec: PlanSpec; result: PlanResult } | { spec: VectorSpec; result: VectorResult };
export type PlanChange = {
  ordinal: number; first: PlanRoute; second: PlanRoute; before: RoutedDisposition; after: RoutedDisposition;
};
type Metrics = { changes: PlanChange[]; deltaCompleted: number | null; poolNames: Record<string, string> };
export type PlanWalk = Metrics & {
  comparison: WalkSnapshot["comparison"]; current: PlanSide; before: PlanSide | null; synthetic: boolean;
};
export type PlanCompare = (Metrics & { comparison: "matched"; current: PlanSide; before: PlanSide }) |
  { comparison: "stale" | "unpaired"; reason: string };
type PlanRequest = { scope: "parent"; current: Branch; before: Branch } |
  { scope: "preview"; current: Branch; preview: GraphPayload };

const invalid = () => new Error("No verified two-decision model is available.");
const ordered = (tuples: unknown[][]) => tuples.map(t => JSON.stringify(t)).sort();

/** The server checks the original records before redaction. Apply the same
 * boundary for an in-app comparison, and recheck every visible term on an
 * authorized release. None of these strings are retained by the report. */
function scope(graph: GraphPayload): string {
  const nodes = graph.nodes.map(({ id, data: d }) => {
    const common = [id, d.family, (d.gates ?? []).map(g =>
      [g.id, g.state, g.reviewer, g.condition, g.measured, g.sourceId])];
    switch (d.family) {
      case "demand": return [...common, d.requestedUnits, d.unitLabel, d.cohort, d.unitOfWork, d.period,
        d.qualityFloor, d.outcomeDefinition, d.buyerMaxDays, d.committedLoad, d.currency];
      case "economics": return [...common, d.currency, d.perspective];
      case "constraint": return [...common, d.resourceId];
      case "process": return [...common, d.resourceId,
        (d.extraResources ?? []).map(e => e.resourceId),
        (d.retryEvents ?? []).map(e => [e.ordinal, e.caseId, e.trigger, e.secondOutcome])];
      case "decision": {
        const m = d.jointCounts;
        return [...common, d.holdGate, d.holdPlacement, d.attribute, d.standardWhen, d.missing, d.order,
          d.standardCases, d.exceptionCases, d.missingCases, m && [m.ss, m.se, m.es, m.ee],
          d.observedCases?.map(c => [c.id, c.route])];
      }
      default: return common;
    }
  });
  const paths = graph.edges.filter(e => e.relation === "flows_to" || e.relation === "uses_resource");
  return JSON.stringify([graph.schema_version, ordered(nodes), ordered(paths.map(e =>
    [e.source, e.sourceHandle ?? "", e.relation, e.targetHandle ?? "", e.target]))]);
}

function compile(graph: GraphPayload) {
  const { nodes, edges, requestedUnits } = fromBoardPayload(graph);
  const model = graph.schema_version === 3 ? projectPlan(nodes, edges, requestedUnits) :
    graph.schema_version === 4 ? projectVectorPlan(nodes, edges, requestedUnits) : null;
  if (!model?.spec) throw invalid();
  return model.spec;
}

/** Sort generated identifiers as well as the input keys. Otherwise after
 * ten pools p10 precedes p2; gate precedence and the trace can change. */
function aliases(keys: string[], prefix: string) {
  const ids = [...new Set(keys)].sort();
  const values = ids.map((_, i) => prefix + (i + 1)).sort();
  const map = new Map(ids.map((id, i) => [id, values[i]]));
  return (id: string) => {
    const value = map.get(id);
    if (value === undefined) throw invalid();
    return value;
  };
}

function vocabulary(graph: GraphPayload, before: GraphPayload | null, specs: (PlanSpec | VectorSpec)[]) {
  const pool = aliases(specs.flatMap(s => s.pools.map(p => p.id)), "p");
  const gateIds = specs.flatMap(s => s.gates.map(g => g.id));
  const left = aliases(gateIds.filter(k => k < "delivery_window"), "a");
  const right = aliases(gateIds.filter(k => k > "delivery_window"), "g");
  const reviewer = aliases(specs.flatMap(s => s.gates.flatMap(g => g.reviewer ? [g.reviewer] : [])), "Reviewer ");
  const boards = before ? [graph, before] : [graph];
  const node = aliases(boards.flatMap(g => g.nodes.map(n => n.id)), "n");
  const edge = aliases(boards.flatMap(g => g.edges.map(e => e.id)), "e");
  const gate = (k: string) => k === "delivery_window" ? k : k < "delivery_window" ? left(k) : right(k);
  const poolNames: Record<string, string> = {};
  const labels = new Map([["Clerk time", "Clerk"], ["Reviewer time", "Reviewer"],
    ["Signer time", "Signer"], ["Translator time", "Translator"]]);
  for (const n of graph.nodes) {
    if (n.data.family !== "constraint") continue;
    const id = pool(n.data.resourceId ?? n.id);
    const label = labels.get(n.data.title);
    const unique = label && boards.every(b => {
      const candidates = b.nodes.filter(m => m.data.family === "constraint" && m.data.title === n.data.title);
      return candidates.length === 1 && candidates[0].id === n.id;
    });
    poolNames[id] = unique ? label : "Pool " + id.slice(1);
  }
  return { node, edge, gate, reviewer, pool, poolNames };
}

/** Serialize only allowlisted values, never the board or an execution trace.
 * Rebuild from validated inputs, including repeated references to a physical
 * reunion and the case ID on every retry. No graph string is a public label. */
function execute(s: PlanSpec | VectorSpec, names: ReturnType<typeof vocabulary>): PlanSide {
  const { node, edge, gate, reviewer, pool } = names;
  const cases: PlanCase[] = s.cases.map((c, i) => ({ id: "c" + (i + 1), first: c.first, second: c.second }));
  const work = (w: VectorWork): VectorWork => ({
    id: node(w.id), via: edge(w.via), poolId: pool(w.poolId), seconds: w.seconds,
    ...(w.extraResources?.length ? { extraResources: w.extraResources.map(x => ({
      resourceId: pool(x.resourceId), activeSeconds: x.activeSeconds, rateCentsPerHour: x.rateCentsPerHour,
    })) } : {}),
    ...(w.retryEvents?.length ? { retryEvents: w.retryEvents.map(x => ({
      ordinal: x.ordinal, caseId: cases[x.ordinal - 1].id, trigger: x.trigger, secondOutcome: x.secondOutcome,
    })) } : {}),
  });
  const arm = (a: PlanArm) => ({ steps: a.steps.map(work), exit: edge(a.exit) });
  const decision = (d: PlanSpec["decisions"][number]) => ({
    id: node(d.id), missing: d.missing,
    hold: d.hold ? { gateId: gate(d.hold.gateId), placement: d.hold.placement } : null,
    arms: { standard: arm(d.arms.standard), exception: arm(d.arms.exception) },
  });
  const data: Omit<VectorSpec, "engineVersion"> = {
    requestedUnits: s.requestedUnits, currency: s.currency, unitPriceCents: s.unitPriceCents,
    fixedWeeklyCents: s.fixedWeeklyCents, variableCentsPerUnit: s.variableCentsPerUnit,
    demandId: node(s.demandId), outcomeId: node(s.outcomeId), basis: s.basis, cases,
    prefix: s.prefix.map(work), firstVia: edge(s.firstVia),
    decisions: [decision(s.decisions[0]), decision(s.decisions[1])],
    pools: s.pools.map(p => ({ id: pool(p.id), availableSeconds: p.availableSeconds, rateCentsPerHour: p.rateCentsPerHour ?? null })),
    gates: s.gates.map(g => ({ id: gate(g.id), state: g.state, reviewer: g.reviewer ? reviewer(g.reviewer) : null })),
  };
  if (s.engineVersion === PLAN_ENGINE_VERSION) {
    const spec: PlanSpec = { engineVersion: s.engineVersion, ...data };
    return { spec, result: simulatePlan(spec) };
  }
  const spec: VectorSpec = { engineVersion: s.engineVersion, ...data };
  return { spec, result: simulateVectorPlan(spec) };
}

function project(graph: GraphPayload, prior: GraphPayload | null) {
  if (prior && scope(graph) !== scope(prior)) throw invalid();
  const currentSpec = compile(graph), beforeSpec = prior && compile(prior);
  if (beforeSpec && (beforeSpec.basis !== currentSpec.basis || beforeSpec.currency !== currentSpec.currency ||
      beforeSpec.cases.length !== currentSpec.cases.length || beforeSpec.cases.some((a, i) => {
        const b = currentSpec.cases[i];
        return a.id !== b.id || a.first !== b.first || a.second !== b.second;
      }))) throw invalid();
  const names = vocabulary(graph, prior, beforeSpec ? [currentSpec, beforeSpec] : [currentSpec]);
  const current = execute(currentSpec, names), before = beforeSpec && execute(beforeSpec, names);
  const changes: PlanChange[] = [];
  if (before) for (const row of current.result.trace) {
    const old = before.result.trace[row.ordinal - 1];
    if (old.disposition !== row.disposition) changes.push({
      ordinal: row.ordinal, first: row.first, second: row.second, before: old.disposition, after: row.disposition,
    });
  }
  const next = current.result.ledger, old = before?.result.ledger;
  const deltaCompleted = old?.completedKnown && next.completedKnown ? next.completed - old.completed : null;
  return { current, before, deltaCompleted, changes, poolNames: names.poolNames };
}

/** Descriptive only: never changes the historical /7 or /8 receipt verdict. */
export function comparePlans(request: PlanRequest): PlanCompare {
  const stale = { comparison: "stale" as const, reason: "The saved plan or its parent changed. Reload before comparing." };
  const current = request.current;
  if (!current?.id || !current.blueprint_id || !Number.isSafeInteger(current.rev) || current.rev < 0) return stale;
  if (request.scope === "parent") {
    const before = request.before;
    if (!before?.id || before.id === current.id || current.blueprint_id !== before.blueprint_id ||
        current.parent_id !== before.id || !Number.isSafeInteger(before.rev) ||
        before.rev < 0 || current.parent_rev !== before.rev) return stale;
  } else if (request.scope !== "preview") return stale;
  try {
    const analysis = request.scope === "parent" ? project(current.graph, request.before.graph)
      : project(request.preview, current.graph);
    if (!analysis.before) return stale;
    return { ...analysis, before: analysis.before, comparison: "matched" };
  } catch {
    return { comparison: "unpaired", reason: "Use two complete plans with the same version, ordered cases, rules, resources and retry policy." };
  }
}

export function projectPlanWalk(snapshot: WalkSnapshot): PlanWalk {
  try {
    checkWalk(snapshot);
    if (snapshot.version !== 2) throw invalid();
    return { ...project(snapshot.current.graph, snapshot.before?.graph ?? null),
      comparison: snapshot.comparison, synthetic: snapshot.synthetic };
  } catch {
    // Neither the UI nor generated documents may echo compiler errors or IDs.
    throw invalid();
  }
}
