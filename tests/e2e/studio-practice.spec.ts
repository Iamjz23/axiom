import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 }, reducedMotion: "reduce" });

async function capture(page: Page, name: string) {
  if (!process.env.AXIOM_STUDIO_SCREENS) return;
  await page.screenshot({ path: join(process.env.AXIOM_STUDIO_SCREENS, "practice-" + name + ".png"), animations: "disabled" });
}

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#ap-leave")).toHaveCount(0);
  if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await page.locator("#ap-investigate").press("Enter");
  await expect(page.locator("#ap-predict")).toContainText("Friday intake");
  await expect(page.locator("#ap-prediction input:checked")).toHaveCount(0);
  await expect(page.locator("#ap-policy")).toHaveCount(0);
  await expect(page.locator("#ap-begin")).toBeDisabled();
  await expect(page.locator("#ap-predict")).not.toContainText(/footer|4821|6 min|5 min|deferred|blank/i);
  await capture(page, "first");
  await page.locator('#ap-prediction [value="supplier"]').press("Space");
  const started = page.waitForResponse((r) => r.url().endsWith("/api/ap-practice") && r.request().method() === "POST");
  await page.locator("#ap-begin").press("Enter");
  const response = await started;
  expect(response.ok(), await response.text()).toBeTruthy();
  const record = await response.json();
  expect(record).toMatchObject({ stage: "reveal", prediction: "supplier", revision: null, review: null });
  await expect(page.locator("#ap-reveal")).toContainText("PO 4821");
  await expect(page.locator("#ap-reveal")).toContainText("blank");
  expect(record.policy.version).toBe("ap-release/1");
  await expect(page.locator("#ap-policy")).toContainText(record.policy.rule);
  await expect(page.locator("#ap-policy")).toContainText("Payment requires sign-off by an AP reviewer.");
  await expect(page.locator("#board,#studio-hud,#studio-playback,#ap-defense,#result-announcement,#open-export")).toHaveCount(0);
  await expect(page.locator("#ap-cause input:checked")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/6 min|5 min|105\.26|capture gap|not approval/i);
  return record as { blueprintId: string; branchId: string };
}

async function revise(page: Page, wrong = false) {
  const choices = wrong ? ["supplier", "ask_vendor", "auto_release", "queue_shorter"] :
    ["extraction", "compare_fields", "reviewer", "footer_absent"];
  for (const [i, choice] of choices.entries()) {
    await expect(page.locator("#ap-revise input:checked")).toHaveCount(0);
    await page.locator('#ap-revise [value="' + choice + '"]').press("Space");
    if (i < 3) await page.locator("#ap-next").press("Enter");
  }
  await expect(page.locator("#board,#ap-defense")).toHaveCount(0);
  await page.locator("#ap-submit").press("Enter");
  await expect(page.locator("#ap-practice-rail")).toHaveAttribute("data-verdict", wrong ? "needs_review" : "supported");
}

async function trace(page: Page) {
  await page.locator("#ap-trace").press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("10");
  await expect(page.locator("#playback-toggle")).toContainText("Play");
  for (let i = 0; i < 3; i++) await page.locator("#playback-next").press("Enter");
  await expect(page.locator("#playback-story")).toContainText("6 min needed · 5 min left");
  await expect(page.locator("#studio-playback")).toHaveAttribute("data-disposition", "deferred");
  await expect(page.locator(".trace-token")).toHaveCount(0);
}

