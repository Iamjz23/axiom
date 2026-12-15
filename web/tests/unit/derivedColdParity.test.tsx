// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import plan from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import { atomicView, sequentialView } from "../../src/domain/sequentialView";
import { compareRouted } from "../../src/domain/routedComparison";
import { projectRouted } from "../../src/domain/routedProjection";
import { summariseRouted } from "../../src/domain/routedSummary";
import { projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { semanticCanonical } from "../../src/domain/semantic";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { hudTelemetry, primaryPool } from "../../src/domain/telemetry";
import type { BoardEdge, BoardNode, CardData, Gate } from "../../src/domain/types";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { useDerived } from "../../src/state/derived";

type Version = GraphPayload["schema_version"];
type Board = ReturnType<typeof fromBoardPayload> & { version: Version };
type Derived = ReturnType<typeof useDerived>;
type Row = NonNullable<CardData["observedCases"]>[number];
const node = (b: Board, id: string) => b.nodes.find(x => x.id === id)!;
const edit = (b: Board, id: string, patch: Partial<CardData>): Board => ({
  ...b, nodes: b.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...patch } } : n),
});
const titlePatch = (b: Board, id: string, title: string) => edit(b,id,{title});
function fixture(version: Version): Board {
  if (version === 1) return { version, nodes: structuredClone(seedNodes), edges: structuredClone(seedEdges), requestedUnits: 6 };
  const graph = structuredClone(version === 2 ? ap.graph : version === 3 ? plan : joint) as GraphPayload;
  return { version, ...fromBoardPayload(graph) };
}
const annotation = (b: Board, id = "parity-context"): BoardEdge => ({
  id, relation: "context", source: b.nodes[0].id, target: b.nodes[1].id, contextLabel: "decision",
});
const hook = (b: Board) => useDerived(b.nodes, b.edges, b.requestedUnits, b.version);
const compact = (d: Derived) => [
  d.sequential ?? null, d.atomic ?? null, d.routed ?? null, d.routedRun ?? null,
  d.routedSummary ?? null, d.projection, d.poolTitles,
];
function fresh(b: Board): Derived {
  // New React mount AND freshly allocated nested observations: no hook or WeakMap cache hit.
  const h = renderHook(hook, { initialProps: structuredClone(b) });
  const value = h.result.current;
  h.unmount();
  return value;
}
function compareCold(warm: Derived, b: Board, phase: string) {
  const f = fresh(b);
  expect(warm.digest, phase + ": generation").toBe(f.digest);
  expect(compact(warm), phase + ": full projection, trace, diagnostics and pool labels").toEqual(compact(f));
}
function uncached(warm: Derived, b: Board) {
  // A new mount alone must not conceal an error common to mounted hook generations.
  const { nodes, edges, requestedUnits, version } = structuredClone(b);
  if (version === 1 || version === 2) {
    expect(warm.projection).toEqual(projectGraph(nodes, edges, requestedUnits));
  }
  if (version === 2) {
    const c = projectRouted(nodes, edges);
    expect(warm.routed).toEqual(c);
    expect(c.spec).not.toBeNull();
    const run = simulateRouted(c.spec!);
    expect(warm.routedRun).toEqual({
      result: run, summary: summariseRouted(run, c.spec!),
      comparison: compareRouted(c.spec!, run, c.baselineSeconds),
    });
  } else if (version === 3) {
    expect(warm.sequential).toEqual(sequentialView(nodes, edges, requestedUnits));
  } else if (version === 4) {
    expect(warm.atomic).toEqual(atomicView(nodes, edges, requestedUnits));
  }
}
const view = (d: Derived) => d.atomic ?? d.sequential;
function count(d: Derived) { return view(d)?.result?.ledger.arrived ?? d.routedRun?.result.ledger.arrived ?? null; }
function decisions(b: Board) { return b.nodes.filter(n => n.data.family === "decision"); }
const rowsOf = (n: BoardNode) => n.data.observedCases!;
afterEach(cleanup);

