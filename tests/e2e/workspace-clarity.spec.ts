import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: {width:1280, height:799}, reducedMotion:"reduce" });

async function start(page:Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
}

test("a sparse workflow gets questions instead of findings, and the trace opens at the selected card", async ({page}) => {
  await start(page);
  const prompt = page.getByRole("textbox", {name:"Workflow, business or role"});
  await prompt.fill("Quote opened → Enter current version → Pricing approval → Upload → Portal receipt");
  await prompt.press("Enter");
  await expect(page.getByRole("dialog")).toContainText("Offline fixture");
  await page.getByRole("button", {name:/Preview local example/}).click();
  await page.getByRole("button", {name:/Open as a new branch/}).click();
  const story = page.locator("#playback-story");
  for (const [i, label] of ["Check capacity","Check for repeats","Check price"].entries()) {
    if (i) await page.locator("#playback-next").press("Enter");
    await expect(story).toContainText(label);
    await expect(story).not.toContainText(/Top jam|Rework loop|Margin leak|Unknown · Unknown/i);
  }
  await expect(page.locator(".hud-pool")).toContainText("Check capacity");
  await expect(page.locator(".hud-pool")).not.toContainText("Bottleneck");
  await page.locator("#playback-close").press("Enter");
  await page.getByRole("article", {name:/Portal receipt/}).click();
  await page.getByRole("button", {name:"Read route and responsibilities"}).click();
  const step = page.locator('#trace-steps [aria-current="step"]');
  await expect(step).toContainText("Portal receipt");
  await expect(step).toBeInViewport({ratio:0.95});
  await expect(page.locator("#trace-release")).toContainText("Release authority not recorded");
  await expect(page.locator("#trace-release")).not.toContainText("unknown accepts");
});

test("advanced cards focus their real controls with no edit, masked fallback, or selection writes", async ({page}) => {
  await start(page);
  await page.locator("#studio-plan-example").press("Enter");
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-fork").press("Enter");
  await expect(page.locator("#plan-workspace")).toBeVisible();
  const writes:string[] = [];
  page.on("request", r => { if (!["GET","HEAD"].includes(r.method())) writes.push(r.method()+" "+r.url()); });
  const signer = page.getByRole("article",{name:/Signer time/});
  await signer.click();
  await expect(page.locator("#plan-capacity")).toBeFocused();
  await page.locator('[data-id="ap-demand"] article').press("Enter");
  await expect(page.locator("#plan-case")).toBeFocused();
  await expect(page.locator("#plan-context")).toContainText("Fixed in this view");
  await page.locator('[data-id="ap-exception"] article').press("Enter");
  await expect(page.locator("#plan-exception")).toBeFocused();
  await expect(page.locator("#plan-exception")).toHaveValue("330");
  await expect(page.locator("#plan-revert")).toBeDisabled();
  expect(writes).toEqual([]);
  await page.locator("#plan-joint-open").click();
  await page.locator("#joint-example").click();
  await page.locator("#joint-fork").click();
  await expect(page.locator("#joint-workspace")).toBeVisible();
  writes.length=0;
  const translator = page.getByRole("article",{name:/Translator time/});
  await translator.press("Space");
  await expect(page.locator("#joint-capacity")).toBeFocused();
  await expect(page.locator("#joint-capacity")).toHaveValue("20");
  await page.locator("#plan-compare").click();
  await expect(page.locator("#plan-difference")).toBeVisible();
  await translator.press("Enter");
  await expect(page.locator("#joint-capacity")).not.toBeFocused();
  await page.locator("#plan-compare").click();
  await expect(page.locator("#plan-difference")).toHaveCount(0);
  await page.locator("#plan-limits > summary").click();
  await page.locator("#plan-limit-run").click();
  const report = page.locator("#plan-limit-report");
  await expect(report).toContainText("At 40 s: 1 gained · 0 lost vs current");
  await expect(report.locator(".limit-witness")).toContainText("At 39 s · #10");
  await expect(report.locator(".limit-witness")).toContainText("19 s left");
  await expect(report).toContainText("−5% from 40 s");
  await expect(page.locator("#plan-revert")).toBeDisabled();
  await page.locator("#plan-trace").click();
  await expect(page.locator("#studio-playback")).toBeVisible();
  await translator.press("Enter");
  await expect(page.locator("#joint-capacity")).not.toBeFocused();
  await page.locator("#playback-close").click();
  await translator.click();
  await expect(page.locator("#joint-capacity")).toBeFocused();
  expect(writes).toEqual([]);
});
