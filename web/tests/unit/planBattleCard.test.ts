// @vitest-environment node
import { describe, expect, it } from "vitest";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFHexString, PDFRawStream } from "pdf-lib";
import ap from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import sequential from "../../../fixtures/studio/ap-plan.graph.json";
import legacy from "../../../fixtures/studio/ap.axiom.json";
import type { GraphPayload } from "../../src/domain/snapshot";
import type { WalkSnapshot } from "../../src/api/export";
import { projectPlanWalk } from "../../src/domain/planComparison";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import { buildBattleCard } from "../../src/domain/battleCard";

function packet(source: unknown = ap, pair = false): WalkSnapshot {
  const current = { graph: structuredClone(source) as GraphPayload, meta: null };
  return { version: 2, current, before: pair ? structuredClone(current) : null,
    synthetic: true, comparison: pair ? "matched" : "unpaired" };
}

function field(snapshot: WalkSnapshot, id: string) {
  return snapshot.current.graph.nodes.find(node => node.id === id)!.data;
}

function retry(outcome: "fail" | "pass" | "unknown", signer: number, translator: number) {
  const data = packet();
  field(data, "ap-sign").retryEvents = [
    { ordinal: 8, caseId: "se-1", trigger: "verification_failed", secondOutcome: outcome },
  ];
  field(data, "ap-signer").availableSeconds = signer;
  field(data, "ap-translator").availableSeconds = translator;
  return data;
}

async function read(snapshot: WalkSnapshot) {
  const bytes = await buildBattleCard(snapshot);
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  expect(doc.getTitle()).toBe("AXIOM | Executive Battle Card");
  expect(doc.getPageCount()).toBe(1);
  const page = doc.getPage(0);
  expect(page.getSize()).toEqual({ width: 612, height: 792 });
  expect(page.node.Annots()?.size() ?? 0).toBe(0);
  const objects = doc.context.enumerateIndirectObjects().map(([, obj]) => obj.toString()).join("\n");
  expect(objects).not.toMatch(/\/(?:URI|JavaScript|JS|Launch|OpenAction|EmbeddedFiles|GoToR|RichMedia)\b/);
  const stream = page.node.Contents();
  const refs = stream instanceof PDFArray ? stream.asArray().map((r) => doc.context.lookup(r)) : [stream];
  const parts: string[] = [];
  for (const item of refs) {
    if (!(item instanceof PDFRawStream)) throw new Error("No page content");
    const ops = new TextDecoder().decode(decodePDFRawStream(item).decode());
    for (const match of ops.matchAll(/<([a-fA-F0-9]+)>\s*Tj/g)) parts.push(PDFHexString.of(match[1]).decodeText());
  }
  const text = parts.join(" ");
  expect((text.match(/\?/g) ?? []).length).toBeGreaterThanOrEqual(3);
  expect(objects + text + new TextDecoder().decode(bytes)).not.toMatch(
    /SECRET|private\.test|https?:\/\/|undefined|\b(?:NaN|Infinity)\b|BATTLE-TESTED|ap-approval|ap-sign|AP reviewer|bike-Z|se-1|authorized_release/i,
  );
  return { bytes, text };
}