describe("V6.3 cold and warm board projections before cache changes", () => {
  it.each([1, 2, 3, 4] as const)("schema %i keeps edit, geometry, annotation and authority generations exact", version => {
    const b = fixture(version);
    const h = renderHook(hook, { initialProps: b });
    const base = h.result.current;
    compareCold(base,b,"first mount");
    uncached(base, b);
    if (version === 1) expect(base.projection.result).not.toBeNull();
    else expect(count(base)).toBe(10);
    const moved = {
      ...b,
      nodes: b.nodes.map(n => ({ ...n, position: { x: n.position.x+21, y: n.position.y-7 }, selected: true })),
      edges: [...b.edges, annotation(b)],
    };
    h.rerender(moved);
    expect(h.result.current.digest).toBe(base.digest);
    expect(h.result.current.projection).toBe(base.projection);
    compareCold(h.result.current,moved,"drag and annotation");
    const reordered = { ...moved, nodes: [...moved.nodes].reverse(), edges: [...moved.edges].reverse() };
    h.rerender(reordered);
    expect(h.result.current.digest).toBe(base.digest);
    compareCold(h.result.current,reordered,"layout arrays reorder, without reordering cases");
    const renameId = b.nodes.find(n => n.data.family === "constraint")!.id;
    const renamed = titlePatch(moved, renameId, "Named rehearsal pool");
    h.rerender(renamed);
    expect(h.result.current.digest).not.toBe(base.digest);
    expect([...h.result.current.poolTitles.values()]).toContain("Named rehearsal pool");
    compareCold(h.result.current,renamed,"title");
    const gateId = version === 1 ? "print" : version === 2 ? "ap-outcome" : "ap-approval";
    const gate: Gate = { id: version >= 3 ? "authorized_release" : "qualification_test", state: "fail", reviewer: "Review desk" };
    const stopped = edit(b,gateId,{gates:[gate]});
    h.rerender(stopped);
    compareCold(h.result.current,stopped,"gate and reviewer");
    expect(h.result.current.digest).not.toBe(base.digest);
    const updated = edit(stopped,gateId,{gates:[{ ...gate, reviewer: "Delegated review desk", sourceId: "src_synthetic_b" }]});
    const previous = h.result.current;
    h.rerender(updated);
    compareCold(h.result.current,updated,"reviewer and source only");
    expect(h.result.current.digest).not.toBe(previous.digest);
    const demand = b.nodes.find(n => n.data.family === "demand")!.id;
    const authority = edit(updated,demand,{decisionOwner:"Different decision owner",promisedDays:12,buyerMaxDays:2});
    h.rerender(authority);
    compareCold(h.result.current,authority,"deadline and decision owner");
    const routed = b.edges.find(x => x.relation === "flows_to")!;
    const rewired = { ...b, edges: b.edges.map(x => x.id === routed.id ? { ...x, targetHandle: "refused_volume_input" } : x) };
    h.rerender(rewired);
    compareCold(h.result.current,rewired,"changed executable port");
    expect(h.result.current.digest).not.toBe(base.digest);
    h.rerender(b);
    compareCold(h.result.current,b,"ABA original board");
    expect(h.result.current.digest).toBe(base.digest);
  });
  it.each([3,4] as const)("schema %i binds the actual executable wire ID, but ignores annotation identity", version => {
    const b = fixture(version);
    const h = renderHook(hook, { initialProps: b });
    const old = h.result.current;
    const wireId = b.edges.find(x => x.relation === "flows_to")!.id;
    const renamed = { ...b, edges: b.edges.map(x => x.id === wireId ? { ...x, id: "new-wire-id" } : x) };
    h.rerender(renamed);
    const n = h.result.current;
    expect(n.digest).not.toBe(old.digest);
    expect(view(n)?.result?.trace[0].edgeIds).toContain("new-wire-id");
    expect(view(n)?.result?.trace[0].edgeIds).not.toContain(wireId);
    compareCold(n,renamed,"wire identity also changes the trace");
    h.rerender({ ...renamed, edges: [...renamed.edges, annotation(b)] });
    expect(view(h.result.current)).toBe(view(n));
    const bad = { ...b, edges: [...b.edges, annotation(b, b.edges[0].id)] };
    h.rerender(bad);
    expect(view(h.result.current)?.result).toBeNull();
    compareCold(h.result.current,bad,"duplicate annotation ID is structural");
  });
  it("version transition refuses incompatible inputs rather than reusing a previous engine", () => {
    const b = fixture(2);
    const h = renderHook(hook, { initialProps: b });
    expect(h.result.current.routedRun).not.toBeNull();
    for (const version of [3, 4] as const) {
      const remapped = { ...b, version };
      h.rerender(remapped);
      const r = h.result.current;
      expect(r.routedRun).toBeNull();
      expect(view(r)?.result).toBeNull();
      compareCold(r,remapped,"different version same input identity");
    }
    h.rerender(b);
    expect(h.result.current.routedRun?.result.ledger.arrived).toBe(10);
    compareCold(h.result.current,b,"explicit return to the exact original engine");
  });
  it("schema 4 rechecks a nested retry outcome before reusing charged joint work", () => {
    const b: Board = { version: 4, ...fromBoardPayload(structuredClone(bike) as GraphPayload) };
    const h = renderHook(hook, { initialProps: b });
    const prior = h.result.current;
    expect(prior.atomic?.result?.ledger.completed).toBe(5);
    const events = node(b,"bike-safety").data.retryEvents!;
    expect(events[0].secondOutcome).toBe("pass");
    events[0].secondOutcome = "fail";
    const next = edit(b,"bike-safety",{retryEvents:events});
    h.rerender(next);
    compareCold(h.result.current,next,"same retry array, changed terminal result");
    expect(h.result.current.digest).not.toBe(prior.digest);
    expect(h.result.current.atomic?.result?.ledger.completed).toBe(4);
    expect(h.result.current.atomic?.result?.trace[0].disposition).toBe("held");
  });
});

