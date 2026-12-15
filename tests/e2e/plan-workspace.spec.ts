import { readFile } from "node:fs/promises";
import { openSeed } from "./open";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: {width: 1280, height: 799}, reducedMotion: "reduce" });

async function capture(page: Page, name: string) {
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path:join(process.env.AXIOM_STUDIO_SCREENS, "plan-" + name + ".png"), animations: "disabled",
  });
}

async function localModel(page: Page, observed = false) {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  if (observed) {
    const split = data.graph.nodes[2].data;
    split.order = "observed";
    split.observedCases = Array.from({length: 10}, (_,i) => ({
      id: "case-private-" + (19-i), route: i < 8 ? "standard" : "exception",
    }));
    data.confidence["ap-split"].observedCases = {kind:"quoted",source_label:"Private log",source_excerpt:"Original private queue."};
  }
  const res = await page.request.post("/api/studio/import", { data });
  expect(res.ok()).toBeTruthy();
  const { branch_id } = await res.json();
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && req.url().includes("/api/")) writes.push(new URL(req.url()).pathname);
  });
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await page.locator('[data-id="ap-split"] .card__title').click();
  await page.locator("#plan-open").press("Enter");
  await expect(page.locator("#plan-heading")).toBeFocused();
  return { branch_id, writes, data };
}

async function sample(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").press("Enter");
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  const parent = await page.locator("#branch-select").inputValue();
  await page.locator("#plan-fork").press("Enter");
  await expect(page.locator("#plan-workspace")).toBeVisible();
  return { parent, child:await page.locator("#branch-select").inputValue() };
}

test("Reselecting an already loaded baseline preserves the comparison and frozen receipt", async ({ page }) => {
  await openSeed(page);
  const parent = await page.locator("#branch-select").inputValue();
  await page.locator("#fork-name").fill("Receipt check");
  await page.locator("#fork-button").click();
  await expect(page.locator("#branch-select")).not.toHaveValue(parent);
  await page.locator("#compare-button").click();
  const baseline = page.locator("#compare-left");
  await expect(baseline).toHaveValue(parent);
  const freeze = page.locator("#freeze-comparison");
  await expect(freeze).toBeEnabled();
  await freeze.click();
  const receipt = page.locator("#decision-run");
  await expect(receipt).toContainText("verified by local replay");
  const frozen = await receipt.innerText();
  await baseline.selectOption(parent);
  await expect(freeze).toBeEnabled();
  await expect(receipt).toHaveText(frozen);
});

test("A saved split never invents overlap, pricing, review authority or a time reduction", async ({page}) => {
  const {branch_id, writes} = await localModel(page);
  for (const id of ["ss","se","es","ee","capacity","reviewer"]) await expect(page.locator("#plan-"+id)).toHaveValue("");
  await expect(page.locator("#plan-gate-state")).toHaveValue("unknown");
  await expect(page.locator(".plan-assumptions summary")).toContainText("Exception 360 s");
  await expect(page.locator("#plan-overlap")).toHaveCount(0);
  await expect(page.locator("#studio-hud")).toHaveCount(0);
  await expect(page.locator("#plan-trace")).toBeDisabled();
  await expect(page.locator("#plan-fork")).toBeDisabled();
  await page.locator("#plan-reviewer").fill("Finance reviewer");
  for (const [id, n] of Object.entries({ss:7,se:1,es:1,ee:1})) await page.locator("#plan-"+id).fill(String(n));
  await expect(page.locator("#plan-summary")).toContainText("9 reached sign-off check");
  await page.locator("#plan-gate-state").selectOption("pass");
  await expect(page.locator("#plan-summary")).toContainText("capacity unknown");
  await expect(page.locator("#plan-fork")).toBeDisabled();
  await page.locator("#plan-confirm").check();
  await expect(page.locator("#plan-fork")).toBeEnabled();
  await page.locator("#plan-ss").fill("7.0");
  await expect(page.locator("#plan-confirm")).not.toBeChecked();
  await expect(page.locator("#plan-trace")).toBeDisabled();
  await expect(page.locator("#studio-hud")).toHaveCount(0);
  await page.locator("#plan-return").click();
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  expect(writes).toEqual([]);
});

test("Ordered rows require confirmation, preserve the original IDs, and never surface IDs in the case reader", async ({page}) => {
  const {branch_id,writes,data} = await localModel(page,true);
  const read = async (id:string) => (await page.request.get("/api/branches/"+id)).json();
  const original = await read(branch_id);
  await expect(page.locator("#plan-ss,#plan-overlap")).toHaveCount(0);
  await page.locator("#plan-reviewer").fill("Finance reviewer");
  for (let i=1; i<=10; i++) {
    if (i===9) await page.locator("#plan-next-rows").click();
    await expect(page.locator("#plan-row-"+i)).toHaveValue("");
    await expect(page.locator("#plan-trace")).toBeDisabled();
    await page.locator("#plan-row-"+i).selectOption(i===1?"unknown":i===8?"exception":"standard");
  }
  await expect(page.locator("#plan-preview")).not.toContainText("case-private-");
  await expect(page.locator("#plan-preview")).not.toContainText("Original private");
  await expect(page.locator("#plan-fork")).toBeDisabled();
  await page.locator("#plan-confirm").check();
  await page.locator("#plan-fork").click();
  await expect(page.locator("#plan-workspace")).toBeVisible();
  await expect(page.locator("#plan-row-1")).toBeDisabled();
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  await expect(page.locator("#plan-inspection")).toContainText("Classification missing");
  const child = await read(await page.locator("#branch-select").inputValue());
  const rows = child.graph.nodes.find((n:{id:string}) => n.id==="ap-approval").data.observedCases;
  expect(rows.map((row:{id:string}) => row.id)).toEqual(data.graph.nodes[2].data.observedCases.map((row:{id:string})=>row.id));
  expect(rows[0].route).toBe("unknown");
  expect(rows[7].route).toBe("exception");
  expect((await read(branch_id)).graph).toEqual(original.graph);
  expect(writes).toEqual(["/api/branches/"+branch_id+"/fork"]);
});

