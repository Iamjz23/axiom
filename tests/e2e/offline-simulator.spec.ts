import { test, expect, type Page, type Browser } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { simulate, type Scenario } from "../../web/src/engine/simulate.mjs";
import { simulateRouted, type RoutedSpec } from "../../web/src/engine/routed.mjs";
import { studioTemplate } from "../../web/src/domain/studioTemplates";
import { projectRouted } from "../../web/src/domain/routedProjection";
import { fromGraphPayload } from "../../web/src/domain/snapshot";

const canary = "PRIVATE_SHOULD_NOT_SHIP";
const attack = canary + "</script><script>alert(1)</script>";
const num = (n: number | bigint) => n.toLocaleString("en-CA");
function cents(value: string | null | undefined) {
  if (value == null) return "Unknown";
  const amount = BigInt(value);
  const magnitude = amount < 0n ? -amount : amount;
  return (amount < 0n ? "−" : "") + "CAD " + num(magnitude / 100n) + "." + String(magnitude % 100n).padStart(2, "0");
}

// Use the mounted production build, the real privacy handshake and its actual
// browser download. Open the result in a fresh, disconnected browser context.
async function openFile(page: Page, browser: Browser, check: (offline: Page, packet: any) => Promise<void>) {
  const receipt = page.waitForResponse((r) => r.url().endsWith("/studio-export/prepare"));
  const download = page.waitForEvent("download", { timeout: 12000 });
  await page.locator("#open-export").click();
  await page.locator("#walk-simulator").click();
  const file = await download;
  const { token, generation_id } = await (await receipt).json();
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const html = await readFile(path, "utf8");
  for (const secret of [canary, token, generation_id, "ap-split", "ap-reviewer", "alert(1)"]) {
    expect(html.includes(secret)).toBe(false);
  }
  const context = await browser.newContext({ offline: true, serviceWorkers: "block", viewport: { width: 1280, height: 900 } });
  try {
    const offline = await context.newPage();
    const issues: string[] = [];
    offline.on("request", (r) => { if (!r.url().startsWith("file:") || r.resourceType() !== "document") issues.push(r.url()); });
    offline.on("console", (event) => { if (event.type() === "error") issues.push(event.text()); });
    offline.on("pageerror", (e) => issues.push(e.message));
    await offline.goto(pathToFileURL(path).href);
    await expect(offline.locator("#served")).toBeVisible();
    const packet = JSON.parse((await offline.locator("#packet").textContent())!);
    const engine = "steps" in packet.current ? "simulate" : "routed";
    const code = (await readFile("web/src/engine/" + engine + ".mjs", "utf8")).replace(/\r\n?/g, "\n");
    expect(html.includes('<script type="module">' + code)).toBe(true);
    await check(offline, packet);
    for (const width of [640, 320]) {
      await offline.setViewportSize({ width, height: 650 });
      await offline.locator("summary").click();
      expect(await offline.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    expect(issues).toEqual([]);
    // A changed payload must not drive a valid-looking result.
    const changed = html.replace('"requestedUnits":', '"ignored":42,"requestedUnits":');
    expect(changed === html).toBe(false);
    const corrupt = test.info().outputPath("corrupt.html");
    await writeFile(corrupt, changed);
    await offline.goto(pathToFileURL(corrupt).href);
    await expect(offline.getByRole("alert")).toContainText("could not be verified");
    await expect(offline.locator("#served")).toHaveCount(0);
  } finally {
    await context.close();
  }
}

async function ap(page: Page) {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  const result = await page.request.post("/api/studio/import", { data });
  expect(result.ok()).toBe(true);
  return result.json();
}

async function show(page: Page, branch: string) {
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  await expect(page.locator("#studio-hud")).toBeVisible();
}

async function compareRouted(page: Page, s: RoutedSpec) {
  const { ledger: l } = simulateRouted(s);
  const range = num(l.completedBounds.min) + "–" + num(l.completedBounds.max);
  const rows = {
    served: (l.completedKnown ? num(l.completed) : range) + " / " + num(l.arrived),
    held: num(l.held), deferred: num(l.deferred), rejected: num(l.rejected),
    unresolved: num(l.capacityUnknown), revenue: cents(l.revenueCents), contribution: cents(l.contributionCents),
  };
  for (const [id, text] of Object.entries(rows)) await expect(page.locator("#" + id)).toHaveText(text);
  for (const p of l.pools) {
    const cap = p.availableSeconds == null ? "Unknown" : num(p.availableSeconds) + " s";
    await expect(page.locator("#load-" + p.id)).toHaveText(num(p.demandSeconds) + " s / " + cap);
  }
}

test("Offline routed file: engine parity through drag, keyboard, exact capacity, reset and stable paired reference", async ({ page, browser }) => {
  const { branch_id } = await ap(page);
  await show(page, branch_id);
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select")).not.toHaveValue(branch_id);
  await page.locator("#quick-team").fill("2");
  await page.locator("#quick-team").press("Enter");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#studio-hud")).toContainText("52.63%");
  await openFile(page, browser, async (p, packet) => {
    expect(packet.comparison).toBe("matched");
    expect(simulateRouted(packet.before).ledger.completed).toBe(9);
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#saved")).toHaveText("10 / 10");
    const s = structuredClone(packet.current);
    await compareRouted(p, s);
    await p.locator("#capacity-p2").fill("1140");
    s.pools[1].availableSeconds = 1140;
    await compareRouted(p, s);
    await p.locator("#exceptions-range").press("ArrowRight");
    s.cases.standard--;
    s.cases.exception++;
    await compareRouted(p, s);
    const slider = p.locator("#exceptions-range");
    const box = (await slider.boundingBox())!;
    await p.mouse.move(box.x + box.width * .31, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width * .88, box.y + box.height / 2, { steps: 6 });
    await p.mouse.up();
    s.cases.exception = Number(await p.locator("#exceptions").inputValue());
    expect(s.cases.exception).toBeGreaterThan(6);
    s.cases.standard = 10 - s.cases.exception;
    await compareRouted(p, s);
    await p.locator("#exception-1").fill("240");
    s.arms.exception[0].seconds = 240;
    await compareRouted(p, s);
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#saved")).toHaveText("10 / 10");
    await p.locator("#reset").press("Enter");
    await compareRouted(p, packet.current);
    if (process.env.AXIOM_STUDIO_SCREENS) await p.screenshot({
      path: join(process.env.AXIOM_STUDIO_SCREENS, "offline-ap.png"), fullPage: true });
  });
});

test("Offline observed file: anonymous arrival sequence, no mix rewrite, fixed unknown authorization and real holds", async ({ page, browser }) => {
  const { branch_id, rev } = await ap(page);
  const { graph } = await (await page.request.get("/api/branches/" + branch_id)).json();
  const split = graph.nodes[2].data;
  split.order = "observed";
  split.observedCases = Array.from({ length: 10 }, (_, i) => ({
    id: canary + i, source: attack, route: i === 0 || i === 4 ? "exception" : "standard",
  }));
  split.holdGate = canary;
  split.holdPlacement = "after_exception";
  split.provenance.observedCases = "observed";
  graph.nodes[4].data.gates = [{ id: canary, reviewer: attack, state: "unknown" }];
  graph.nodes[4].data.title = attack;
  graph.nodes[0].data.unitPriceCents = 3456;
  const put = await page.request.put("/api/branches/" + branch_id, { data: { base_rev: rev, graph } });
  expect(put.ok()).toBe(true);
  await show(page, branch_id);
  const { nodes, edges } = fromGraphPayload(graph);
  const original = simulateRouted(projectRouted(nodes, edges).spec!);
  await openFile(page, browser, async (p, packet) => {
    const s = packet.current;
    expect(s.cases).toEqual(split.observedCases.map(({ route }: { route: string }, i: number) =>
      ({ id: "c" + (i + 1), route })));
    const result = simulateRouted(s);
    expect(result.trace.map((r) => r.disposition)).toEqual(original.trace.map((r) => r.disposition));
    expect(result.ledger.contributionCents).toBe(original.ledger.contributionCents);
    expect(result.ledger.held).toBe(2);
    await expect(p.locator("#volume, #exceptions")).toHaveCount(0);
    await compareRouted(p, s);
    await p.locator("#capacity-p2").fill("0");
    s.pools[1].availableSeconds = 0;
    await compareRouted(p, s);
    await expect(p.locator("#held")).toHaveText("0");
    await expect(p.locator("#deferred")).toHaveText("10");
  });
});

test("Offline serial file: huge exact money, invalid inputs and native keyboard adjustments", async ({ page, browser }) => {
  const data = studioTemplate({ template: "service", lens: "owner_pl", prompt: attack });
  data.graph.nodes[0].data.requestedUnits = 10000;
  data.graph.nodes[0].data.unitPriceCents = 999999999999;
  data.graph.nodes[4].data.availableSeconds = 1000000000;
  const response = await page.request.post("/api/studio/import", { data });
  expect(response.ok()).toBe(true);
  await show(page, (await response.json()).branch_id);
  await openFile(page, browser, async (p, packet) => {
    const s: Scenario = packet.current;
    const check = async () => {
      const result = simulate(s);
      await expect(p.locator("#served")).toHaveText(num(result.feasible!.units) + " / " + num(s.requestedUnits));
      await expect(p.locator("#revenue")).toHaveText(cents(result.feasible!.revenueCents));
      await expect(p.locator("#contribution")).toHaveText(cents(result.feasible!.profitCents));
    };
    await check();
    expect(BigInt(simulate(s).feasible!.revenueCents!)).toBeGreaterThan(BigInt(Number.MAX_SAFE_INTEGER));
    await p.locator("#volume-range").press("ArrowLeft");
    s.requestedUnits--;
    await check();
    await p.locator("#volume").fill("10001");
    await expect(p.locator("#volume")).toHaveAttribute("aria-invalid", "true");
    await p.locator("#volume").blur();
    await expect(p.locator("#volume")).toHaveValue("9999");
    await p.locator("#capacity-p1").fill("345678");
    s.resources[0].availableSeconds = 345678;
    await check();
    await p.locator("#step-2").fill("300");
    s.steps[1].activeSeconds = 300;
    await check();
  });
});

test("Offline merged route: one shared control changes both tails, uncertain capacity is never a zero", async ({ page, browser }) => {
  const { branch_id, rev } = await ap(page);
  const { graph } = await (await page.request.get("/api/branches/" + branch_id)).json();
  const shared = structuredClone(graph.nodes[3]);
  shared.id = "shared";
  shared.data.activeSeconds = 15;
  graph.nodes.push(shared);
  graph.nodes[6].data.availableSeconds = null;
  for (const edge of graph.edges) {
    if (edge.target === "ap-outcome") edge.target = "shared";
  }
  graph.edges.push({ id: "finish", source: "shared", target: "ap-outcome", relation: "flows_to",
    sourceHandle: "volume_out", targetHandle: "volume_in" },
  { id: "shared-pool", source: "ap-reviewer", target: "shared", relation: "uses_resource",
    sourceHandle: "resource_out", targetHandle: "resource_in" });
  const put = await page.request.put("/api/branches/" + branch_id, { data: { base_rev: rev, graph } });
  expect(put.ok()).toBe(true);
  await show(page, branch_id);
  await openFile(page, browser, async (p, packet) => {
    await expect(p.locator("#capacity-p1, #standard-2, #exception-2")).toHaveCount(0);
    await expect(p.locator("#shared-1")).toHaveValue("15");
    const s = packet.current;
    expect(simulateRouted(s).ledger.completedKnown).toBe(false);
    await compareRouted(p, s);
    await p.locator("#shared-1").fill("30");
    s.arms.standard[1].seconds = 30;
    s.arms.exception[1].seconds = 30;
    await compareRouted(p, s);
    await expect(p.locator("#load-p2")).toHaveText("1,500 s / 1,140 s");
  });
});