function sampleRows(count: number, split: number): Row[] {
  return Array.from({ length: count }, (_, i) => ({
    // Intentional insertion order differs from JSON key order.
    route: (i + split) % 5 === 0 ? "exception" : "standard",
    ...(i % 3 === 0 ? { source: "src_demo" } : i % 3 === 1 ? { source: null } : {}),
    id: "case-" + (i+1),
  }));
}
function observed(version: 2 | 3 | 4, length: number): Board {
  let b = edit(fixture(version),"ap-demand",{requestedUnits:length});
  b = { ...b, requestedUnits:length };
  for (const [split,d] of decisions(b).entries()) b=edit(b,d.id,{
    observedCases:sampleRows(length,split),jointCounts:null,order:"observed",
    standardCases:null,exceptionCases:null,missingCases:null,
  });
  return b;
}

describe("V6.3 ordered observations keep the same nested array while board updates remain immutable", () => {
  for (const version of [2,3,4] as const) it.each([127,128,10000])("schema "+version+" at %i arrivals", length => {
    const b=observed(version,length), h=renderHook(hook,{initialProps:b});
    const initial=h.result.current;
    expect(count(initial)).toBe(length);
    const branch=decisions(b)[0], rows=rowsOf(branch);
    const at=length-1;
    rows[at].source="src_late_correction";
    const next=edit(b,branch.id,{observedCases:rows});
    expect(rowsOf(node(next,branch.id))).toBe(rows);
    h.rerender(next);
    const sourceOnly=h.result.current;
    expect(sourceOnly.digest).not.toBe(initial.digest);
    compareCold(sourceOnly,next,"source-only correction reuses the large array");
    if (version===2) expect(sourceOnly.routed?.spec?.cases).toContainEqual({...rows[at]});
    expect(count(sourceOnly)).toBe(length);
    for (const n of decisions(next)) {
      const same=rowsOf(n);
      [same[0],same[1]]=[same[1],same[0]];
    }
    let swapped=next;
    for (const n of decisions(next)) swapped=edit(swapped,n.id,{observedCases:rowsOf(n)});
    h.rerender(swapped);
    expect(h.result.current.digest).not.toBe(sourceOnly.digest);
    expect(count(h.result.current)).toBe(length);
    const routed = h.result.current.routed?.spec?.cases;
    expect(view(h.result.current)?.spec?.cases[0]?.id ??
      (Array.isArray(routed) ? routed[0].id : null)).toBe("case-2");
    compareCold(h.result.current,swapped,"ordered swap changes the case witness");
  });
  it("falls back for extended rows and returns to the identical canonical form across 127 and 128", () => {
    const rows = sampleRows(127,0);
    const n: BoardNode = { id:"d",type:"card",position:{x:0,y:0},data:{family:"decision",title:"Question",observedCases:rows} };
    function expected() {
      const canonicalRows = rows.map(r => ({ id:r.id,route:r.route, source:r.source }));
      return JSON.stringify({ edges:[],nodes:[{data:{family:"decision",observedCases:canonicalRows,title:"Question"},id:"d"}] });
    }
    function check() { expect(semanticCanonical([n],[],{titles:true})).toBe(expected()); }
    check();
    rows.push({id:"new-row",route:"unknown",source:null});
    check();
    rows[0].source=null;
    rows[1].route="unknown";
    [rows[0],rows[1]]=[rows[1],rows[0]];
    check();
    const baseline = expected();
    Object.assign(rows[1],{typedLater:{provenance:"synthetic"}});
    const extended = baseline.replace(JSON.stringify({id:rows[1].id,route:rows[1].route,source:rows[1].source}),
      JSON.stringify({id:rows[1].id,route:rows[1].route,source:rows[1].source,typedLater:{provenance:"synthetic"}}));
    expect(extended).not.toBe(baseline);
    expect(semanticCanonical([n],[],{titles:true})).toBe(extended);
    delete (rows[1] as Row&{typedLater?: unknown}).typedLater;
    check();
    rows.pop();check();
  });
});

