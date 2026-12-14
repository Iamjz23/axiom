import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 }, reducedMotion: "reduce" });

async function fixture(page: Page, reviews: "opposed" | "unknown" | "none" = "opposed") {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  const created = await page.request.post("/api/studio/import", { data });
  expect(created.ok()).toBeTruthy();
  const { branch_id, rev } = await created.json();
  const path = "/api/branches/" + branch_id;
  const read = async () => (await page.request.get(path)).text();
  const { graph, blueprint_id } = JSON.parse(await read());
  const sources: string[] = [];
  if (reviews !== "none") {
    for (const [i, quote] of [
      "Exception reviews stayed under six minutes.", "One exception took seven minutes.",
    ].entries()) {
      const saved = await page.request.post("/api/blueprints/" + blueprint_id + "/sources", {
        data: { title: "Test record " + (i + 1), text: quote, share_scope: "shareable" },
      });
      expect(saved.ok()).toBeTruthy();
      const { id } = await saved.json();
      sources.push(id);
      const locate = await page.request.post("/api/sources/" + id + "/locate", {
        data: { start: 0, end: quote.length, quote },
      });
      const found = await locate.json();
      expect(found.status).toEqual("matched");
      const key = "review-" + i;
      graph.nodes.push({
        id: key, type:"card", position: { x: i ? 1240 : 585, y: 535 },
        data: { family:"evidence", title:i ? "Timed exception" : "Review estimate",
          sourceId:id, sourceStart:found.span.start, sourceEnd:found.span.end,
          sourceSha256:found.source_sha256, quote, reviewer:"SYNTHETIC_REVIEWER",
          review:i ? "contradicted" : reviews === "opposed" ? "supported" : "unresolved",
          subject:"PO review", period:i && reviews === "unknown" ? "Week 2" : "Week 1",
          units:"seconds", eligibility:"Exceptions", direction:"Under six minutes" },
      });
      graph.edges.push({
        id:"link-" + i, source:key, target:"ap-exception", relation:"attaches_evidence",
        sourceHandle:"evidence_out", targetHandle:"evidence_in",
      });
    }
    const response = await page.request.put(path, { data:{base_rev:rev, graph} });
    expect(response.ok()).toBeTruthy();
  }
  const before = await read();
  const calls: string[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && req.url().includes("/api/")) calls.push(new URL(req.url()).pathname);
  });
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  return { path, read, before, sources, calls };
}

async function shot(page: Page, file: string) {
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path: join(process.env.AXIOM_STUDIO_SCREENS, file + ".png"), animations: "disabled",
  });
}
const selectStep = (page: Page) => page.locator('[data-id="ap-exception"] article').press("Enter");

test("Check the chosen claim: anchor, contrary reviewer and next question, no other calls or writes", async ({ page }) => {
  const { path, calls, read, before, sources } = await fixture(page);
  await selectStep(page);
  const check = page.locator("#claim-run");
  await expect(check).toBeDisabled();
  await page.locator("#claim-choice").selectOption("1");
  expect(calls).toEqual([]);
  await check.press("Enter");
  const result = page.locator("#claim-finding");
  await expect(result).toHaveAttribute("data-finding", "counterevidence");
  await expect(result).toContainText("Quote located");
  await expect(result).toContainText("Reviewer supports it");
  await expect(result).toContainText("Reviewer disputes it");
  await expect(result).not.toContainText(/SYNTHETIC_REVIEWER|Exception reviews stayed|Test record/);
  await expect(page.locator("#claim-next")).toContainText("Process owner");
  expect(calls).toEqual([path + "/evidence-check"]);
  await expect(page.locator('[data-id="review-0"]')).toHaveAttribute("data-claim-pin", "Claim 1");
  await expect(page.locator('[data-id="review-1"]')).toHaveAttribute("data-claim-pin", "Claim 2");
  for (const chip of await page.locator("[data-claim-pin] .badge").all()) {
    expect(await chip.evaluate(el => el.getBoundingClientRect().right <= el.closest("article")!.getBoundingClientRect().right)).toBe(true);
  }
  await shot(page, "b-conflict");
  // Revalidation is explicit. No response based on the old scope survives.
  const restricted = await page.request.patch("/api/sources/" + sources[1] + "/share",
    { data: { share_scope:"private" } });
  expect(restricted.ok()).toBeTruthy();
  const reread = page.waitForRequest(req => req.url().endsWith("/evidence-check"));
  await check.press("Enter");
  expect((await reread).postDataJSON().expected_receipt).toMatch(/^[a-f0-9]{64}$/);
  await expect(page.locator("#claim-check [role=alert]")).toContainText("unavailable");
  await expect(result).toHaveCount(0);
  await expect(page.locator("[data-claim-pin]")).toHaveCount(0);
  await expect(page.locator("#claim-check")).not.toContainText(/SYNTHETIC_REVIEWER|seven minutes|Test record|Reviewer disputes/);
  await check.press("Escape");
  await expect(check).toBeFocused();
  await page.locator("#claim-choice").selectOption("2");
  await check.press("Enter");
  await expect(page.locator("#claim-check [role=alert]")).toContainText("unavailable");
  expect(calls).toEqual(Array(3).fill(path + "/evidence-check"));
  expect(await read()).toEqual(before);
});

