import { studyCapacity } from "./studyCapacity";
import { simulateRouted } from "../engine/routed.mjs";
import { simulate } from "../engine/simulate.mjs";
import { hashText } from "./semantic";
import type { StudioMeta } from "./studio";
import { primaryPool } from "./telemetry";
import { lastHop, routedPath, type TraceInput } from "./tracePath";
import type { BoardEdge, BoardNode, Family } from "./types";

const titles = {
  wait: "Wait-to-work cliff",
  rework: "Ping-pong rework loop",
  switch: "Context-switch tax",
  hero: "Single-gate fragility",
  shadow: "Shadow-work leakage",
  sensitivity: "Hidden sensitivity cliff",
};
export type XRayKind = keyof typeof titles;
type Basis = "observed" | "quoted" | "assumed" | "modeled" | "unknown";
export type XRayFinding = {
  id: string;
  kind: XRayKind;
  title: string;
  status: "flag" | "clear" | "unknown";
  basis: Basis;
  nodeIds: string[];
  edgeIds: string[];
  detail: string;
  question: string;
};
export type XRayInput = {
  derived: TraceInput;
  nodes: BoardNode[];
  edges: BoardEdge[];
  meta?: StudioMeta | null;
};

const prompts: Record<Family, string> = {
  demand: "How many distinct requests arrived in the last complete period?",
  process: "For the last case, how much time was hands-on work and how much was waiting?",
  constraint: "How much time was actually reserved for this work last week?",
  decision: "Which case last took the exception route, and what triggered it?",
  economics: "Which completed cases were actually paid, and at what price?",
  evidence: "Which original record could someone use to verify this claim?",
  action: "Who can stop or reverse this change if it fails?",
};

export function discoveryQuestion(node: BoardNode, meta?: StudioMeta | null): string {
  return meta?.node_context[node.id]?.discovery_question?.trim() || prompts[node.data.family];
}

const questions: Record<XRayKind, string> = {
  wait: "For the same cases, how long did each wait here before active work began?",
  rework: "Which upstream field was missing or wrong the last time this was sent back?",
  switch: "Who switches between these two queues, and what do they have to restart?",
  hero: "Who else can approve this if the usual reviewer is away?",
  shadow: "What was copied or chased outside the system for the last case?",
  sensitivity: "Which commitment breaks first if this team loses a little time?",
};

function unique(ids: string[]) {
  return [...new Set(ids)].sort();
}

function row(kind: XRayKind, status: XRayFinding["status"], basis: Basis, detail: string,
  nodeIds: string[] = [], edgeIds: string[] = [], key = "", question = questions[kind]): XRayFinding {
  const scope = unique(nodeIds);
  return { id: kind + ":" + hashText(JSON.stringify([scope, key])), kind, title: titles[kind],
    status, basis, detail, nodeIds: scope, edgeIds: unique(edgeIds), question };
}

function gap(kind: XRayKind, detail: string, nodeIds: string[] = []) {
  return row(kind, "unknown", "unknown", detail, nodeIds);
}

/** A locally declared observation is not a quotation. Unsourced legacy numbers
 * are assumptions; explicit uncertainty or a dispute is not an assumed zero. */
function basisOf(node: BoardNode, key: string, meta: XRayInput["meta"]): Basis {
  const tag = meta?.confidence[node.id]?.[key];
  const provenance = node.data.provenance?.[key];
  if (provenance === "disputed" || provenance === "unknown" || tag?.kind === "missing") return "unknown";
  if (provenance === "assumed" || tag?.kind === "base_rate") return "assumed";
  if (tag?.kind === "quoted") return tag.source_id ? "quoted" : "unknown";
  return provenance === "observed" ? "observed" : "assumed";
}

