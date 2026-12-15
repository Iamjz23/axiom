import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { CardData } from "../../src/domain/types";
import { liability } from "../../src/domain/liability";
import { projectProbe, runProbe, pinRecipe, type ProbeBoard, type ProbeFault, type ProbePin } from "../../src/domain/probe";

const source = fromGraphPayload(ap.graph as GraphPayload);
function available(changes: Record<string, Partial<CardData>> = {}) {
  const overrides: Record<string, Partial<CardData>> = { "ap-reviewer": { availableSeconds: 3600 }, ...changes };
  return projectProbe(source.nodes.map((n) => ({ ...n, data: { ...n.data, ...overrides[n.id] } })), source.edges, 10);
}
const fault = (kind: ProbeFault["kind"], node_id = "ap-reviewer"): ProbeFault => ({ kind, node_id });
const half = fault("half_capacity");
const load = fault("load_40", "ap-demand");
const clerk = fault("half_capacity", "ap-clerk");
function pin(board: ProbeBoard, ...faults: ProbeFault[]): ProbePin {
  const recipe = pinRecipe(runProbe(board, faults)!, 4);
  return { ...recipe, id: "pin-" + recipe.result_digest, branch_id: "child" };
}
const score = (board: ProbeBoard, pins = [pin(board, half), pin(board, load)], owner: string | null = "AP lead") =>
  liability(board, pins, "child", 4, owner);

describe("Candidate liability gate", () => {
  it("certifies only two distinct, replayed and relevant faults without claiming price or field proof", () => {
    const board = available();
    expect(board.derived.routedRun?.result.ledger.revenueKnown).toBe(false);
    expect(score(board)).toMatchObject({ status: "BATTLE-TESTED", count: 2 });
    expect(score(board).criterion).toMatch(/modeled/i);
    expect(score(board).criterion).toMatch(/eligible/i);
    expect(score(board).criterion).toMatch(/hold/i);
    expect(score(board).criterion).toMatch(/cost/i);
    expect(JSON.stringify(score(board))).not.toContain("AP lead");
    for (const owner of [null, "", "    "]) expect(score(board, undefined, owner).status).toBe("UNPROVEN");
  });

  it("never double-counts a fault or turns a stack into evidence", () => {
    const board = available();
    const one = pin(board, half);
    expect(score(board, [one, one, pin(board, clerk), pin(board, half, load)])).toMatchObject({
      status: "UNPROVEN", count: 1,
    });
  });

  it("requires an exact child, revision, engine, library and numerical replay", () => {
    const board = available();
    const one = pin(board, half);
    for (const edit of [
      { branch_id: "parent" }, { base_rev: 3 }, { engine_version: "wrong" }, { library_version: "wrong" },
      { result_digest: "aaaaaaaaaaaaaaaa" }, { faults: [clerk] },
    ]) expect(score(board, [{ ...one, ...edit }, pin(board, load)]).status).toBe("UNPROVEN");
    const other = available({ "ap-reviewer": { availableSeconds: 3601 } });
    expect(score(other, [one, pin(board, load)]).status).toBe("UNPROVEN");
  });

  it("rejects a blocked original, a new service loss, and unsupported/unknown inputs", () => {
    expect(score(available({ "ap-reviewer": { availableSeconds: 1140 } })).status).toBe("UNPROVEN");
    expect(score(available({ "ap-reviewer": { availableSeconds: 1900 } })).status).toBe("UNPROVEN");
    const board = available();
    for (const test of ["reviewer_absent", "missing_capacity", "malformed_capacity"] as const) {
      expect(score(board, [pin(board, load), pin(board, fault(test))]).status).toBe("UNPROVEN");
    }
  });

  it("does not award credit for halving an idle pool", () => {
    const base = available();
    const template = base.nodes.find((n) => n.id === "ap-clerk")!;
    const idle = { ...template, id: "idle-card", data: { ...template.data, resourceId: "unused" } };
    const board = projectProbe([...base.nodes, idle], base.edges, 10);
    const idlePin = pin(board, fault("half_capacity", "idle-card"));
    expect(score(board, [pin(board, load), idlePin])).toMatchObject({ status: "UNPROVEN", count: 1 });
  });

  it("rejects cohort growth that exercises no eligible route and charges no extra work", () => {
    const base = available({
      "ap-split": { holdGate: "approval", holdPlacement: "before_exception" },
      "ap-exception": { gates: [{ id: "approval", state: "fail" }] },
    });
    const board = projectProbe(base.nodes.filter((n) => n.id !== "ap-intake"),
      base.edges.filter((e) => e.target !== "ap-intake").map((e) => e.source === "ap-intake"
        ? { ...e, source: "ap-demand" } : e), 10);
    const unchanged = pin(board, fault("coupled_mix", "ap-split"));
    expect(score(board, [pin(board, half), unchanged])).toMatchObject({ status: "UNPROVEN", count: 1 });
  });

  it("keeps declared missing-classification holds and named permission failures, never unknown authorization", () => {
    const controls: Record<string, Partial<CardData>> = {
      "ap-split": { standardCases: 7, missingCases: 1, holdGate: "approval", holdPlacement: "before_exception" },
      "ap-exception": { gates: [{ id: "approval", state: "fail" }] },
    };
    const board = available(controls);
    expect(board.derived.routedRun?.result.ledger).toMatchObject({ completed: 7, held: 1, rejected: 2 });
    expect(score(board).status).toBe("BATTLE-TESTED");
    const ordinary = board.derived.routedRun!.result.trace.find((row) => row.disposition === "completed")!;
    const rejected = board.derived.routedRun!.result.trace.find((row) => row.disposition === "rejected")!;
    // A swapped release leaves aggregate throughput intact. The gate must check the actual arm.
    ordinary.disposition = "rejected";
    rejected.disposition = "completed";
    expect(score(board).status).toBe("UNPROVEN");
    const ambiguous = available({ ...controls, "ap-exception": { gates: [{ id: "approval", state: "unknown" }] } });
    expect(score(ambiguous).status).toBe("UNPROVEN");
    const passing = available({ ...controls, "ap-exception": { gates: [{ id: "approval", state: "pass" }] } });
    expect(score(passing, [pin(passing, load), pin(passing, fault("delayed_approval", "ap-split"))]).status).toBe("UNPROVEN");
  });

  it("supports serial boards only when all volume fits and every gate is known passing", () => {
    const nodes = seedNodes.map((n) => n.id === "operator-pool" ? { ...n, data: { ...n.data, availableSeconds: 12000 } } : n);
    const board = projectProbe(nodes, seedEdges, 6);
    const one = pin(board, fault("load_40", "demand"));
    expect(score(board, [one, pin(board, fault("half_capacity", "operator-pool"))]).status).toBe("BATTLE-TESTED");
    expect(score(board, [one, pin(board, fault("delayed_approval", "print"))]).status).toBe("UNPROVEN");
  });
});


