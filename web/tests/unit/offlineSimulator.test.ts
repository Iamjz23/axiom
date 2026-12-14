// @vitest-environment node
import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import type { WalkSnapshot } from "../../src/api/export";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import { studioTemplate } from "../../src/domain/studioTemplates";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectRouted } from "../../src/domain/routedProjection";
import { simulateRouted, ROUTED_ENGINE_VERSION } from "../../src/engine/routed.mjs";
import { simulate, ENGINE_VERSION } from "../../src/engine/simulate.mjs";
import routed from "../../src/engine/routed.mjs?raw";
import serial from "../../src/engine/simulate.mjs?raw";

function fixture(route = true): WalkSnapshot {
  const graph = route ? structuredClone(ap.graph) as GraphPayload :
    studioTemplate({ template: "service", lens: "owner_pl", prompt: "" }).graph;
  return { version: 1, current: { graph, meta: null }, before: null, comparison: "unpaired", synthetic: true };
}
function packet(html: string) {
  const body = html.match(/<script id="packet" type="application\/json">([^<]*)<\/script>/)![1];
  return JSON.parse(body);
}
function card(walk: WalkSnapshot, id: string) {
  return walk.current.graph.nodes.find((n) => n.id === id)!.data;
}
function liveTrace(walk: WalkSnapshot) {
  const { nodes, edges } = fromGraphPayload(walk.current.graph);
  return simulateRouted(projectRouted(nodes, edges).spec!).trace;
}
async function digest(text: string) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...bytes));
}

