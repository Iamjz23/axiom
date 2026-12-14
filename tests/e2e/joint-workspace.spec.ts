import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport:{width:1280, height:799}, reducedMotion:"reduce" });

async function preview(page:Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").press("Enter");
  await page.locator("#plan-fork").press("Enter");
  await expect(page.locator("#plan-workspace")).toBeVisible();
  const parent = await page.locator("#branch-select").inputValue();
  await page.locator("#plan-joint-open").press("Enter");
  await expect(page.locator("#joint-preview")).toBeVisible();
  await expect(page.locator("#plan-heading")).toBeFocused();
  return parent;
}

async function capture(page:Page, name:string) {
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path:join(process.env.AXIOM_STUDIO_SCREENS, "joint-" + name + ".png"), animations:"disabled",
  });
}

test("Unconfirmed gate and missing capacity remain distinct. Invalid preview and cancel leave no effects", async ({page}) => {
  const parent = await preview(page);
  const writes:string[] = [];
  page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
  const summary = page.locator("#plan-summary");
  await expect(summary).toContainText("2 held");
  await expect(page.locator("#joint-witness")).toHaveAttribute("data-disposition","held");
  await expect(page.locator("#joint-witness")).not.toContainText("Translator");
  await page.locator("#plan-gate-state").selectOption("pass");
  await expect(summary).toContainText("capacity unknown");
  await expect(page.locator("#joint-witness")).toHaveAttribute("data-disposition","capacity_unknown");
  await expect(page.locator("#joint-witness [data-claim='charged']")).toHaveCount(0);
  await page.locator("#joint-example").press("Enter");
  await expect(page.locator("#joint-rate")).toHaveValue("");
  await expect(summary).toContainText("9 of 10 completed");
  await expect(page.locator("#joint-witness")).toContainText("390 s kept");
  await expect(page.locator('.react-flow__edge[data-id="joint-link-0"]')).toHaveCount(1);
  await capture(page,"preview");
  await page.locator(".hud-outcome").filter({hasText:"Charged work"}).hover();
  await expect(page.locator("#studio-hud [role=tooltip]").filter({hasText:"Charged work"})).toBeVisible();
  await page.locator("#plan-revert").click();
  await expect(summary).toContainText("2 held");
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#joint-example").press("Enter");
  await page.locator("#plan-trace").press("Enter");
  await expect(page.locator("#studio-playback")).toBeVisible();
  await page.locator("#joint-signer-seconds").fill("");
  await expect(page.locator("#studio-playback,#joint-witness,#studio-hud,#board,#joint-usage")).toHaveCount(0);
  await expect(page.locator("#plan-trace")).toBeDisabled();
  await expect(page.locator("#joint-fork")).toBeDisabled();
  await page.locator("#plan-revert").press("Enter");
  await expect(summary).toContainText("2 held");
  await page.locator("#plan-return").press("Enter");
  await expect(page.locator("#plan-joint-open")).toBeFocused();
  await expect(page.locator("#branch-select")).toHaveValue(parent);
  expect(writes).toEqual([]);
});

test("Only the attempted retry is traced; both partners highlight together and saved remove is reversible", async ({page}) => {
  const parent = await preview(page);
  await page.locator("#joint-example").press("Enter");
  await expect(page.locator("#plan-gate-state")).toHaveValue("unknown");
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#joint-fork").press("Enter");
  await expect(page.locator("#joint-workspace")).toBeVisible();
  const id = await page.locator("#branch-select").inputValue();
  const read = async () => (await page.request.get("/api/branches/"+id)).json();
  const child = await read();
  expect(child.graph.edges.some((e:{id:string}) => e.id.startsWith("joint-link-"))).toBe(false);
  await page.locator("#joint-retry-case").selectOption("8");
  await expect(page.locator("#joint-retry-outcome")).toHaveValue("");
  await expect(page.locator("#joint-add-retry")).toBeDisabled();
  await page.locator("#joint-cancel-retry").press("Enter");
  await expect(page.locator("#joint-retry-case")).toBeFocused();
  await page.locator("#joint-retry-case").selectOption("8");
  await page.locator("#joint-retry-outcome").selectOption("pass");
  await page.locator("#joint-add-retry").press("Enter");
  await expect(page.locator("#joint-retry-edit-8")).toBeFocused();
  await expect(page.locator("#plan-case")).toHaveValue("8");
  await expect(page.locator("#plan-summary")).toContainText("2 deferred");
  await expect(page.locator("#joint-witness")).toContainText("200 s kept");
  await expect(page.locator("#joint-witness")).not.toContainText("Retry passed");
  await expect(page.locator("#branch-select")).toBeDisabled();
  await page.locator("#plan-trace").press("Enter");
  const player = page.locator("#studio-playback");
  await expect(player).toBeFocused();
  await expect(page.locator("#playback-order")).toHaveValue("8");
  for (const step of ["ap-intake","ap-split","ap-standard","ap-approval","ap-sign","ap-sign"]) {
    await page.locator("#playback-next").press("Enter");
    await expect(page.locator('[data-id="'+step+'"] [data-trace="current"]')).toBeVisible();
    await expect(page.locator(".trace-token")).toHaveCount(0);
    if (step === "ap-sign") for (const pool of ["ap-signer","ap-translator"]) {
      await expect(page.locator('[data-id="'+pool+'"] [data-trace="resource"]')).toBeVisible();
    }
  }
  await expect(player).toHaveAttribute("data-attempt","2");
  await expect(player).toHaveAttribute("data-disposition","deferred");
  await expect(page.locator("#playback-next")).toBeDisabled();
  await expect(page.locator("#playback-toll")).toContainText("200 s");
  await expect(page.locator(".edge-current")).toHaveCount(0);
  await capture(page,"trace");
  await player.press("Escape");
  await expect(page.locator("#plan-trace")).toBeFocused();
  expect((await read()).rev).toBe(child.rev);
  const saved = async (button:string) => {
    await page.locator(button).press("Enter");
    await expect(page.locator("#save-state")).toHaveText("Saved");
  };
  await saved("#joint-apply");
  await page.locator("#joint-retry-remove-8").press("Enter");
  await expect(page.locator("#joint-retry-case")).toBeFocused();
  await saved("#joint-apply");
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await saved("#plan-undo");
  await expect(page.locator("#plan-summary")).toContainText("8 of 10 completed");
  await expect(page.locator("#joint-retry-edit-8")).toBeVisible();
  await saved("#plan-redo");
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await expect(page.locator("#joint-retry-edit-8")).toHaveCount(0);
  expect((await read()).graph.edges).toEqual(child.graph.edges);
  await page.locator("#plan-return").press("Enter");
  await expect(page.locator("#branch-select")).toHaveValue(parent);
  await expect(page.locator("#plan-workspace")).toBeVisible();
});

