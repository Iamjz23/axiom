import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 }, reducedMotion: "reduce" });

async function start(page:Page, pass=true) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").press("Enter");
  await expect(page.locator("#plan-preview")).toBeVisible();
  await expect(page.locator("#plan-limits")).toHaveCount(0);
  if (pass) await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-fork").press("Enter");
  await expect(page.locator("#plan-workspace")).toBeVisible();
}

async function pair(page:Page) {
  await page.locator("#plan-joint-open").press("Enter");
  await expect(page.locator("#joint-preview")).toBeVisible();
  await expect(page.locator("#plan-limits")).toHaveCount(0);
  await page.locator("#joint-example").press("Enter");
  await page.locator("#joint-fork").press("Enter");
  await expect(page.locator("#joint-workspace")).toBeVisible();
}

function guard(page:Page) {
  const effects:string[] = [];
  page.on("request",r=>{
    if (r.method()!=="GET" || /\/(plan-probes|actions|studio-export)(\/|\?|$)/.test(r.url()))
      effects.push(new URL(r.url()).pathname);
  });
  return effects;
}

async function open(page:Page) {
  const tab = page.locator("#plan-limits > summary");
  await expect(tab).toBeVisible();
  await tab.press("Enter");
  await expect(page.locator("#plan-limit-target")).toHaveValue("10");
  await expect(page.locator("#plan-limit-report[data-proof=certified]")).toHaveCount(0);
}

test("A certified paired limit stages one input. The current gate, event policy and saved branch stay intact", async ({page})=>{
  await start(page);
  await pair(page);
  const url = "/api/branches/" + await page.locator("#branch-select").inputValue();
  const baseline = await (await page.request.get(url)).json();
  const effects = guard(page);
  await open(page);
  await expect(page.locator("#plan-limit-axis option:checked")).toContainText(/translator.*capacity/i);
  await page.locator("#plan-limit-run").press("Enter");
  const report = page.locator("#plan-limit-report");
  await expect(report).toHaveAttribute("data-proof","certified");
  for (const text of ["40 s","39 s","10/10","9/10","#10","390 s"]) await expect(report).toContainText(text);
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await expect(page.locator("#joint-capacity")).toHaveValue("20");
  await page.locator("#plan-limit-try").scrollIntoViewIfNeeded();
  if (process.env.AXIOM_STUDIO_SCREENS) {
    await page.setViewportSize({width:1440,height:960});
    await page.locator("#plan-limit-axis").evaluate(el=>el.scrollIntoView({block:"start"}));
    await page.screenshot({
      path:join(process.env.AXIOM_STUDIO_SCREENS,"paired-limit.png"),animations:"disabled",
    });
    await page.setViewportSize({width:1280,height:799});
  }
  await page.locator("#plan-limit-try").press("Enter");
  await expect(page.locator("#joint-capacity")).toBeFocused();
  await expect(page.locator("#joint-capacity")).toHaveValue("40");
  await expect(page.locator("#plan-capacity")).toHaveValue("120");
  await expect(page.locator("#plan-gate-state")).toHaveValue("pass");
  await expect(page.locator("#joint-retry-case")).toHaveValue("");
  await expect(page.locator("#plan-summary")).toContainText("10 of 10 completed");
  await expect(page.locator("#plan-case")).toHaveValue("10");
  await expect(page.locator("#joint-witness")).toHaveAttribute("data-disposition","completed");
  await expect(page.locator("#plan-export")).toBeDisabled();
  await expect(page.locator("#plan-fork-variant")).toBeEnabled();
  await expect(page.locator("#plan-limit-report[data-proof=certified]")).toHaveCount(0);
  await page.locator("#plan-compare").press("Enter");
  await expect(page.locator("#plan-difference")).toContainText("Translator capacity: 20 s → 40 s");
  await expect(page.locator("#plan-diff-inspect-10")).toContainText("deferred → completed");
  await page.locator("#plan-revert").press("Enter");
  await expect(page.locator("#joint-capacity")).toHaveValue("20");
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  expect(effects).toEqual([]);
  expect(await (await page.request.get(url)).json()).toEqual(baseline);
});

test("Held and refused cases have no capacity override; an approval setback never changes the saved route",async({page})=>{
  await start(page,false);
  const effects=guard(page);
  await open(page);
  const report=page.locator("#plan-limit-report");
  for(const decision of ["unknown","fail"]) {
    if (decision==="fail") await page.locator("#plan-gate-state").selectOption("fail");
    await page.locator("#plan-limit-run").press("Enter");
    await expect(report).toHaveAttribute("data-proof",/blocked|unknown/);
    await expect(page.locator("#plan-limit-try:enabled")).toHaveCount(0);
    await expect(page.locator("#plan-summary")).toContainText(decision==="fail"?"2 rejected":"2 held");
    await expect(page.locator("#plan-capacity")).toHaveValue("60");
  }
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-limit-fault").selectOption("unknown-0");
  await page.locator("#plan-limit-probe").press("Enter");
  await expect(report).toHaveAttribute("data-proof","setback");
  await expect(report).toContainText(/held/i);
  await expect(page.locator("#plan-limit-try:enabled,#plan-limit-pin:enabled")).toHaveCount(0);
  await expect(page.locator("#plan-gate-state")).toHaveValue("pass");
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await page.locator("#plan-revert").press("Enter");
  await expect(page.locator("#plan-gate-state")).toHaveValue("unknown");
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  expect(effects).toEqual([]);
});

test.describe("Touch exploration at 200% equivalent",()=>{
  test.use({hasTouch:true});
  test("Testing per-try work opens the relevant input without a hidden save", async ({page})=>{
    await start(page);
    const effects=guard(page);
    await page.setViewportSize({width:640,height:400});
    await page.emulateMedia({reducedMotion:"reduce",forcedColors:"active"});
    await page.locator("#plan-limits > summary").tap();
    const axis=page.locator("#plan-limit-axis");
    const choice=axis.locator("option").filter({hasText:/signer.*per attempt/i});
    await axis.selectOption(await choice.getAttribute("value") as string);
    await page.locator("#plan-limit-run").tap();
    const report=page.locator("#plan-limit-report");
    await expect(report).toHaveAttribute("data-proof","certified");
    for(const text of ["30 s","31 s","10/10","9/10"]) await expect(report).toContainText(text);
    await expect(page.locator(".plan-assumptions")).not.toHaveAttribute("open","");
    await page.locator("#plan-limit-try").tap();
    await expect(page.locator("#plan-sign")).toBeVisible();
    await expect(page.locator("#plan-sign")).toBeFocused();
    await expect(page.locator("#plan-sign")).toHaveValue("30");
    await expect(page.locator("#plan-capacity")).toHaveValue("60");
    await expect(page.locator("#plan-summary")).toContainText("10 of 10 completed");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.locator("#plan-revert").tap();
    await expect(page.locator("#plan-sign")).toHaveValue("60");
    expect(effects).toEqual([]);
  });
});