describe("V6.3 legacy repair targets match the currently hydrated executable wire order", () => {
  const error = (d: Derived) => d.routed?.diagnostics.find(x => x.severity === "error");
  it("updates the offered remove-wire target on a persistable schema 2 draft after flow order changes", () => {
    const b = fixture(2);
    b.nodes = [...b.nodes, ...["a","b","c","d"].map((x): BoardNode => ({
      id: "draft-scan-" + x, type: "card", position: { x: 40, y: 80 },
      data: { family: "process", title: "Unconnected draft " + x },
    }))];
    b.edges = [...b.edges, ...[["a","b"],["c","d"]].map(([src,target]): BoardEdge => ({
      id: "draft-flow-" + src + target, source: "draft-scan-" + src, target: "draft-scan-" + target,
      sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to",
    }))];
    const h = renderHook(hook, { initialProps: b });
    const beginning = h.result.current;
    expect(error(beginning)?.message).toBe("Remove the unsupported volume wire at draft-scan-a.volume_out.");
    const reversed = { ...b, edges: [...b.edges].reverse() };
    h.rerender(reversed);
    expect(h.result.current.digest).toBe(beginning.digest);
    expect(h.result.current.routedRun).toBeNull();
    expect(fresh(reversed).routedRun).toBeNull();
    expect(error(h.result.current)?.message).toBe("Remove the unsupported volume wire at draft-scan-c.volume_out.");
    compareCold(h.result.current, reversed, "current volume repair target");
  });
  it("updates the offered step when only ambiguous resource-wire sibling groups reverse", () => {
    const b=fixture(2);
    const capacity = (target: string): BoardEdge => ({
      id: "also-clerk-" + target, source: "ap-clerk", target, relation: "uses_resource",
      sourceHandle: "resource_out", targetHandle: "resource_in",
    });
    const volume = b.edges.filter(e=>e.relation==="flows_to");
    const resources = b.edges.filter(e=>e.relation==="uses_resource");
    const standard = [...resources.filter(e=>e.target==="ap-standard"), capacity("ap-standard")];
    const exception = [...resources.filter(e=>e.target==="ap-exception"), capacity("ap-exception")];
    const inlet = resources.filter(e=>e.target!=="ap-standard" && e.target!=="ap-exception");
    const before = { ...b, edges:[...volume, ...inlet, ...standard, ...exception] };
    const after = { ...b, edges:[...volume, ...inlet, ...exception, ...standard] };
    const h = renderHook(hook, { initialProps: before });
    const start=h.result.current;
    expect(error(start)?.code).toBe("multiple_resource_wires");
    expect(error(start)?.message).toBe("ap-standard has two resource wires. Keep one capacity card per step.");
    h.rerender(after);
    expect(h.result.current.digest).toBe(start.digest);
    expect(h.result.current.routedRun).toBeNull();
    expect(fresh(after).routedRun).toBeNull();
    expect(error(h.result.current)?.message).toBe("ap-exception has two resource wires. Keep one capacity card per step.");
    compareCold(h.result.current, after, "current resource repair target");
    const untouched={...after,edges:[...after.edges.map(e=>({...e,id:"renamed-"+e.id})),annotation(b)]};
    const r=h.result.current;
    h.rerender(untouched);
    expect(h.result.current.routed).toBe(r.routed);
    expect(h.result.current.projection).toBe(r.projection);
    compareCold(h.result.current, untouched, "annotation and legacy cosmetic wire ID do not trigger rebuild");
  });
});

