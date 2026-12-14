import { checkWalk, type WalkBoard, type WalkSnapshot } from "../api/export";
import { ENGINE_VERSION, simulate, type Scenario } from "../engine/simulate.mjs";
import { ROUTED_ENGINE_VERSION, compileRouted, type RoutedSpec, type RoutedStep } from "../engine/routed.mjs";
import serialSource from "../engine/simulate.mjs?raw";
import routedSource from "../engine/routed.mjs?raw";
import planSource from "../engine/routedPlan.mjs?raw";
import viewer from "./simulatorViewer.mjs?raw";
import planViewer from "./planViewer.mjs?raw";
import { projectPlanWalk } from "./planComparison";
import style from "./simulatorViewer.css.txt?raw";
import { projectGraph } from "./project";
import { hasDecisionCard, projectRouted } from "./routedProjection";
import { fromGraphPayload } from "./snapshot";

const invalid = () => new Error("This model cannot be verified for offline simulation.");

/** A second boundary after the server projection. Only operational integers,
 * enums and generated aliases are serialized, never a graph or an engine trace.
 * The same pool / gate gets the same alias in both snapshots. */
function alias(prefix: string) {
  const map = new Map<string, string>();
  return (key: string) => {
    if (!map.has(key)) map.set(key, prefix + (map.size + 1));
    return map.get(key)!;
  };
}

function models(snapshot: WalkSnapshot) {
  const pool = alias("p"), gate = alias("g"), step = alias("s");
  // Match the Battle Card's local pool ordinals, not JS lexical sort order.
  const poolNames: Record<string, string> = {};
  const constraints = snapshot.current.graph.nodes.filter((n) => n.data.family === "constraint");
  for (const n of constraints) {
    const id = pool(n.data.resourceId ?? n.id);
    const title = n.data.title;
    const unique = constraints.filter((c) => c.data.title === title).length === 1;
    if (unique && title === "Clerk time") poolNames[id] = "Clerk";
    if (unique && title === "Reviewer time") poolNames[id] = "Reviewer";
  }
  let sharedTail = 0;
  const gates = (items: Scenario["gates"]) => items.map((g) => ({ id: gate(g.id), state: g.state }));
  const fees = (s: Scenario | RoutedSpec) => ({
    requestedUnits: s.requestedUnits, currency: s.currency, unitPriceCents: s.unitPriceCents ?? null,
    fixedWeeklyCents: s.fixedWeeklyCents ?? null, variableCentsPerUnit: s.variableCentsPerUnit,
  });
  const arm = (steps: RoutedStep[]) => steps.map((s) => ({
    id: step(s.id), poolId: pool(s.poolId), seconds: s.seconds,
  }));
  function model(board: WalkBoard): Scenario | RoutedSpec {
    const { nodes, edges, requestedUnits } = fromGraphPayload(board.graph);
    if (!Number.isSafeInteger(nodes.find((n) => n.data.family === "demand")?.data.requestedUnits)) throw invalid();
    const currency = nodes.find((n) => n.data.family === "economics")?.data.currency;
    if (currency != null && currency !== "CAD" && currency !== "USD") throw invalid();
    if (hasDecisionCard(nodes)) {
      const { spec: s } = projectRouted(nodes, edges);
      if (!s) throw invalid();
      // projectRouted tags a reunion suffix twice to satisfy the engine's
      // unique step IDs. A physical step must still have just one control.
      if (board === snapshot.current) {
        const steps = new Set(nodes.filter((n) => n.data.family === "process").map((n) => n.id));
        for (let i = 1; i <= Math.min(s.arms.standard.length, s.arms.exception.length); i++) {
          const left = s.arms.standard.at(-i)!, right = s.arms.exception.at(-i)!;
          const base = left.id.slice(0, -"__standard".length);
          if (!left.id.endsWith("__standard") || right.id !== base + "__exception" || !steps.has(base)) break;
          if (left.poolId !== right.poolId || left.seconds !== right.seconds) throw invalid();
          sharedTail++;
        }
      }
      const result: RoutedSpec = {
        ...fees(s),
        pools: s.pools.map((p) => ({
          id: pool(p.id), availableSeconds: p.availableSeconds, rateCentsPerHour: p.rateCentsPerHour ?? null,
        })),
        intake: s.intake ? { poolId: pool(s.intake.poolId), seconds: s.intake.seconds } : null,
        arms: { standard: arm(s.arms.standard), exception: arm(s.arms.exception) },
        cases: Array.isArray(s.cases)
          ? s.cases.map(({ route }, i) => ({ id: "c" + (i + 1), route }))
          : { standard: s.cases.standard, exception: s.cases.exception, missing: s.cases.missing },
        order: s.order,
        // Match projectRouted's exact trace vocabulary. Never copy caller-provided reason text.
        missing: s.missing ? { disposition: s.missing.disposition, reason: "triage attribute missing" } : null,
        gates: gates(s.gates ?? []), requiredGates: s.requiredGates?.map(gate),
        hold: s.hold ? {
          gateId: gate(s.hold.gateId), placement: s.hold.placement, reason: "authority not confirmed",
        } : null,
      };
      compileRouted(result);
      return result;
    }
    const projection = projectGraph(nodes, edges, requestedUnits);
    const s = projection.scenario;
    if (!s || !projection.result || projection.diagnostics.some((d) => d.code === "duplicate_resource")) throw invalid();
    const result: Scenario = {
      ...fees(s), gates: gates(s.gates),
      resources: s.resources.map((r) => ({ id: pool(r.id), availableSeconds: r.availableSeconds })),
      steps: s.steps.map((p) => ({
        id: step(p.id), resourceId: pool(p.resourceId), activeSeconds: p.activeSeconds,
        setupSeconds: p.setupSeconds, batchSize: p.batchSize, reworkBps: p.reworkBps,
        rateCentsPerHour: p.rateCentsPerHour, unitCents: p.unitCents, repeatCents: p.repeatCents, setupCents: p.setupCents,
      })),
    };
    simulate(result);
    return result;
  }
  const current = model(snapshot.current);
  const before = snapshot.before && model(snapshot.before);
  if (before && (("steps" in current) !== ("steps" in before) || before.currency !== current.currency ||
    before.requestedUnits !== current.requestedUnits)) throw invalid();
  if (before && "arms" in current && "arms" in before &&
    (current.order !== before.order || JSON.stringify(current.cases) !== JSON.stringify(before.cases))) throw invalid();
  return { current, before, sharedTail, poolNames };
}

