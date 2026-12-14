import { describe, expect, it } from "vitest";
import { projectGraph } from "../../src/domain/project";
import { fromGraphPayload, toGraphPayload } from "../../src/domain/snapshot";
import { quickBarLocks, quickBarValues, editQuickBar, type StudioMeta } from "../../src/domain/studio";
import { studioTemplate } from "../../src/domain/studioTemplates";
import type { BoardNode } from "../../src/domain/types";

const service = () => studioTemplate({ template: "service", lens: "owner_pl", prompt: "" });

describe("assumed Studio starts", () => {
  for (const template of ["service", "enterprise", "role"] as const) {
    it(`starts a real, editable, coverage-tagged ${template} case`, () => {
      const start = studioTemplate({ template, lens: "client_pitch", prompt: "  My case  " });
      expect(start.title).toBe("My case");
      expect(start.graph.schema_version).toBe(2);
      expect(start.lens).toBe("client_pitch");
      expect(new Set(start.domain_kpis.map((k) => k.binding)).size).toBe(2);
      expect(new Set(start.shadow_work.map((w) => w.node_id)).size).toBe(2);
      for (const { id, data } of start.graph.nodes) {
        expect(start.node_context[id].discovery_question).toMatch(/\?$/);
        for (const [key, value] of Object.entries(data)) {
          if (typeof value !== "number" && value !== null) continue;
          expect(start.confidence[id][key].kind).toBe(value === null ? "missing" : "base_rate");
          expect(data.provenance?.[key]).toBe(value === null ? "unknown" : "assumed");
        }
      }
      const { nodes, edges, requestedUnits } = fromGraphPayload(start.graph);
      const projection = projectGraph(nodes, edges, requestedUnits);
      expect(projection.diagnostics).toEqual([]);
      expect(projection.result?.feasible?.units).toBeGreaterThan(0);
      if (template === "role") expect(projection.result?.requested.revenueCents).toBeNull();
      expect(quickBarLocks(nodes, start)).toEqual({});
      expect(quickBarValues(nodes, start).teamSize).toBeGreaterThan(0);
      expect(toGraphPayload(nodes, edges, 2)).toEqual(start.graph);
    });
  }

  it("does not interpret the prompt as evidence or a number", () => {
    const initial = service();
    expect(initial.title.trim()).not.toBe("");
    const prompt = "My business has 400 people and charges $11,000";
    expect(studioTemplate({ template: "service", lens: "role_mastery", prompt }).graph).toEqual(initial.graph);
  });
});

describe("Quick Bar", () => {
  const start = service();
  const { nodes } = fromGraphPayload(start.graph);
  const meta: StudioMeta = start;
  it("only edits the bound staff pool and treats entered zeros as data", () => {
    const other: BoardNode = { id: "other", type: "card", position: { x: 0, y: 0 }, data: { family: "constraint", title: "Other", availableSeconds: 12 } };
    const next = editQuickBar([other, ...nodes], meta, { volume: 0, teamSize: 3, priceCents: 0 });
    expect(next[0]).toBe(other);
    expect(next.find((n) => n.id === start.staffing!.constraint_id)?.data.availableSeconds)
      .toBe(start.staffing!.seconds_per_person * 3);
    expect(quickBarValues(next, meta)).toEqual({ volume: 0, teamSize: 3, priceCents: 0 });
    expect(quickBarValues(editQuickBar(next, meta, { priceCents: null }), meta).priceCents).toBeNull();
    expect(quickBarValues(nodes, meta).volume).toBeGreaterThan(0);
  });

  it("never guesses a team size from a legacy capacity or a stale binding", () => {
    expect(quickBarValues(nodes, null).teamSize).toBeNull();
    expect(quickBarLocks(nodes, null).teamSize).toBeTruthy();
    expect(quickBarLocks(nodes, { ...meta, staffing: { constraint_id: "gone", seconds_per_person: 60 } }).teamSize).toBeTruthy();
    expect(() => editQuickBar(nodes, null, { teamSize: 2 })).toThrow();
  });

  it("does not borrow a legacy field observation or claim when a user changes a number", () => {
    const legacy = structuredClone(nodes);
    legacy[0].data.provenance = { requestedUnits: "observed" };
    legacy[0].data.fieldMeta = { requestedUnits: { claimId: "log-original", unit: "orders" } };
    const after = editQuickBar(legacy, null, { volume: 42 })[0].data;
    expect(after.provenance?.requestedUnits).toBe("assumed");
    expect(after.fieldMeta?.requestedUnits).toEqual({ unit: "orders" });
    expect(legacy[0].data.fieldMeta.requestedUnits.claimId).toBe("log-original");
  });

  it("refuses to resize or reorder an observed queue; other edits retain exact cases", () => {
    const routed: BoardNode[] = [...nodes, {
      id: "split", type: "card", position: { x: 0, y: 0 },
      data: { family: "decision", title: "Split", order: "observed", observedCases: [
        { id: "b", route: "unknown", source: "row 2" }, { id: "a", route: "standard" },
      ] },
    }];
    expect(quickBarLocks(routed, meta).volume).toMatch(/observed/i);
    expect(() => editQuickBar(routed, meta, { volume: 4 })).toThrow();
    const next = editQuickBar(routed, meta, { priceCents: 1 });
    expect(fromGraphPayload(toGraphPayload(next, [])).nodes.at(-1)).toMatchObject(routed.at(-1)!);
  });

  it.each([{ volume: -1 }, { volume: 10001 }, { priceCents: 2.5 }, { teamSize: Infinity },
    { priceCents: 10 ** 12 + 1 }, { teamSize: 10 ** 9 }])("rejects invalid input atomically: %o", (input) => {
    expect(() => editQuickBar(nodes, meta, { priceCents: 1, ...input })).toThrow();
    expect(quickBarValues(nodes, meta).priceCents).not.toEqual(1);
  });
});