import { studyOptions } from "../../src/domain/optionStudy";
import { toGraphPayload } from "../../src/domain/snapshot";
import { ghostOptions } from "../../src/domain/synthesis";

it("compound option cells supply zero saved-fault credit and cannot supply missing fallback ownership",()=>{
  const board=available(), graph=toGraphPayload(board.nodes,board.edges,2);
  const pins=[pin(board,load)];
  const original=structuredClone(pins);
  const study=studyOptions(graph,{version:1,volume:10,detail:true,rounding:"retained_floor_v1",
    binding:{blueprintId:"bp",branchId:"child",revision:4,preview:false,session:1,sequence:1,graphVersion:2,
      evidenceGeneration:"0",policyGeneration:"1",computationDigest:board.derived.digest!},
    objective:{target:10,burdenPools:["reviewer"],mandatory:["service"]},
    alternatives:[{id:"manual",kind:"ghost",input:ghostOptions(board,"ap-exception")[0]}],
    stresses:[{id:"cut",kind:"capacity",poolId:"reviewer",cutBps:500,basis:"candidate",relevance:0},
      {id:"mix",kind:"mix",exceptions:3,relevance:1}]});
  expect(study).toMatchObject({complete:true,scheduledCells:6});
  expect(pins).toEqual(original);
  expect(score(board,pins)).toMatchObject({status:"UNPROVEN",count:1});
  expect(score(board,[...pins,pin(board,half)],null).status).toBe("UNPROVEN");
  expect(score(board,[...pins,pin(board,half)])).toMatchObject({status:"BATTLE-TESTED",count:2});
  expect(JSON.stringify(study)).not.toMatch(/result_digest|BATTLE-TESTED|pin_id|library_version/);
});