test("Test this decision pairs actual thresholds with this receipt, then withdraws the entire result on permission loss", async ({page}) => {
  const {path, calls, read, before, sources} = await fixture(page);
  await selectStep(page);
  await expect(page.locator("#decision-inspect")).toHaveCount(0);
  await page.locator("#claim-choice").selectOption("1");
  await page.locator("#claim-run").press("Enter");
  const run = page.locator("#decision-inspect");
  await expect(run).toHaveText("Test this decision");
  expect(calls).toEqual([path + "/evidence-check"]);
  const checks: string[] = [];
  page.on("request", req => {
    if (req.url().endsWith("/evidence-check")) checks.push(req.postDataJSON().expected_receipt);
  });
  await run.press("Enter");
  const finding = page.locator("#decision-result");
  await expect(finding).toHaveAttribute("data-status","disputed");
  for (const text of ["9/10","10/10","330 s","331 s","#10","Not payment approval"]) {
    await expect(finding).toContainText(text);
  }
  await expect(finding).not.toContainText(/SYNTHETIC_REVIEWER|stayed under|Test record/);
  expect(checks).toHaveLength(2);
  expect(checks[0]).toMatch(/^[a-f0-9]{64}$/);
  expect(checks[1]).toEqual(checks[0]);
  expect(calls).toEqual(Array(3).fill(path + "/evidence-check"));
  expect(await read()).toEqual(before);
  await page.locator("#claim-next").scrollIntoViewIfNeeded();
  await shot(page,"c-inspection");
  await run.press("Enter");
  await expect(finding).toHaveCount(0);
  const restricted = await page.request.patch("/api/sources/" + sources[1] + "/share",
    { data: { share_scope:"private" } });
  expect(restricted.ok()).toBeTruthy();
  await run.press("Enter");
  await expect(page.locator("#claim-check [role=alert]")).toContainText("unavailable");
  await expect(page.locator("#claim-finding,#decision-result,[data-claim-pin]")).toHaveCount(0);
  expect(calls).toEqual(Array(4).fill(path + "/evidence-check"));
});

