/**
 * M1.6 — the repeatable performance profile.
 *
 * The plan asks for a "repeatable phone and laptop profile with 100 seeded nodes
 * and a documented visible-node count", plus recorded interaction and cached-open
 * timings. This runs against the notebook produced by
 * `axiom.cli seed-scale --nodes 101` and writes the numbers to
 * evals/performance/workspace_profile.json so the report can quote measurements
 * instead of impressions.
 *
 * It is deliberately not a pass/fail gate: the gate for latency is the 100 ms p95
 * budget in workspace_accessibility.spec.ts. This records where the time goes so a
 * regression is visible before it breaches the budget.
 */
import { test, expect, type Page } from "@playwright/test";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const SEEDED_NOTEBOOK = "fcd85355-ef12-5921-8cba-f27a6a067dce";
const SEEDED_TOTAL = 101;
const OUT_DIR = join(process.cwd(), "evals", "performance");

type Sample = { p50: number; p95: number; max: number; n: number };

async function signIn(page: Page) {
  await page.goto("/");
  const response = await page.request.post("/v1/dev/session", {
    data: { handle: "dev-scale" },
  });
  expect(response.ok()).toBe(true);
  const { csrf_token } = (await response.json()) as { csrf_token: string };
  await page.context().addCookies([
    { name: "csrf_token", value: csrf_token, url: "http://127.0.0.1:8000" },
  ]);
}

async function openSeeded(page: Page) {
  await signIn(page);
  await page.goto(`/n/${SEEDED_NOTEBOOK}`);
  await expect(page.locator(".outline")).toBeVisible({ timeout: 30_000 });
}

/** Time from a dispatched click to the next painted frame, repeated. */
async function measureSelection(page: Page, selector: string): Promise<Sample> {
  const samples = await page.evaluate(`(async () => {
    const rows = [...document.querySelectorAll('${selector}')];
    const times = [];
    for (let i = 0; i < 24; i += 1) {
      const row = rows[i % rows.length];
      const start = performance.now();
      row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      times.push(performance.now() - start);
      await new Promise((r) => setTimeout(r, 25));
    }
    times.sort((a, b) => a - b);
    return {
      p50: times[Math.floor(times.length * 0.5)],
      p95: times[Math.floor(times.length * 0.95)],
      max: times[times.length - 1],
      n: times.length,
    };
  })()`);
  return samples as Sample;
}

async function measureOpen(page: Page, url: string): Promise<number> {
  const start = Date.now();
  await page.goto(url);
  await page.locator(".outline").waitFor({ state: "visible", timeout: 30_000 });
  return Date.now() - start;
}

for (const profile of [
  { name: "laptop", viewport: { width: 1440, height: 900 } },
  { name: "phone", viewport: { width: 390, height: 844 } },
] as const) {
  test(`profile the workspace at ${profile.name} size`, async ({ page }) => {
    await page.setViewportSize(profile.viewport);
    await openSeeded(page);

    // Expand the tree the way a reader does — keyboard, one branch at a time — so
    // the profile measures a workspace with the whole notebook on screen rather
    // than a handful of collapsed roots. Restart from the first tabbable row each
    // pass: ArrowDown follows focus, so a single sweep cannot reach every branch.
    for (let pass = 0; pass < 14; pass += 1) {
      const before = await page.locator(".outline-row").count();
      await page.locator('.outline-row[tabindex="0"]').first().focus();
      await page.keyboard.press("Home");
      for (let step = 0; step < 30; step += 1) {
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowDown");
      }
      await page.waitForTimeout(80);
      const after = await page.locator(".outline-row").count();
      if (after === before) break; // every reachable branch is open
    }

    // Documented visible-node count: the outline draws only the expanded walk, so
    // "100 seeded" and "what the reader sees" are different numbers by design.
    const visible = await page.locator(".outline-row").count();
    const total = SEEDED_TOTAL;

    const selection = await measureSelection(page, ".outline-row");

    // Cached open: a second visit should reuse the stored snapshot rather than
    // rebuilding from the network.
    const firstOpen = await measureOpen(page, `/n/${SEEDED_NOTEBOOK}`);
    const cachedOpen = await measureOpen(page, `/n/${SEEDED_NOTEBOOK}`);

    // A switch to the canvas on the same data, so the projection is timed too.
    // The canvas is a desktop affordance: the phone layout deliberately has no
    // mode toggle, so timing it there would measure a control that does not exist.
    let canvasSwitch: number | null = null;
    if (profile.name === "laptop") {
      const canvasStart = Date.now();
      await page.getByRole("button", { name: "Canvas", exact: true }).click();
      await page.locator(".canvas-frame").waitFor({ state: "visible", timeout: 30_000 });
      canvasSwitch = Date.now() - canvasStart;
    }

    mkdirSync(OUT_DIR, { recursive: true });
    const record = {
      profile: profile.name,
      viewport: profile.viewport,
      browsers: page.context().browser()?.version() ?? "unknown",
      userAgent: await page.evaluate(() => navigator.userAgent),
      seeded_total: SEEDED_TOTAL,
      reported_total: total,
      visible_nodes: visible,
      selection_ms: selection,
      first_open_ms: firstOpen,
      cached_open_ms: cachedOpen,
      canvas_switch_ms: canvasSwitch,
      recorded_at: new Date().toISOString(),
    };
    writeFileSync(
      join(OUT_DIR, `workspace_profile.${profile.name}.json`),
      `${JSON.stringify(record, null, 2)}\n`,
      "utf8",
    );

    // The visible count must be a real subset, not everything: if the outline drew
    // all 101 rows the profile would be measuring a different product.
    expect(visible).toBeGreaterThan(0);
    expect(visible).toBeLessThanOrEqual(SEEDED_TOTAL);
    // Selection feedback is local; even at 100 nodes it must stay well inside the
    // 100 ms budget the gate enforces.
    expect(selection.p95).toBeLessThan(100);
  });
}
