import { describe, expect, it } from "vitest";
import AP from "../../../fixtures/studio/ap-plan.graph.json";
import Bike from "../../../fixtures/studio/bike-plan.graph.json";
import legacy from "../../../fixtures/studio/ap.axiom.json";
import oracle from "../../../fixtures/oracles/decision-plan-v1.json";
import { projectPlan } from "../../src/domain/planProjection";
import { previewPlan } from "../../src/domain/planUpgrade";
import { fromBoardPayload, fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { simulatePlan } from "../../src/engine/routedPlan.mjs";

// Independently enumerated outcomes. Never use a generated preview or a second
// solver to generate what we expect the production compiler/replay to do.
type Result = ReturnType<typeof simulatePlan>;
const fresh = (value: unknown = AP) => structuredClone(value) as GraphPayload;
const card = (g: GraphPayload, id: string) => g.nodes.find(n => n.id === id)!.data;
function project(g: GraphPayload) {
  const {nodes, edges, requestedUnits} = fromBoardPayload(g);
  return projectPlan(nodes, edges, requestedUnits);
}
function simulate(g: GraphPayload) {
  const projection = project(g);
  expect(projection.issues).toEqual([]);
  expect(projection.spec).not.toBeNull();
  return simulatePlan(projection.spec!);
}
function ledger(result: Result, expected: string, pools: string[], demand: number[], used: number[]) {
  expect(result.engineVersion).toBe("routed-week/2");
  const { trace, ledger } = result;
  const statuses = trace.map(row => ({
    completed:"C",held:"H",rejected:"R",deferred:"D",capacity_unknown:"?",
  })[row.disposition]).join("");
  expect(statuses).toBe(expected);
  expect(new Set(trace.map(t => t.id)).size).toBe(expected.length);
  expect(ledger).toMatchObject({
    arrived: expected.length, completed: expected.split("C").length-1,
    held: expected.split("H").length-1, rejected: expected.split("R").length-1,
    deferred: expected.split("D").length-1, capacityUnknown:0,
    billedUnits: expected.split("C").length-1, completedKnown:true,
  });
  expect(ledger.pools).toHaveLength(pools.length);
  pools.forEach((id, i) => {
    expect(ledger.pools.find(p => p.id === id)).toMatchObject({demandSeconds:demand[i], usedSeconds:used[i]});
    const charges = trace.flatMap(t => t.attempts).filter(a => a.poolId === id);
    expect(charges.reduce((sum,a) => sum + a.chargedSeconds,0)).toBe(used[i]);
    expect(charges.filter(a => a.status !== "charged").every(a => a.chargedSeconds === 0)).toBe(true);
  });
}
function charges(t: Result["trace"][number]) {
  return oracle.ap.pools.map(id => t.attempts.filter(a => a.poolId === id)
    .reduce((sum, a) => sum + a.chargedSeconds, 0));
}
function observed() {
  const g = fresh();
  for (const [i, id] of ["ap-split", "ap-approval"].entries()) {
    const d = card(g,id);
    delete d.jointCounts;
    d.order = "observed";
    d.observedCases = oracle.ap.observedIds.map((id,j) => ({
      id, route: oracle.ap.observedRoutes[j][i] === "s" ? "standard" : "exception",
    }));
  }
  card(g,"ap-approval").gates![0].state = "pass";
  return g;
}

describe("Graph 3 independent golden observations", () => {
  it("the opt-in helper reproduces the hand fixture, and cannot silently overwrite the original", () => {
    const old = fresh(legacy.graph);
    const view = fromGraphPayload(old);
    const intervention = previewPlan(view.nodes,view.edges,10,2,{
      firstExceptionSeconds:330, filingSeconds:15, signerSeconds:60, signerCapacity:60,
      signerRateCentsPerHour:4200, reviewer:"AP reviewer", approval:"unknown",
      jointCounts:{ss:7,se:1,es:1,ee:1}, secondOrder:"standard_first",
    });
    expect(intervention.graph?.schema_version).toBe(3);
    expect(simulate(intervention.graph!)).toEqual(simulate(fresh()));
    expect(old).toEqual(legacy.graph);
    expect(card(old,"ap-exception").activeSeconds).toBe(360);
    expect(card(fresh(),"ap-exception").provenance?.activeSeconds).toBe("assumed");
    expect(() => fromGraphPayload(fresh())).toThrow();
  });

  for (const key of oracle.ap.runs) it("AP: " + key.name, () => {
    const g = fresh(), answer = oracle.ap;
    card(g,"ap-exception").activeSeconds = key.reviewSeconds;
    card(g,"ap-signer").availableSeconds = key.capacity;
    Object.assign(card(g,"ap-approval").gates![0],{state:key.gate});
    const result = simulate(g);
    ledger(result,key.outcomes,answer.pools,key.demand,key.used);
    expect(result.trace.map(t => t.id)).toEqual(answer.ids);
    expect(result.trace.map(t => t.first[0]+t.second[0])).toEqual(answer.routes);
    expect(result.trace.every(t => t.basis === "scenario")).toBe(true);
    expect(result.ledger).toMatchObject({revenueCents:null,contributionCents:null,labourCents:key.labourCents});
    const numerator = result.ledger.pools.reduce((sum,p) => sum + p.usedSeconds*p.rateCentsPerHour!,0);
    expect(numerator).toBe(key.labourNumerator);
    expect(result.trace.slice(0,7).map(charges)).toEqual(Array(7).fill(answer.standard));
    const eighth = result.trace[7], last = result.trace[9];
    expect(charges(eighth)).toEqual([60,60,key.outcomes[7]==="C" ? 60 : 0]);
    expect(charges(result.trace[8])).toEqual([75,key.reviewSeconds,0]);
    if (key.reviewSeconds === 360) {
      expect(charges(last)).toEqual([60,0,0]);
      expect(last.stopNodeId).toBe("ap-exception");
      expect(last.attempts.at(-1)).toMatchObject({remainingSeconds:300,requiredSeconds:360});
      expect(last.nodeIds).not.toContain("ap-approval");
    } else {
      expect(charges(last)).toEqual([60,330,key.outcomes[9]==="C" ? 60 : 0]);
      if (key.gate !== "pass") {
        for (const row of [eighth,last]) {
          expect(row).toMatchObject({stopNodeId:"ap-approval",gateId:"authorized_release",reviewer:"AP reviewer"});
          expect(row.attempts.some(a => a.poolId === "signer")).toBe(false);
        }
      } else if (key.capacity < 120) {
        expect(last.attempts.at(-1)).toMatchObject({
          status:"deferred", nodeId:"ap-sign", remainingSeconds:key.capacity === 60 ? 0 : 59,
          requiredSeconds:60, chargedSeconds:0,
        });
      }
    }
  });

  for (const key of oracle.ap.sameMargins) it("same margins, overlap " + key.joint.ee, () => {
    const g = fresh(), d = card(g,"ap-approval");
    d.jointCounts = key.joint;
    d.gates![0].state = "pass";
    const result = simulate(g);
    ledger(result,key.outcomes,oracle.ap.pools,[720,1140,120],[720,1140,60]);
    expect(result.trace.find(t=>t.disposition==="deferred")).toMatchObject({
      ordinal:key.ordinal,id:key.deferred,stopNodeId:"ap-sign",
    });
  });

  it("ordered observations override no IDs and never sort by route or pseudonym", () => {
    const g = observed();
    const result = simulate(g);
    ledger(result,oracle.ap.observedOutcomes,oracle.ap.pools,[720,1140,120],[720,1140,60]);
    expect(result.trace.map(t=>t.id)).toEqual(oracle.ap.observedIds);
    expect(result.trace.every(t=>t.basis==="observed")).toBe(true);
    expect(result.trace[2]).toMatchObject({id:"order-AA",disposition:"deferred",stopNodeId:"ap-sign"});
    expect(result.trace[0].disposition).toBe("completed");
    const reverse = observed();
    for (const d of ["ap-split","ap-approval"]) card(reverse,d).observedCases!.reverse();
    const flipped = simulate(reverse);
    expect(flipped.trace.find(t=>t.disposition==="deferred")?.id).toBe("order-Z");
    expect(flipped.ledger.completed).toBe(result.ledger.completed);
  });

  for (const key of oracle.bike.runs) it("shared technician: " + key.name, () => {
    const g = fresh(Bike), answer = oracle.bike;
    Object.assign(card(g,"bike-inspection").gates![0],{state:key.gate});
    card(g,"bike-technician").availableSeconds = key.capacity;
    const result = simulate(g);
    ledger(result,key.outcomes,answer.pools,answer.demand,key.used);
    expect(result.trace.map(t=>t.id)).toEqual(answer.ids);
    expect(result.ledger).toMatchObject({revenueCents:key.revenueCents,
      contributionCents:key.contributionCents, labourCents:key.labourCents});
    const last = result.trace[5];
    expect(last.stopNodeId).toBe(key.lastStop);
    if (key.gate === "unknown") {
      expect(last).toMatchObject({gateId:"qualified_inspection",reviewer:"Qualified service inspector"});
    } else if (key.capacity===1080) {
      expect(last.attempts.map(a=>a.chargedSeconds)).toEqual([30,0]);
      expect(last.attempts.at(-1)?.remainingSeconds).toBe(180);
    } else if (key.capacity===1200) {
      expect(last.attempts.map(a=>a.chargedSeconds)).toEqual([30,300,0]);
    }
  });

  it.each([
    {ss:6,se:1,es:2,ee:1}, // same columns, wrong incoming parents
    {ss:7,se:1,es:2,ee:0}, // same parent counts, wrong second-stage totals
    {ss:7.5,se:.5,es:.5,ee:1.5}, {ss:9,se:-1,es:-1,ee:3},
    {ss:7,se:1,es:1,ee:Number.MAX_SAFE_INTEGER+1}, null,
  ])("rejects a non-conserving or invented allocation %#", joint => {
    const graph = fresh();
    card(graph,"ap-approval").jointCounts = joint;
    const projection = project(graph);
    expect(projection.spec).toBeNull();
    expect(projection.issues.length).toBeGreaterThan(0);
  });

  it.each(["ap-demand","ap-outcome"])("does not narrow a global refusal on %s into a local hold", id => {
    const g = fresh();
    card(g,id).gates = [{id:"authorized_release", state:"fail"}];
    expect(project(g).spec).toBeNull();
  });

  it.each(["missing","swapped","duplicate","whitespace","conflicting","different","one-sided"])(
    "rejects %s observed identity instead of reconstructing from counts", kind => {
      const g = observed();
      const a = card(g,"ap-split"), b=card(g,"ap-approval");
      const rows=b.observedCases!;
      if(kind==="missing") rows.pop();
      if(kind==="whitespace") rows[1].id=a.observedCases![1].id=" " + rows[2].id;
      if(kind==="swapped") [rows[1],rows[2]]=[rows[2],rows[1]];
      if(kind==="duplicate") rows[1].id=a.observedCases![1].id=rows[2].id;
      if(kind==="conflicting") b.jointCounts={ss:6,se:2,es:2,ee:0};
      if(kind==="different") rows[1].id="not-in-first";
      if(kind==="one-sided") { b.order="standard_first";delete b.observedCases; }
      expect(project(g).spec).toBeNull();
    });
});