test("Trace, undo and return to v2; legacy comparison refuses a two-decision peer", async ({page}) => {
  const {parent,child} = await sample(page);
  const read = async () => (await page.request.get("/api/branches/"+child)).json();
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-trace").press("Enter");
  const player = page.locator("#studio-playback");
  await expect(player).toBeFocused();
  await expect(page.locator("#playback-order")).toHaveValue("10");
  for (const step of ["ap-intake","ap-split","ap-exception","ap-approval","ap-sign"]) {
    await page.locator("#playback-next").press("Enter");
    await expect(page.locator('[data-id="'+step+'"] [data-trace="current"]')).toBeVisible();
    await expect(page.locator(".trace-token")).toHaveCount(0);
  }
  await expect(player).toHaveAttribute("data-disposition","deferred");
  await expect(page.locator("#playback-toll")).toContainText("390 s");
  await expect(page.locator("#playback-next")).toBeDisabled();
  await expect(page.locator("#plan-inspection")).toContainText("60 s · 0 s left");
  await capture(page, "trace");
  await player.press("Escape");
  await expect(page.locator("#plan-trace")).toBeFocused();
  await page.locator("#plan-apply").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#plan-overlap").selectOption("0");
  await expect(page.locator("#plan-inspection")).toContainText("Deferral moved from #10 to #8");
  await expect(page.locator("#branch-select")).toBeDisabled();
  await capture(page, "displaced");
  await page.locator("#plan-apply").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#plan-undo").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#plan-ee")).toHaveValue("1");
  expect((await read()).graph.nodes.find((n:{id:string}) => n.id==="ap-approval").data.jointCounts.ee).toBe(1);
  await page.locator("#plan-redo").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#plan-ee")).toHaveValue("0");
  await page.locator("#plan-return").click();
  await expect(page.locator("#branch-select")).toHaveValue(parent);
  await page.locator("#compare-button").click();
  await page.locator("#compare-left").selectOption(child);
  await expect(page.locator("#compare-error")).toContainText("two-decision variant");
  await expect(page.locator("#freeze-comparison")).toHaveCount(0);
});

test("Narrow, forced-color preview remains navigable and clears stale traces before an invalid edit", async ({page}) => {
  await sample(page);
  await page.emulateMedia({reducedMotion:"reduce",forcedColors:"active"});
  await page.setViewportSize({width:640,height:400});
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-case").fill("10");
  await page.locator("#plan-trace").press("Enter");
  await expect(page.locator("#studio-playback")).toBeVisible();
  await page.locator("#plan-capacity").fill("");
  await expect(page.locator("#studio-playback,#board,#studio-hud")).toHaveCount(0);
  await expect(page.locator("#plan-apply")).toBeDisabled();
  await page.locator("#plan-revert").press("Enter");
  await expect(page.locator("#plan-gate-state")).toHaveValue("unknown");
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth+1)).toBeTruthy();
  await page.locator("#plan-return").press("Enter");
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
});

test("Two-decision local gate changes match ledger and HUD in under 100 ms p95", async ({page}) => {
  await sample(page);
  const timings:number[] = [];
  const gate = page.locator("#plan-gate-state");
  await gate.focus();
  for (let i=0;i<24;i++) {
    const count = i % 2 === 0 ? 9 : 8;
    await page.evaluate(expected => {
      const root = document.documentElement as HTMLElement & { planPaint?: Promise<number> };
      root.planPaint = new Promise(resolve => {
        window.addEventListener("keydown", () => {
          const start = performance.now();
          const check = () => {
            const text = expected + " of 10";
            if (document.querySelector("#plan-summary")?.textContent?.includes(text + " completed") &&
                document.querySelector("#studio-hud")?.textContent?.includes(text + " served")) {
              requestAnimationFrame(() => resolve(performance.now() - start));
            } else if (performance.now() - start > 700) resolve(-1);
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }, { capture:true, once:true });
      });
    }, count);
    await gate.press(i%2===0 ? "ArrowDown" : "ArrowUp");
    const elapsed = await page.evaluate(async () => {
      const root = document.documentElement as HTMLElement & { planPaint?: Promise<number> };
      return Promise.race([root.planPaint!, new Promise<number>(resolve => setTimeout(() => resolve(-1),1000))]);
    });
    expect(elapsed).toBeGreaterThan(0);
    timings.push(elapsed);
  }
  const p95 = timings.sort((a,b) => a-b)[Math.ceil(0.95*timings.length)-1];
  console.log("Two-decision AP, 24 native gate changes, p95 ms: " + p95.toFixed(1));
  expect(p95).toBeLessThan(100);
  await page.locator("#plan-revert").click();
});