test("A quote is not proof: different scope, touch selection, inspection and reload", async ({ browser }) => {
  const page = await browser.newPage({ hasTouch:true, viewport:{ width:683, height:384 }, reducedMotion:"reduce" });
  try {
    const { read, before, calls, path } = await fixture(page, "unknown");
    await selectStep(page);
    await page.locator("#claim-choice").selectOption("1");
    await page.locator("#claim-run").tap();
    const result = page.locator("#claim-finding");
    await expect(result).toHaveAttribute("data-finding", "insufficient");
    await expect(result).toContainText("Quote located");
    await expect(result).toContainText("No qualifying review");
    await expect(result).toContainText("Different scope");
    await expect(result).not.toContainText("Reviewer disputes");
    expect(await page.locator("#claim-check").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.getByRole("button", {name:"Inspect claim 2"}).tap();
    await expect(page.locator("#inspector h3").first()).toHaveText("Timed exception");
    await expect(result).toHaveCount(0);
    await page.reload();
    await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
    await expect(result).toHaveCount(0);
    expect(calls).toEqual([path + "/evidence-check"]);
    expect(await read()).toEqual(before);
  } finally { await page.close(); }
});

test("A late response cannot survive a changed selection, nor a stale saved revision", async ({ page }) => {
  const { before, read, path } = await fixture(page);
  let resume!: () => void;
  const suspended = new Promise<void>(done => {resume = done;});
  let notify!: () => void;
  const held = new Promise<void>(done => {notify = done;});
  await page.route("**/evidence-check", async route => {
    const response = await route.fetch();
    notify(); await suspended;
    await route.fulfill({response}).catch(() => {});
  }, {times:1});
  await selectStep(page);
  await page.locator("#claim-choice").selectOption("1");
  await page.locator("#claim-run").click();
  await held;
  await page.locator("#claim-choice").selectOption("2");
  resume();
  await expect(page.locator("#claim-run")).toHaveText("Check this claim");
  await expect(page.locator("#claim-finding")).toHaveCount(0);
  const {rev, graph} = JSON.parse(before);
  graph.nodes[0].position.y++;
  expect((await page.request.put(path, {data:{base_rev:rev, graph}})).ok()).toBeTruthy();
  const newer = await read();
  await page.locator("#claim-run").press("Enter");
  await expect(page.locator("#claim-check [role=alert]")).toContainText("unavailable");
  await expect(page.locator("#claim-finding")).toHaveCount(0);
  expect(await read()).toEqual(newer);
});

test("What would reverse this? Neighbouring cases stay on the same original, preview only", async ({ page }) => {
  const { before, read, calls } = await fixture(page, "none");
  await page.locator("#synthesize-ap-exception").press("Enter");
  await expect(page.locator('[data-ghost-kind="standardize"]')).toContainText("360 → 270");
  const run = page.locator("#test-breakpoints");
  const report = page.locator("#breakpoint-report");
  await expect(report).toHaveCount(0);
  await run.press("Enter");
  await expect(report).toContainText("330 s → 10/10");
  await expect(report).toContainText("331 s → 9/10");
  await expect(report).toContainText("#10 needs 331 s · 329 s left");
  await expect(report).toContainText("1083 s) · 9/10");
  await expect(report).toContainText("Draft checks skipped · +1 exception");
  await expect(report).toContainText("33.34% → 10/10");
  await expect(report).toContainText("33.33% → 9/10");
  await expect(report).toContainText("Not payment approval");
  await expect(page.locator("#try-certified-core")).toBeEnabled();
  await expect(page.locator('[data-ghost-kind="standardize"]')).toContainText("360 → 270");
  const hud = await page.locator("#studio-hud").boundingBox();
  expect(hud!.y + hud!.height).toBeLessThanOrEqual(799);
  expect(await report.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await shot(page, "b-reversal");
  await report.getByRole("button", { name:"Compare" }).press("Enter");
  await expect(report.getByRole("row", { name:/Same mix/ }).getByRole("cell"))
    .toHaveText(["9/10","10/10","10/10","10/10","10/10"]);
  await expect(report.getByRole("row", { name:/\+1 exception/ }).getByRole("cell"))
    .toHaveText(["9/10","9/10","9/10","10/10","9/10"]);
  await expect(report).toContainText("9 → 9 served");
  await expect(report).toContainText(/Gained 1.*exception #10.*Lost 1.*standard #8/);
  await shot(page, "b-priority");
  await report.getByRole("button", { name:"Limits" }).press("Enter");
  await page.locator("#try-certified-core").press("Enter");
  await expect(page.locator('[data-ghost-kind="standardize"]')).toContainText("360 → 330");
  await expect(page.locator("#studio-hud")).toContainText("10 of 10 served");
  await expect(report).toHaveCount(0);
  await run.press("Enter");
  await expect(report).toContainText("330 s → 10/10");
  await page.locator("#solve-target").fill("9");
  await expect(report).toHaveCount(0);
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-active_seconds").fill("331");
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  await expect(report).toHaveCount(0);
  await page.locator("#synthesis-close").click();
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  expect(calls).toEqual([]);
  expect(await read()).toEqual(before);
});

test("Touch and reduced motion: solve, test limits and close without accepting a branch", async ({ browser }) => {
  const page = await browser.newPage({ hasTouch:true, viewport:{ width:683, height:384 }, reducedMotion:"reduce" });
  try {
    const { before, read, calls } = await fixture(page, "none");
    await page.locator("#synthesize-ap-exception").tap();
    await page.locator("#solve-run").tap();
    await expect(page.locator("#solve-result")).toContainText("330 s core → 10 served · certified");
    await page.locator("#test-breakpoints").tap();
    const report = page.locator("#breakpoint-report");
    await expect(report).toContainText("331 s → 9/10");
    await report.getByRole("button", { name:"Compare" }).tap();
    await expect(report).toContainText("9 → 9 served");
    await shot(page, "b-touch");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("#test-breakpoints").tap();
    await expect(report).toHaveCount(0);
    await page.locator("#synthesis-close").tap();
    await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
    expect(await read()).toEqual(before);
    expect(calls).toEqual([]);
  } finally { await page.close(); }
});