test.describe("paired work at 200% equivalent", () => {
  test.use({hasTouch:true});
  test("coarse targets and forced colours keep the budget table, trace and retry controls reachable", async ({page}) => {
    await preview(page);
    await page.emulateMedia({forcedColors:"active",reducedMotion:"reduce"});
    await page.setViewportSize({width:640,height:400});
    expect(await page.evaluate(() => document.querySelector(".plan-rail")!.getBoundingClientRect().top >=
      document.querySelector("#plan-inspection")!.getBoundingClientRect().bottom-1)).toBe(true);
    await page.locator("#joint-example").tap();
    await page.locator("#plan-gate-state").selectOption("pass");
    await page.locator("#plan-trace").tap();
    await expect(page.locator("#studio-playback")).toBeVisible();
    await page.locator("#joint-retry-case").selectOption("10");
    await expect(page.locator("#studio-playback")).toHaveCount(0);
    await page.locator("#joint-retry-outcome").selectOption("unknown");
    await page.locator("#joint-add-retry").tap();
    await expect(page.locator("#plan-case")).toHaveValue("10");
    // Case #10 never reached verification. The proposed second outcome stays unused.
    await expect(page.locator("#joint-witness [data-attempt='2']")).toHaveCount(0);
    await expect(page.locator("#joint-witness")).not.toContainText("Retry unconfirmed");
    expect(await page.locator("#joint-add-retry").evaluate(e=>e.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    await page.locator("#plan-return").tap();
    await expect(page.locator("#plan-workspace")).toBeVisible();
  });
});

test("Native paired sign-off changes refresh the resource witness and HUD under 100 ms p95", async ({page}) => {
  await preview(page);
  await page.locator("#joint-example").press("Enter");
  const gate = page.locator("#plan-gate-state");
  const samples:number[] = [];
  for (let i=0; i<24; i++) {
    await page.evaluate(pass => {
      const root = document.documentElement as HTMLElement & { pairPaint?:Promise<number> };
      root.pairPaint = new Promise(resolve => {
        window.addEventListener("keydown", () => {
          const start = performance.now();
          const check = () => {
            if (document.querySelector("#joint-witness")?.getAttribute("data-disposition") === (pass?"deferred":"held")
                && document.querySelector("#studio-hud")?.textContent?.includes((pass?"9":"8")+" of 10 served")
                && document.querySelector("[data-joint-pool='translator']")?.textContent?.includes(" "+(pass?"20":"0")+" s charged")) {
              requestAnimationFrame(()=>resolve(performance.now()-start));
            } else if (performance.now()-start>700) resolve(-1);
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }, {once:true,capture:true});
      });
    }, i%2===0);
    await gate.press(i%2===0?"ArrowDown":"ArrowUp");
    const latency = await page.evaluate(() => {
      const root = document.documentElement as HTMLElement & { pairPaint?:Promise<number> };
      return Promise.race([root.pairPaint!,new Promise<number>(resolve=>setTimeout(()=>resolve(-1),1000))]);
    });
    expect(latency).toBeGreaterThan(0);
    samples.push(latency);
  }
  const p95 = samples.sort((a,b)=>a-b)[Math.ceil(.95*samples.length)-1];
  console.log("Paired sign-off AP, 24 native changes, p95 ms: "+p95.toFixed(1));
  expect(p95).toBeLessThan(100);
  await page.locator("#plan-revert").press("Enter");
});
