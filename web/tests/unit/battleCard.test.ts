// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFHexString, PDFRawStream } from "pdf-lib";
import ap from "../../../fixtures/studio/ap.axiom.json";
import type { WalkSnapshot } from "../../src/api/export";
import { buildBattleCard } from "../../src/domain/battleCard";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { toGraphPayload } from "../../src/domain/snapshot";

function pair(): WalkSnapshot {
  const meta = {
    lens: ap.lens, domain_kpis: ap.domain_kpis, shadow_work: ap.shadow_work,
    node_context: ap.node_context, confidence: ap.confidence,
  };
  const before = structuredClone({ graph: ap.graph, meta }) as unknown as WalkSnapshot["current"];
  const current = structuredClone(before);
  current.graph.nodes.find((n) => n.id === "ap-exception")!.data.activeSeconds = 270;
  return { version: 1, before, current, synthetic: true, comparison: "matched" };
}

async function inspect(input: WalkSnapshot) {
  const bytes = await buildBattleCard(input);
  expect(new TextDecoder().decode(bytes.slice(0, 8))).toBe("%PDF-1.7");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(doc.getPageCount()).toBe(1);
  expect(doc.getTitle()).toBe("AXIOM | Executive Battle Card");
  const page = doc.getPage(0);
  expect(page.getSize()).toEqual({ width: 612, height: 792 });
  expect(page.node.Annots()?.size() ?? 0).toBe(0);
  const objects = doc.context.enumerateIndirectObjects().map(([, obj]) => obj.toString()).join("\n");
  expect(objects).not.toMatch(/\/(?:URI|JavaScript|JS|Launch|OpenAction|EmbeddedFiles|GoToR|RichMedia)\b/);
  const stream = page.node.Contents();
  const refs = stream instanceof PDFArray ? stream.asArray().map((r) => doc.context.lookup(r)) : [stream];
  const parts: string[] = [];
  for (const item of refs) {
    if (!(item instanceof PDFRawStream)) throw new Error("Missing PDF page content");
    const ops = new TextDecoder().decode(decodePDFRawStream(item).decode());
    for (const match of ops.matchAll(/<([a-fA-F0-9]+)>\s*Tj/g)) parts.push(PDFHexString.of(match[1]).decodeText());
  }
  const text = parts.join(" ");
  for (const label of ["Executive Battle Card", "Constraint chain", "Room-killer objections"]) expect(text).toContain(label);
  expect((text.match(/\?/g) ?? []).length).toBeGreaterThanOrEqual(3);
  expect(text).not.toMatch(/undefined|\b(?:NaN|Infinity)\b|BATTLE-TESTED|https?:\/\//i);
  return { bytes, text, objects };
}

describe("Executive Battle Card", () => {
  it("compiles a deterministic one-page paired artifact with the exact engine values and six checks", async () => {
    const input = pair();
    const original = JSON.stringify(input);
    const { bytes, text } = await inspect(input);
    expect(await buildBattleCard(input)).toEqual(bytes);
    expect(JSON.stringify(input)).toBe(original);
    for (const item of ["SYNTHETIC", "Before", "After", "105.26%", "89.47%", "1,020 s", "1,200 s",
      "10 / 0", "9 / 0", "Reviewer time", "Fixed", "120 s", "No approval gate", "Wait", "Rework", "Switching", "Single gate",
      "Shadow work", "Sensitivity", "Needs Price Anchor"]) expect(text).toContain(item);
  });

  it("counts the inserted review step, not just the faster core work, and retains the full price calculation", async () => {
    const input = pair();
    const graph = input.current.graph;
    const node = graph.nodes.find((n) => n.id === "ap-exception")!;
    node.data.activeSeconds = 180;
    const check = { ...node, id: "check", data: { ...node.data, title: "Human draft review", activeSeconds: 23 } };
    graph.nodes.push(check);
    const out = graph.edges.find((e) => e.source === node.id && e.relation === "flows_to")!;
    graph.edges.push({ ...out, id: "bridge", target: check.id });
    out.source = check.id;
    const wire = graph.edges.find((e) => e.target === node.id && e.relation === "uses_resource")!;
    graph.edges.push({ ...wire, id: "assignment", target: check.id });
    graph.nodes.find((n) => n.data.family === "demand")!.data.unitPriceCents = 1295;
    const { text } = await inspect(input);
    for (const value of ["203 s", "23 s of review", "886 s", "77.72%", "254 s", "CAD 116.48"]) expect(text).toContain(value);
    expect(text).not.toContain("Needs Price Anchor");
  });

  it("does not copy free-form strings, private facts, local IDs or object metadata into the PDF", async () => {
    const input = pair();
    for (const side of [input.current, input.before!]) {
      for (const n of side.graph.nodes) {
        n.data.title = "SECRET customer 786";
        n.data.detail = "SECRET source / https://private.test";
        n.data.owner = "SECRET person";
      }
      side.meta!.domain_kpis[0].label = "SECRET metric";
      side.meta!.domain_kpis[1].why_it_matters = "SECRET statement";
    }
    const { text, bytes, objects } = await inspect(input);
    expect(text + objects + new TextDecoder().decode(bytes)).not.toMatch(/SECRET|ap-reviewer|ap-exception|ap-standard|private\.test|Manual PO re-key/);
    const original = pair();
    for (const n of [...original.current.graph.nodes, ...original.before!.graph.nodes]) n.data.title = "SECOND SECRET";
    expect(await buildBattleCard(original)).toEqual(bytes);
  });

  it("identifies stale or unpaired maps without inventing a comparison or a zero-cost result", async () => {
    for (const comparison of ["stale", "unpaired"] as const) {
      const { text } = await inspect({ ...pair(), comparison, before: null, synthetic: false });
      expect(text).toContain("Current");
      expect(text).not.toMatch(/105.26%|SYNTHETIC|Fixed|CAD 0\b/);
      expect(text).toMatch(comparison === "stale" ? /stale/i : /unpaired/i);
    }
  });

  it("keeps serial and uncertain releases distinct and refuses invalid or inconsistent snapshots", async () => {
    const input = pair();
    input.current.graph.nodes.find((n) => n.id === "ap-reviewer")!.data.availableSeconds = null;
    const { text } = await inspect(input);
    expect(text).toContain("0-10 / 0");
    expect(text).toContain("Unknown");
    const serial = await inspect({ ...input, current: { graph: toGraphPayload(seedNodes, seedEdges), meta: null },
      before: null, comparison: "unpaired" });
    expect(serial.text).toContain("6 / N/A");
    expect(serial.text).toContain("72%");
    await expect(buildBattleCard({ ...input, before: null })).rejects.toThrow();
    await expect(buildBattleCard({ ...input, comparison: "stale" })).rejects.toThrow();
    const invalid = pair();
    invalid.current.graph.nodes = [];
    await expect(buildBattleCard(invalid)).rejects.toThrow();
  });
});
