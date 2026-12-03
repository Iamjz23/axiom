/**
 * M2.6 — the blueprint timing profile.
 *
 * The gate asks for "costs and first meaningful model content timing separately
 * from first status paint". That distinction matters: a screen that paints in 80 ms
 * and then shows a spinner for six seconds is not a fast screen, and reporting one
 * number would hide which of the two is slow.
 *
 * Writes evals/performance/blueprint_profile.json.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT_DIR = join(process.cwd(), "evals", "performance");

async function attempt(page: Page, label: string) {
  const handle = `profile-${label}-${Date.now().toString(36)}`;
  const signIn = await page.request.post("/v1/dev/session", { data: { handle } });
  const { csrf_token } = (await signIn.json()) as { csrf_token: string };

  // First status paint: from pressing Begin to the workspace shell being visible.
  await page.goto("/");
  await page.locator("#topic-input").fill("Accounting");
  const started = Date.now();
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  const firstStatusPaint = Date.now() - started;

  const id = new URL(page.url()).pathname.split("/").pop()!;
  await page.request.post(`/v1/notebooks/${id}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf_token },
    data: { packet: "accounting-reference-v1" },
  });

  // First meaningful model content: from pressing Draft to the first object
  // appearing in the outline — not to the run finishing.
  const draftStarted = Date.now();
  await page.getByRole("button", { name: /Draft the starting outline/i }).click();
  await expect(page.locator(".outline-row").first()).toBeVisible({ timeout: 90_000 });
  const firstContent = Date.now() - draftStarted;

  // Full completion, for comparison with the first-content number.
  const snapshot = await (await page.request.get(`/v1/notebooks/${id}/snapshot`)).json();
  let objects = snapshot.branches[0].nodes.length;
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const again = await (await page.request.get(`/v1/notebooks/${id}/snapshot`)).json();
    const count = again.branches[0].nodes.length;
    if (count === objects && objects > 0) break;
    objects = count;
    await page.waitForTimeout(400);
  }
  const complete = Date.now() - draftStarted;

  return {
    first_status_paint_ms: firstStatusPaint,
    first_meaningful_content_ms: firstContent,
    run_complete_ms: complete,
    objects,
    // The gap is the number that matters to a user waiting for something useful.
    status_to_content_gap_ms: firstContent - firstStatusPaint,
  };
}

test("record first status paint separately from first meaningful model content", async ({ page }) => {
  const samples = [await attempt(page, "a"), await attempt(page, "b"), await attempt(page, "c")];
  const median = (key: keyof (typeof samples)[0]) => {
    const values = samples.map((s) => s[key] as number).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  };

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    join(OUT_DIR, "blueprint_profile.json"),
    `${JSON.stringify({
      profile: "laptop",
      viewport: { width: 1440, height: 900 },
      samples,
      median: {
        first_status_paint_ms: median("first_status_paint_ms"),
        first_meaningful_content_ms: median("first_meaningful_content_ms"),
        run_complete_ms: median("run_complete_ms"),
        status_to_content_gap_ms: median("status_to_content_gap_ms"),
      },
      recorded_at: new Date().toISOString(),
    }, null, 2)}\n`,
    "utf8",
  );

  // Content cannot arrive before the shell: if it did, the two events are the same
  // measurement and the split would be meaningless.
  for (const sample of samples) {
    expect(sample.first_status_paint_ms).toBeGreaterThan(0);
    expect(sample.first_meaningful_content_ms).toBeGreaterThanOrEqual(
      sample.first_status_paint_ms,
    );
    expect(sample.objects).toBeGreaterThan(0);
  }
});