async function sha256(text: string) {
  const data = new TextEncoder().encode(text);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256", data))));
}

// HTML parsing normalizes line endings before evaluating CSP hashes, including
// when built from a Windows working tree. Keep identical output across hosts.
const lf = (text: string) => text.replace(/\r\n?/g, "\n");

async function bundle(snapshot: WalkSnapshot) {
  if (snapshot.version === 2) {
    const { current, before, poolNames } = projectPlanWalk(snapshot);
    const code = lf(planSource);
    const entry = current.spec.engineVersion === "routed-week/2"
      ? "simulatePlan, PLAN_ENGINE_VERSION" : "simulateVectorPlan, VECTOR_ENGINE_VERSION";
    return { code, entry, app: planViewer, payload: {
      version: 2, engine: current.spec.engineVersion, engineSha256: await sha256(code),
      comparison: snapshot.comparison, synthetic: snapshot.synthetic, current: current.spec,
      before: before?.spec ?? null, poolNames,
    } };
  }
  const { current, before, sharedTail, poolNames } = models(snapshot);
  const serial = "steps" in current;
  const code = lf(serial ? serialSource : routedSource);
  const entry = serial ? "simulate, ENGINE_VERSION" : "simulateRouted, ROUTED_ENGINE_VERSION";
  return { code, entry, app: viewer, payload: {
    version: 1, engine: serial ? ENGINE_VERSION : ROUTED_ENGINE_VERSION, engineSha256: await sha256(code),
    comparison: snapshot.comparison, synthetic: snapshot.synthetic, current, before, sharedTail, poolNames,
  } };
}

export async function compileOfflineSimulator(snapshot: WalkSnapshot): Promise<string> {
  try {
    checkWalk(snapshot);
    const { code, entry, app, payload } = await bundle(snapshot);
    const css = lf(style);
    const packet = JSON.stringify(payload).replace(/[<>&\u2028\u2029]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
    const script = code + "\n" + lf(app) + "\nstartSimulator(" + entry + ', "' + await sha256(packet) + '");';
    if (!css || !app || !code || /<\/script|<!--/i.test(script) || /<\/style/i.test(css)) throw invalid();
    const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'; " +
      "script-src 'sha256-" + await sha256(script) + "'; style-src 'sha256-" + await sha256(css) + "'";
    return [
      '<!doctype html><html lang="en"><head><meta charset="utf-8">',
      '<meta http-equiv="Content-Security-Policy" content="' + policy + '">',
      '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">',
      '<title>AXIOM | Capacity simulator</title><style>' + css + '</style></head><body>',
      '<main id="app"><p id="loading">Open this file in a browser with JavaScript enabled to run the simulator.</p></main>',
      '<script id="packet" type="application/json">' + packet + '</script>',
      '<script type="module">' + script + '</script></body></html>',
    ].join("\n");
  } catch {
    // Never surface engine messages containing a raw scenario identifier.
    throw invalid();
  }
}