test("A first prediction, a conflicting record and a revised decision lead to the real trace and reversible edits", async ({ page }) => {
  const outbound: string[] = [];
  page.on("request", r => {
    if (r.method() === "POST" && /deconstruct|actions|assessments|provider|studio-export|\/runs/.test(r.url())) outbound.push(r.url());
  });
  const { branchId } = await start(page);
  const read = async () => (await page.request.get("/api/branches/" + branchId)).text();
  const before = await read();
  await capture(page, "evidence");
  await page.reload();
  await expect(page.locator("#ap-reveal")).toContainText("supplier left off");
  await expect(page.locator("#board,#studio-hud,#ap-practice-rail")).toHaveCount(0);
  await revise(page);
  await expect(page.locator("#studio-quick-bar")).toContainText("Practice");
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  await expect(page.locator("#studio-playback")).toHaveCount(0);
  await capture(page, "baseline");
  const seconds = page.locator("#inline-value-ap-exception");
  const card = page.locator('[data-id="ap-exception"] article');
  await expect(seconds).toHaveValue("360");
  for(let i=0;i<6 && !await seconds.isVisible();i++)
    await page.locator(".react-flow__controls-zoomin").click();
  await expect(seconds).toBeVisible();
  for (const state of ["rest", "hover", "focus"]) {
    if (state === "hover") await seconds.hover();
    if (state === "focus") await seconds.focus();
    await expect(seconds).toHaveCSS("opacity", "1");
    await expect(card.locator(".live-unit")).toHaveText("s");
    await expect(card.locator(".live-duration")).toHaveText("6 min");
    await expect(card.locator(".live-duration")).toBeVisible();
  }
  await expect(page.locator('[data-id="ap-outcome"] .live-output')).toHaveText("9 completed in model");
  await page.locator("#studio-sources").press("Enter");
  await expect(page.locator("#ap-evidence")).toContainText("footer shows PO 4821");
  await expect(page.locator("#ap-evidence input,#ap-evidence textarea")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.locator("#ap-read").press("Enter");
  const record = page.locator("#ap-defense");
  await expect(record).toContainText("supplier left off");
  await expect(record).toContainText("lost in extraction");
  await expect(record).toContainText("6 min needed · 5 min left");
  await expect(record).toContainText("AP reviewer must sign off");
  await record.locator("#ap-witness summary").press("Enter");
  await expect(record.locator("#ap-witness")).toContainText("60 s · CAD 0.37");
  await expect(record.locator("#ap-witness")).toContainText("stopped step charged 0 s");
  await expect(record.locator("#ap-witness")).toContainText("Step time: assumed");
  await capture(page, "defense");
  await record.locator("summary").first().press("Enter");
  await expect(record.locator('[data-exhibit="E3"] [data-support]')).toHaveText("Supports");
  await expect(record.locator('[data-exhibit="E5"] [data-support]')).toContainText("Outside");
  await record.locator("summary").first().press("Escape");
  await expect(page.locator("#ap-read")).toBeFocused();
  await trace(page);
  await page.locator("#playback-capacity").press("Enter");
  await expect(page.locator("#studio-probe")).toContainText("Reviewer time");
  await expect(page.locator("#probe-inject")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#probe-close").click();
  await trace(page);
  await page.locator("#playback-fix").press("Enter");
  await expect(page.locator('[data-id="ap-exception"] [data-ghost-old]')).toBeVisible();
  await page.keyboard.press("Escape");
  await page.locator("#quick-team").fill("2");
  await page.locator("#quick-team").press("Enter");
  await expect(page.locator("#what-if")).toContainText("Practice original is unchanged");
  await expect(page.locator("#ap-practice-rail")).toHaveCount(0);
  await page.locator("#undo-edit").click();
  await expect(page.locator("#quick-team")).toHaveValue("1");
  await page.locator("#redo-edit").click();
  await expect(page.locator("#quick-team")).toHaveValue("2");
  await page.locator("#what-if-revert").click();
  await expect(page.locator("#ap-practice-rail")).toBeVisible();
  await page.reload();
  await expect(page.locator("#ap-practice-rail")).toHaveAttribute("data-verdict", "supported");
  await expect(page.locator("#quick-team")).toHaveValue("1");
  expect(await read()).toBe(before);
  expect(outbound).toEqual([]);
});

test("Wrong attribution and unsafe release are challenged, including after a short-screen reopen", async ({ page }) => {
  await start(page);
  await page.setViewportSize({ width: 683, height: 384 });
  await expect(page.locator("#ap-next")).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await revise(page, true);
  await page.reload();
  await page.locator("#ap-read").press("Enter");
  const record = page.locator("#ap-defense");
  await expect(page.locator(".ap-summary")).toContainText("conflicts");
  await expect(record).toContainText("Unsafe release");
  await record.locator("summary").first().press("Enter");
  await expect(record.locator('[data-exhibit="E3"] [data-support]')).toHaveText("Contradicts");
});

test("Reopening a changed practice policy never reveals cached excerpts, feedback or a solved board", async ({ page }) => {
  const { blueprintId } = await start(page);
  await revise(page);
  const res = await page.request.post("/api/blueprints/" + blueprintId + "/sources", { data: {
    title: "Private practice test", text: "CANARY-PRACTICE-PRIVATE", share_scope: "private",
  } });
  expect(res.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator("#ap-retry")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(/CANARY-PRACTICE|4821|footer|6 min|5 min|capture gap/i);
  await expect(page.locator("#ap-reveal,#ap-practice-rail,#board,#studio-hud,#open-export")).toHaveCount(0);
  await page.locator("#ap-leave").click();
  await expect(page.locator("#studio-injector")).toBeVisible();
  await page.reload();
  await expect(page.locator("#studio-injector")).toBeVisible();
});

test.describe("Touch opt-in", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("Touch can pause, reopen the same case and withhold judgment", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
    if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").tap();
    await page.locator("#ap-investigate").tap();
    await page.locator('#ap-prediction [value="cannot_tell"]').tap();
    const response = page.waitForResponse(r => r.url().endsWith("/api/ap-practice"));
    await page.locator("#ap-begin").tap();
    const { blueprintId } = await (await response).json();
    await expect(page.locator("#ap-reveal")).toBeVisible();
    await page.locator("#ap-leave").tap();
    await page.getByRole("button", { name: "Open a project" }).tap();
    await page.locator("#open-project-" + blueprintId).tap();
    await expect(page.locator("#ap-reveal")).toContainText("I can’t tell yet");
    await expect(page.locator("#board,#studio-hud,#ap-defense")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    for (let i = 0; i < 4; i++) {
      await page.locator('#ap-revise [value="cannot_tell"]').tap();
      await page.locator(i < 3 ? "#ap-next" : "#ap-submit").tap();
    }
    await expect(page.locator("#ap-practice-rail")).toHaveAttribute("data-verdict", "abstained");
    await expect(page.locator("#ap-practice-rail")).toContainText("A definite cause is unknown");
  });
});