function numeric(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function inbound(input: XRayInput, id: string) {
  return input.edges.filter((e) => e.relation === "flows_to" && e.target === id).map((e) => e.id);
}

function stepChecks(input: XRayInput, kind: "wait" | "rework") {
  const { nodes, meta, derived } = input;
  const findings: XRayFinding[] = [];
  const missing: string[] = [];
  const steps = nodes.filter((n) => n.data.family === "process");
  if (kind === "rework" && (derived.routed || !derived.projection.scenario)) {
    return [gap(kind, derived.routed ? "Exceptions and holds are not measured returns. No retry rate on this route."
      : "A valid process path and a repeat rate are needed.")];
  }
  for (const node of steps) {
    const { queueWaitSeconds: wait, activeSeconds: touch, reworkBps: repeat } = node.data;
    const wires = inbound(input, node.id);
    if (kind === "wait") {
      const a = basisOf(node, "queueWaitSeconds", meta);
      const b = basisOf(node, "activeSeconds", meta);
      if (!numeric(wait, 1e9) || !numeric(touch, 1e9) || !touch || a === "unknown" || b === "unknown") {
        missing.push(node.id);
        continue;
      }
      const basis = a === b ? a : a === "assumed" || b === "assumed" ? "assumed" : "quoted";
      const flag = wait >= 10 * touch;
      findings.push(row(kind, flag ? "flag" : "clear", basis,
        wait + " s in queue vs " + touch + " s of active work per unit. Wait is " +
        (flag ? "at least" : "below") + " 10× touch time." +
        (a === b ? "" : " Queue: " + a + "; touch: " + b + "."), [node.id], wires));
    } else {
      const basis = basisOf(node, "reworkBps", meta);
      if (!numeric(repeat, 10_000) || basis === "unknown" || !wires.length) {
        missing.push(node.id);
        continue;
      }
      findings.push(row(kind, repeat ? "flag" : "clear", basis, repeat
        ? repeat / 100 + "% repeat allowance. Check for a return at this handoff; the cause is unverified."
        : "The recorded repeat rate is 0%. This does not rule out untracked returns.", [node.id], wires));
    }
  }
  if (missing.length || !steps.length) findings.push(gap(kind, kind === "wait"
    ? "Need queue seconds and positive touch seconds per unit for the same cases. Elapsed days are not queue time."
    : "A per-step repeat rate and an incoming handoff are needed.", missing));
  return findings;
}

function poolNode(input: XRayInput, id: string) {
  const matches = input.nodes.filter((n) => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === id);
  return matches.length === 1 ? matches[0] : null;
}

function resourceEdges(input: XRayInput, pool: string, steps?: string[]) {
  return input.edges.filter((e) => e.relation === "uses_resource" && e.source === pool &&
    (!steps || steps.includes(e.target))).map((e) => e.id);
}

/** A disputed numeric input can still produce an engine row. Do not read
 * that row as evidence either way. Money, queue time and notes are irrelevant
 * to the work tests. Null capacity is handled by the engine's own bounds. */
function uncertainWork({ nodes, meta, derived }: XRayInput) {
  return nodes.filter((node) => {
    const d = node.data;
    let fields: string[];
    switch (d.family) {
      case "demand": fields = ["requestedUnits"]; break;
      case "constraint": fields = ["availableSeconds"]; break;
      case "process": fields = derived.routed ? ["activeSeconds"] :
        ["activeSeconds", "setupSeconds", "batchSize", "reworkBps"]; break;
      case "decision": fields = d.observedCases?.length ? ["observedCases"] :
        ["standardCases", "exceptionCases", "missingCases"]; break;
      default: return false;
    }
    return fields.some((field) => d[field] != null && basisOf(node, field, meta) === "unknown");
  }).map((n) => n.id);
}

/** Compare per-unit exposure on the same pool. A visit is not proof of work:
 * the authority check can precede the arm and intake can share its pool. */
function switches(input: XRayInput) {
  const { nodes, edges, derived } = input;
  const spec = derived.routed?.spec;
  const result = derived.routedRun?.result;
  if (!spec || !result) return [gap("switch", "Need both arms of a valid routed week.")];
  const standard = routedPath(spec, "standard", nodes, edges);
  const exception = routedPath(spec, "exception", nodes, edges);
  if (!standard || !exception) return [gap("switch", "Could not match both arms to the current wires.")];
  // A deferred step is reached but not charged. A shared tail may execute
  // from just one arm; never light the inactive wire from the other arm.
  const through = { standard: standard.split, exception: exception.split };
  for (const item of result.trace) {
    if (item.route === "hold") continue;
    const path = item.route === "standard" ? standard : exception;
    const stop = lastHop(spec, path, item);
    if (stop === null) return [gap("switch", "The work trace does not match the current wires.")];
    const charged = item.deferredAt !== null || item.capacityUnknownAt !== null ? stop - 1 : stop;
    through[item.route] = Math.max(through[item.route], charged);
  }
  const flags: XRayFinding[] = [];
  const unresolved: string[] = [];
  for (const pool of spec.pools) {
    const a = standard.hops.slice(standard.split + 1).filter((h) => h.poolId === pool.id && h.seconds);
    const b = exception.hops.slice(exception.split + 1).filter((h) => h.poolId === pool.id && h.seconds);
    const short = a.reduce((s, h) => s + h.seconds!, 0);
    const long = b.reduce((s, h) => s + h.seconds!, 0);
    if (!short || long <= short) continue;
    const owner = poolNode(input, pool.id);
    const activeA = a.filter((h) => standard.hops.indexOf(h) <= through.standard);
    const activeB = b.filter((h) => exception.hops.indexOf(h) <= through.exception);
    if (!owner || !activeA.length || !activeB.length) {
      if (owner && !result.ledger.completedKnown) unresolved.push(owner.id);
      continue;
    }
    const hops = [...activeA, ...activeB];
    const steps = hops.map((h) => h.node.id);
    const wires = hops.flatMap((h) => h.edgeId ? [h.edgeId] : []);
    flags.push(row("switch", "flag", "modeled",
      "One pool touches both routes: " + short + " s standard vs " + long +
      " s exception per full pass. Switching cost is not measured.",
      [owner.id, ...steps], [...wires, ...resourceEdges(input, owner.id, steps)]));
  }
  if (unresolved.length) flags.push(gap("switch", "Uncertain capacity: work on both arms is unconfirmed.", unresolved));
  return flags.length ? flags : [row("switch", "clear", "modeled",
    "No pool is shown working both a regular and a longer exception track this run.")];
}

function reviewers({ nodes, derived }: XRayInput) {
  const gates = derived.routed ? derived.routed.spec?.gates : derived.projection.scenario?.gates;
  const records = new Map<string, { ids: string[]; owners: Set<string> }>();
  for (const gate of gates ?? []) records.set(gate.id, { ids: [], owners: new Set() });
  for (const n of nodes) for (const gate of n.data.gates ?? []) {
    const entry = records.get(gate.id);
    if (!entry) continue;
    entry.ids.push(n.id);
    const reviewer = gate.reviewer?.trim().toLowerCase();
    if (reviewer) entry.owners.add(reviewer);
  }
  const findings: XRayFinding[] = [];
  const absent: string[] = [];
  for (const [id, { ids, owners }] of records) {
    if (!ids.length) continue; // Engine-generated promise check, not a human role.
    if (!owners.size) {
      absent.push(...ids);
      continue;
    }
    findings.push(row("hero", owners.size === 1 ? "flag" : "unknown", "modeled",
      owners.size === 1 ? "Only one reviewer is listed for this gate. Backup coverage is unverified."
        : "Several reviewers are listed for this gate. Backup authority is unverified.", ids, [], id));
  }
  if (absent.length || !findings.length) findings.push(gap("hero", "No reviewer is named for an approval check.", absent));
  return findings;
}

function shadowWork({ nodes, meta }: XRayInput) {
  const findings: XRayFinding[] = [];
  for (const item of meta?.shadow_work ?? []) {
    const card = nodes.find((n) => n.id === item.node_id && ["process", "decision"].includes(n.data.family));
    if (!card || !item.label.trim() || item.confidence !== "base_rate") continue;
    findings.push(row("shadow", "flag", "assumed", item.label + ": check for off-system work. Not measured.",
      [card.id], [], item.label, discoveryQuestion(card, meta)));
  }
  return findings.length ? findings : [gap("shadow", "No linked shadow-work hypothesis. Ask about work outside the system.")];
}

/** One bounded, reversible perturbation of the active engine inputs. Subtract
 * at most 5% in whole seconds. Never regroup cases or treat a lower bound as
 * a completion count. The result is about this probe, not global resilience. */
function sensitivity(input: XRayInput): XRayFinding {
  const { derived } = input;
  const { routed, routedRun, projection } = derived;
  const peak = primaryPool(derived);
  const card = peak && poolNode(input, peak.id);
  const ids = card ? [card.id] : [];
  const unknown = () => gap("sensitivity",
    "Test needs a known, fully served week and a primary pool with at least 20 s of capacity.", ids);
  if (!peak || !card || peak.state === "Unknown" || peak.state === "No demand" ||
      basisOf(card, "availableSeconds", input.meta) === "unknown") return unknown();
  const spec = routed?.spec;
  const model = projection.scenario;
  const run = routed ? routedRun?.result : projection.result;
  const pool = (routed ? spec?.pools : model?.resources)?.find((p) => p.id === peak.id);
  if (pool?.availableSeconds == null || !run?.requested.units || run.requested.status !== "pass" ||
      run.feasible?.units !== run.requested.units || (routed && !routedRun?.result.ledger.completedKnown)) return unknown();
  const available = pool.availableSeconds;
  const reduced = studyCapacity(available, 500, "remove_floor_v1").realized;
  if (available === reduced) return unknown();
  const before = run.feasible.units;
  let after: number;
  let blocked: boolean;
  if (routed) {
    if (!spec) return unknown();
    const test = simulateRouted({ ...spec, pools: spec.pools.map((p) =>
      p.id === peak.id ? { ...p, availableSeconds: reduced } : p) });
    if (!test.ledger.completedKnown) return unknown();
    after = test.ledger.completed;
    blocked = test.requested.pools.some((p) => p.id === peak.id && p.state === "blocked") && test.ledger.deferred > 0;
  } else {
    if (!model) return unknown();
    const test = simulate({ ...model, resources: model.resources.map((p) =>
      p.id === peak.id ? { ...p, availableSeconds: reduced } : p) });
    if (!test.feasible || test.requested.status === "unknown") return unknown();
    after = test.feasible.units;
    blocked = test.requested.pools.some((p) => p.id === peak.id && p.state === "blocked");
  }
  if (after > before || (after < before && !blocked)) return unknown();
  return row("sensitivity", after < before ? "flag" : "clear", "modeled",
    "Capacity " + available + " → " + reduced + " s (up to 5% less). Served " + before + " → " + after +
    " with the same work and order.", ids, resourceEdges(input, card.id));
}

/** Local, derived data only: no graph writes, scenario persistence or provider
 * calls. Memoize by engine generation, current evidence and live wire IDs. */
export function diagnose(input: XRayInput): XRayFinding[] {
  const disputed = uncertainWork(input);
  const unknown = (kind: XRayKind) => gap(kind, "Work inputs are disputed or lack a usable basis.", disputed);
  const groups = [stepChecks(input, "wait"), stepChecks(input, "rework"),
    disputed.length ? [unknown("switch")] : switches(input), reviewers(input), shadowWork(input),
    [disputed.length ? unknown("sensitivity") : sensitivity(input)]];
  const rank = { flag: 0, unknown: 1, clear: 2 };
  return groups.flatMap((rows) => rows.sort((a, b) =>
    rank[a.status] - rank[b.status] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}

/** Local heading only. The technical checks, provenance and outward
 * projection are unchanged. A missing hypothesis never proves absence. */
const consequences: Record<XRayKind, Record<XRayFinding["status"], string>> = {
  wait: {
    flag:"The listed wait is at least ten times the active work.",
    clear:"The listed wait is below this check’s threshold.",
    unknown:"How long did the same cases wait before work began?",
  },
  rework: {
    flag:"The model budgets time for repeat work.",
    clear:"The listed repeat allowance is zero.",
    unknown:"Which handoffs sent work back?",
  },
  switch: {
    flag:"One modeled pool handles regular and longer exception work.",
    clear:"This run shows no shared longer exception queue.",
    unknown:"Which team handles each route?",
  },
  hero: {
    flag:"One reviewer is named for this gate.",
    clear:"No single-reviewer flag was reported.",
    unknown:"Who can approve when the reviewer is unavailable?",
  },
  shadow: {
    flag:"Work outside the system may be missing.",
    clear:"No outside-work flag was reported.",
    unknown:"What happened outside the recorded steps?",
  },
  sensitivity: {
    flag:"In this test, less capacity leaves more work unfinished.",
    clear:"Service held up in this one capacity test.",
    unknown:"Which commitment would fail with less time?",
  },
};
export function xrayConsequence(kind:XRayKind,status:XRayFinding["status"]):string {
  return consequences[kind][status];
}