describe("V6.3 serial rendering follows the current saved order for exact capacity ties", () => {
  it.each([1,2] as const)("schema %i updates the displayed binding pool without changing computed work", version => {
    const card=(id:string,data:CardData):BoardNode=>({id,type:"card",position:{x:40,y:80},data});
    const work={batchSize:1,activeSeconds:1,setupSeconds:0,reworkBps:0,unitCents:0,repeatCents:0,setupCents:0,rateCentsPerHour:0};
    const wire=(id:string,source:string,target:string,isPool=false):BoardEdge=>({
      id,source,target,
      relation:isPool?"uses_resource":"flows_to",
      sourceHandle:isPool?"resource_out":"volume_out",targetHandle:isPool?"resource_in":"volume_in",
    });
    const current:Board={version,requestedUnits:1,nodes:[
      card("orders",{family:"demand",title:"Orders",requestedUnits:1,unitPriceCents:100}),
      card("first",{family:"process",title:"First step",resourceId:"pool-a",...work}),
      card("second",{family:"process",title:"Second step",resourceId:"pool-z",...work}),
      card("done",{family:"economics",title:"Outcome",currency:"CAD",fixedWeeklyCents:0,variableBasis:"excluded"}),
      card("first-pool",{family:"constraint",title:"first-pool",resourceId:"pool-a",availableSeconds:10}),
      card("second-pool",{family:"constraint",title:"second-pool",resourceId:"pool-z",availableSeconds:10}),
    ],edges:[wire("start","orders","first"),wire("middle","first","second"),wire("end","second","done"),
      wire("p1","first-pool","first",true),wire("p2","second-pool","second",true)]};
    const pane=renderHook(hook,{initialProps:current});
    const original=pane.result.current;
    expect(primaryPool(original)?.id).toBe("pool-a");
    expect(hudTelemetry(original).bottleneck).toMatchObject({name:"first-pool",load:"10%",state:"Clear"});
    const reordered={...current,nodes:[...current.nodes.slice(0,4),current.nodes[5],current.nodes[4]]};
    const direct=fresh(reordered);
    expect(primaryPool(direct)?.id).toBe("pool-z");
    pane.rerender(reordered);
    const visible=pane.result.current;
    expect(visible.digest).toBe(original.digest);
    expect(visible.routed).toBeNull();
    expect(primaryPool(visible)?.id).toBe("pool-z");
    expect(hudTelemetry(visible).bottleneck).toMatchObject({name:"second-pool",load:"10%",state:"Clear"});
    compareCold(visible,reordered,"the hydrated branch's serial pool order");
    const requested=(d:Derived)=>d.projection.result?.requested;
    const workByPool=(d:Derived)=>new Map(requested(d)?.pools.map(p=>[p.id,p.usedTicks]));
    expect(workByPool(visible)).toEqual(workByPool(original));
    expect(workByPool(visible)).toEqual(new Map([["pool-a","10000"],["pool-z","10000"]]));
    expect(requested(visible)).toMatchObject({units:1,status:"pass",revenueCents:"100",costCents:"0",profitCents:"100"});
    expect(visible.projection.result?.feasible?.units).toBe(original.projection.result?.feasible?.units);
    const geometry={...reordered,nodes:reordered.nodes.map(n=>({...n,position:{x:100,y:150}}))};
    pane.rerender(geometry);
    expect(pane.result.current.projection).toBe(visible.projection);
    compareCold(pane.result.current,geometry,"moving tied pools reuses the current calculation");
  });
});