describe("advanced Battle Card", () => {
  it("decodes real gate stops vs planned load without a phantom debit", async () => {
    const data = packet(sequential);
    const { text } = await read(data);
    for (const token of ["8 / 2", "10 of 10", "1,860 s", "200%", "Case #8", "Authority not confirmed",
      "120 s planned", "60 s available", "0 s charged", "Needs Price Anchor"]) expect(text).toContain(token);
    expect(text).not.toMatch(/Attempt 2|Retry passed|CAD 0|Withheld/);
    field(data, "ap-approval").gates![0].state = "fail";
    const rejected = await read(data);
    expect(rejected.text).toContain("Authority refused");
    expect(rejected.text).toContain("2 rejected");
  });

  it("shows the exact failed joint claims, prior work and no unrelated case or private labels", async () => {
    const data = packet();
    const original = JSON.stringify(data);
    const { text, bytes } = await read(data);
    expect(await buildBattleCard(data)).toEqual(bytes);
    expect(JSON.stringify(data)).toBe(original);
    for (const token of ["Completed / held", "9 / 0", "1,940 s", "10 of 10", "200%", "Case #10", "390 s",
      "60 s 60 s 0 s Withheld", "20 s 0 s 0 s Short", "1 deferred", "40 s planned", "20 s available", "20 s charged",
      "20 s above capacity", "No partial charge", "7 standard twice", "1 both"]) {
      expect(text).toContain(token);
    }
    for (const node of data.current.graph.nodes) {
      node.data.title = "SECRET";
      node.data.owner = "SECRET owner";
      node.data.detail = "https://private.test/SECRET";
    }
    field(data, "ap-approval").gates![0].reviewer = "SECRET authority";
    await read(data);
  });

  it("compares the same cohort and reports changed cases without a savings claim", async () => {
    const data = packet(ap, true);
    field(data, "ap-translator").availableSeconds = 40;
    const { text } = await read(data);
    for (const token of ["Before: 9 / 0", "10 / 0", "2,020 s", "Before: 1,940 s", "Before: 200%", "1 gained", "0 lost", "Translator capacity: 20 s to 40 s", "No margin"]) {
      expect(text).toContain(token);
    }
    expect(text).not.toContain("Unpaired");
  });

  it("keeps unknown capacity, incomplete reach and stale comparisons distinct", async () => {
    const data = packet();
    data.comparison = "stale";
    data.synthetic = false;
    field(data, "ap-reviewer").availableSeconds = null;
    // Unknown reviewer work could be followed by filing on the same
    // clerk pool as intake. Only the first debit is confirmed.
    const { trace } = projectPlanWalk(data).current.result;
    expect(trace[0].attempts.map(a => [a.status, a.chargedSeconds])).toEqual([["charged", 60], ["capacity_unknown", 0]]);
    expect(trace.slice(1).every(r => r.attempts.length === 1 &&
      r.attempts[0].status === "capacity_unknown" && !r.attempts[0].chargedSeconds)).toBe(true);
    const { text } = await read(data);
    for (const token of ["stale", "0-10 / 0", "Unknown", "10 unresolved", ">=60 s", ">=1 reached", "Reach unknown", "No before map"]) expect(text).toContain(token);
    expect(text).not.toMatch(/Reached decision 2 0 of 10|SYNTHETIC|gained|Before: /);
  });

  it("shows an ordered retry workload, not an extra case", async () => {
    const { text } = await read(packet(bike));
    for (const token of ["Ordered", "5 / 0", "6 of 6", "Case #4", "330 s", "Retries: 1", "1 deferred"]) expect(text).toContain(token);
  });

  it.each([
    ["pass", 20, "Retry deferred", "8 / 0", "200 s"],
    ["fail", 60, "Retry exhausted", "9 / 1", "280 s"],
    ["unknown", 60, "Retry unconfirmed", "9 / 1", "280 s"],
    ["pass", 60, "Retry passed", "10 / 0", "280 s"],
  ] as const)("uses the witnessed second attempt only (%s, capacity %i)", async (outcome, cap, message, count, used) => {
    const { text } = await read(retry(outcome, 180, cap));
    for (const token of [message, count, used, "Attempt 2", "Case #8", "Retries: 1"]) expect(text).toContain(token);
    if (cap === 20) expect(text).not.toContain("Retry passed");
  });

  it("does not fabricate throughput or cash when a prior stop prevents either decision", async () => {
    const data = packet();
    field(data, "ap-clerk").availableSeconds = 0;
    field(data, "ap-demand").unitPriceCents = 500;
    const { text } = await read(data);
    for (const token of ["0 of 10", "10 deferred", "0 s", "No capacity", "CAD 0"]) expect(text).toContain(token);
    expect(text).not.toContain("Needs Price Anchor");
  });

  it("charges only the confirmed work when one pool is unknown", async () => {
    const data = packet();
    field(data, "ap-translator").availableSeconds = null;
    const { text } = await read(data);
    for (const token of ["8-10 / 0", "2 unresolved", "Case #8", "Unconfirmed", "20 s Unknown 0 s Unknown"]) {
      expect(text).toContain(token);
    }
    field(data, "ap-signer").availableSeconds = 59;
    const stopped = await read(data);
    expect(stopped.text).toContain("60 s 59 s 0 s Short");
    expect(stopped.text).toContain("20 s Unknown 0 s Withheld");
    expect(stopped.text).toContain("2 deferred");
  });

  it("can render all four pre-debit claims on one page without truncation", async () => {
    const data = packet();
    const extras = field(data, "ap-sign").extraResources!;
    extras.push({ resourceId: "clerk", activeSeconds: 1, rateCentsPerHour: 2200 },
      { resourceId: "reviewer", activeSeconds: 1, rateCentsPerHour: 3800 });
    field(data, "ap-reviewer").availableSeconds = 1200;
    const { text } = await read(data);
    expect(text).toContain("Case #10 / deferred");
    expect(text.match(/Withheld/g)).toHaveLength(3);
    expect(text).toContain("Reviewer 1 s 59 s 0 s Withheld");
    expect(text).toContain("Clerk 1 s 479 s 0 s Withheld");
  });

  it("refuses legacy wrapping, unlike versions, different joint cohorts and different authority", async () => {
    const a = packet(ap, true);
    await expect(buildBattleCard({ ...a, version: 1 })).rejects.toThrow();
    await expect(buildBattleCard(packet(legacy.graph))).rejects.toThrow();
    await expect(buildBattleCard({ ...a, before: packet(sequential).current })).rejects.toThrow();
    field(a, "ap-approval").jointCounts = { ss: 6, se: 2, es: 2, ee: 0 };
    await expect(buildBattleCard(a)).rejects.toThrow();
    const b = packet(ap, true);
    field(b, "ap-approval").gates![0].state = "unknown";
    await expect(buildBattleCard(b)).rejects.toThrow();
  });
});

describe("V1.5 advanced artifacts", () => {
  it("blocks the same ordered cases with a different owner from both portable projections", async () => {
    const data = packet(ap, true);
    field(data, "ap-demand").decisionOwner = "SECRET other owner";
    const results = await Promise.allSettled([buildBattleCard(data), compileOfflineSimulator(data)]);
    expect(results.map(r => r.status)).toEqual(["rejected", "rejected"]);
    const { text } = await read({ ...data, before: null, comparison: "unpaired" });
    expect(text).not.toContain("Matched parent");
  });
  it("displays matched parent scope and currency without inferring an owner or measured use", async () => {
    const data = packet(ap, true);
    for (const b of [data.current, data.before!]) delete b.graph.nodes.find(n => n.id === "ap-demand")!.data.decisionOwner;
    const { text } = await read(data);
    expect(text).toContain("Matched parent");
    expect(text).toContain("CAD");
    expect(text).not.toMatch(/verified authority|actual approval/);
  });
});