describe("single-file offline simulator", () => {
  it.each([true, false])("ships the untouched engine with verifiable CSP, no external dependencies (%s)", async (route) => {
    const snapshot = fixture(route);
    const html = await compileOfflineSimulator(snapshot);
    expect(await compileOfflineSimulator(snapshot)).toBe(html);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/unsafe-inline|unsafe-eval|\b(?:src|href)=|https?:\/\/|fetch\(|localStorage|sessionStorage|indexedDB|new Function\(|innerHTML/);
    expect(html.match(/<script\b/g)).toHaveLength(2);
    const engine = (route ? routed : serial).replace(/\r\n?/g, "\n");
    const script = html.match(/<script type="module">([\s\S]+?)<\/script>/)![1];
    const css = html.match(/<style>([\s\S]+?)<\/style>/)![1];
    expect(script.startsWith(engine)).toBe(true);
    expect(html).toContain("script-src 'sha256-" + await digest(script) + "'");
    expect(html).toContain("style-src 'sha256-" + await digest(css) + "'");
    expect(packet(html)).toMatchObject({ version: 1, engine: route ? ROUTED_ENGINE_VERSION : ENGINE_VERSION,
      engineSha256: await digest(engine), before: null, synthetic: true });
  });
  it("retains AP release and exact charges but not raw graph labels, source refs or customer aliases", async () => {
    const w = fixture();
    const secret = "CLIENT_PRIVATE_" + "</script><script>alert(1)</script>&\u2028\u2029";
    const split = card(w, "ap-split");
    split.observedCases = Array.from({ length: 10 }, (_, i) => ({
      id: "case-PRIVATE-" + i, route: i < 2 ? "exception" : "standard", source: secret,
    }));
    split.order = "observed";
    split.holdGate = "internal-approval";
    split.holdPlacement = "after_exception";
    const step = card(w, "ap-exception");
    step.title = secret;
    step.gates = [{ id: split.holdGate, state: "unknown", sourceId: "secret-document", reviewer: secret }];
    const before = JSON.stringify(w);
    const html = await compileOfflineSimulator(w);
    expect(JSON.stringify(w)).toBe(before);
    expect(html).not.toMatch(/PRIVATE|ap-exception|clerk|internal-approval|secret-document|alert\(1\)|Review matched invoices|Invoices arriving/);
    const spec = packet(html).current;
    expect(spec.cases).toEqual(split.observedCases.map((row, i) => ({ id: "c" + (i + 1), route: row.route })));
    expect(spec.hold).toEqual({ gateId: "g1", placement: "after_exception", reason: "authority not confirmed" });
    expect(simulateRouted(spec).trace[0].reason).toBe("authority not confirmed");
    expect(simulateRouted(spec).trace[0].reason).toBe(liveTrace(w)[0].reason);
    expect(simulateRouted(spec).ledger).toMatchObject({ completed: 7, held: 2, deferred: 1 });
  });
  it("preserves unknown capacity bounds, missing policy, arrival order, rejected and deferred cases", async () => {
    const w = fixture();
    Object.assign(card(w, "ap-split"), { order: "interleaved", standardCases: 7, missingCases: 1 });
    card(w, "ap-reviewer").availableSeconds = null;
    const spec = packet(await compileOfflineSimulator(w)).current;
    expect(spec.missing.disposition).toBe("hold");
    expect(spec.order).toBe("interleaved");
    expect(simulateRouted(spec).ledger).toMatchObject({ completedKnown: false,
      completedBounds: { min: 0, max: 9 }, held: 1, contributionCents: null });
    expect(simulateRouted(spec).trace.at(-1)?.reason).toBe("triage attribute missing");
    expect(simulateRouted(spec).trace.at(-1)?.reason).toBe(liveTrace(w).at(-1)?.reason);
    card(w, "ap-reviewer").availableSeconds = 1140;
    card(w, "ap-outcome").gates = [{ id: "secret", state: "fail" }];
    expect(simulateRouted(packet(await compileOfflineSimulator(w)).current).ledger.rejected).toBeGreaterThan(0);
  });
  it("keeps an exact independent reference and fixed money well above the Number boundary", async () => {
    const w = fixture(false);
    Object.assign(card(w, "demand"), { requestedUnits: 10_000, unitPriceCents: 999_999_999_999 });
    card(w, "capacity").availableSeconds = 1e9;
    w.before = structuredClone(w.current);
    w.comparison = "matched";
    card(w, "check").activeSeconds = 8;
    const payload = packet(await compileOfflineSimulator(w));
    expect(payload.before.steps[0].activeSeconds).toBe(240);
    expect(payload.current.steps[0].activeSeconds).toBe(8);
    expect(simulate(payload.current).feasible?.revenueCents).toBe("9999999999990000");
    expect(simulate(payload.current).feasible?.profitCents).not.toBe(simulate(payload.before).feasible?.profitCents);
  });
  it("distinguishes absent costs from unknown and does not soften fail or unknown gates", async () => {
    const w = fixture();
    card(w, "ap-demand").unitPriceCents = 125;
    const model = async () => packet(await compileOfflineSimulator(w)).current;
    expect(await model()).not.toHaveProperty("variableCentsPerUnit");
    expect(simulateRouted(await model()).ledger.contributionCents).not.toBeNull();
    card(w, "ap-outcome").variableBasis = "unknown";
    expect((await model()).variableCentsPerUnit).toBeNull();
    expect(simulateRouted(await model()).ledger.contributionCents).toBeNull();
    const s = fixture(false);
    card(s, "check").gates = [{ id: "permission", state: "unknown" }];
    expect(simulate(packet(await compileOfflineSimulator(s)).current).feasible).toBeNull();
    card(s, "check").gates![0].state = "fail";
    expect(simulate(packet(await compileOfflineSimulator(s)).current).feasible?.units).toBe(0);
  });
  it("refuses a stale baseline masquerading as matched, invalid route data or unsupported snapshots", async () => {
    const w = fixture();
    for (const bad of [{ ...w, version: 2 }, { ...w, before: w.current }, { ...w, comparison: "matched" },
      { ...w, comparison: "stale", before: w.current }]) {
      await expect(compileOfflineSimulator(bad as WalkSnapshot)).rejects.toThrow();
    }
    const stale = packet(await compileOfflineSimulator({ ...w, comparison: "stale" }));
    expect(stale.before).toBeNull();
    expect(stale.comparison).toBe("stale");
    card(w, "ap-split").exceptionCases = 11;
    await expect(compileOfflineSimulator(w)).rejects.toThrow();
    const broken = fixture(false);
    broken.current.graph.edges = [];
    await expect(compileOfflineSimulator(broken)).rejects.toThrow();
  });
});
