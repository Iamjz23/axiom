import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { Q47 } from "./q47";

test.use({ viewport:{width:1280,height:799}, reducedMotion:"reduce" });

async function begin(page:Page, text=Q47) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#studio-prompt").fill(text);
  const opening = page.waitForResponse(r=>r.url().endsWith("/api/case-intake"));
  await page.locator("#case-save").press("Enter");
  const record=await (await opening).json();
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  return record;
}

test("Unknown clock stays unknown; stale or duplicate candidates don't become one-click records",async({page})=>{
  await begin(page,Q47.replace("R2 approved.","Q48/R2 approved.")+"\n16:01 | Portal | R2 receipt #337");
  await expect(page.locator("#case-pick-receipt, #case-pick-approval")).toHaveCount(0);
  await page.locator("#case-pick-deadline").press("Enter");
  const row=page.locator(".case-line").filter({hasText:"R2 receipt #8732"});
  await row.locator(".line-details").press("Enter");
  await row.getByRole("combobox").selectOption("receipt");
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
  await expect(page.locator("#case-shift")).toHaveCount(0);
  await page.locator("#case-clock").press("Space");
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","late");
  await page.locator("#case-record").fill("Q48");
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
  await expect(page.locator("#case-save-links")).toBeDisabled();
});

test("A stale scope at confirmation cannot attach its old quote, even if the source hash and branch rev match",async({page})=>{
  const {branch_id}=await begin(page);
  const receipt="/api/branches/"+branch_id+"/case-receipt";
  const state=await (await page.request.get(receipt+"?base_rev=0")).json();
  await page.locator("#studio-sources").press("Enter");
  await page.locator("#source-list button").first().click();
  const source=page.locator("#source-body");
  await expect(source).toHaveValue(Q47);
  await source.evaluate((el:HTMLTextAreaElement)=>{el.focus();el.setSelectionRange(976,1040);});
  await page.locator("#use-selection").press("Enter");
  await expect(page.locator("#attach-claim")).toContainText("Check the handoff");
  const update=await page.request.put(receipt,{data:{
    version:1,base_rev:0,source_id:state.source_id,source_sha256:state.source_sha256,expected_receipt:state.receipt,
    choices:{record:"Q47",revision:"R2",clock:"unknown",cutoff:null,inclusive:null,terms:null,
      picks:{receipt:{start:976,end:1040,revision:"R2"}}},
  }});
  expect(update.ok()).toBeTruthy();
  await page.locator("#attach-claim").click();
  await expect(page.locator("#source-error")).toContainText("could not be confirmed");
  await expect(page.locator("#attach-claim,#source-body")).toHaveCount(0);
  const branch=await (await page.request.get("/api/branches/"+branch_id)).json();
  expect(branch.rev).toBe(0);
  expect(branch.graph.nodes).toHaveLength(1);
});

test("Enter opens the original selected line, UI respects a separate standalone claim", async({page})=>{
  const {branch_id}=await begin(page);
  const row=page.locator(".case-line").filter({hasText:"receipt #8732"});
  await row.locator(".line-details").press("Space");
  await row.getByRole("button",{name:"Open original line"}).press("Enter");
  const body=page.locator("#source-body");
  await expect(body).toBeFocused();
  await expect.poll(()=>body.evaluate((el:HTMLTextAreaElement)=>el.value.slice(el.selectionStart,el.selectionEnd))).toBe(Q47.slice(976,1040));
  await page.locator("#claim-target").selectOption("");
  await page.locator("#use-selection").press("Enter");
  await expect(page.locator("#attach-claim")).toContainText("standalone");
  await page.locator("#attach-claim").press("Space");
  await expect(page.locator("#attach-note")).toContainText("standalone");
  await expect.poll(async()=>{
    const state=await (await page.request.get("/api/branches/"+branch_id)).json();
    return [state.rev,state.graph.nodes.length,state.graph.edges.length];
  }).toEqual([1,2,0]);
});

test.describe("Zoom and touch",()=>{
  test.use({viewport:{width:640,height:400},hasTouch:true,forcedColors:"active"});
  test("200% equivalent available space, touch and forced colors preserve timing and all controls",async({page})=>{
    await begin(page);
    await page.locator("#case-clock").tap();
    for(const role of ["receipt","deadline","approval","submitted","assigned","requested"]) {
      const button=page.locator("#case-pick-"+role);
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await button.tap();
    }
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","late");
    await page.locator("#case-shift").fill("2");
    await expect(page.locator("#case-shift-result")).toContainText("16:00");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    for(const id of ["case-outcome","case-shift","case-shift-result","case-save-links"]) {
      const item=page.locator("#"+id);
      await item.scrollIntoViewIfNeeded();
      const box=await item.boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x+box!.width).toBeLessThanOrEqual(641);
    }
    await page.locator("#case-save-links").tap();
    await expect(page.locator(".case-links")).toContainText("Links saved");
  });
});

test("Native keyboard toggles refresh actual receipt, clock basis and conditional preview in under 100 ms p95",async({page})=>{
  await begin(page);
  for(const role of ["requirements","requested","assigned","approval","submitted","receipt","deadline"])
    await page.locator("#case-pick-"+role).press("Enter");
  const writes: string[]=[];
  page.on("request",r=>{if(!["GET","HEAD"].includes(r.method()))writes.push(r.url());});
  const clock=page.locator("#case-clock");
  const timings:number[]=[];
  for(let i=0;i<24;i++) {
    await page.evaluate(confirmed=>{
      const el=document.documentElement as HTMLElement & { casePaint?: Promise<number> };
      el.casePaint=new Promise(resolve=>{
        window.addEventListener("keydown",()=>{
          const start=performance.now();
          const watch=()=>{
            if(document.querySelector("#case-outcome")?.getAttribute("data-outcome")===(confirmed?"late":"unknown") &&
              document.querySelector("#case-gap")?.textContent?.includes(confirmed?"82 min":"Unknown") &&
              !!document.querySelector("#case-shift")===confirmed) {
              requestAnimationFrame(()=>resolve(performance.now()-start));
            } else if (performance.now()-start>700) resolve(-1);
            else requestAnimationFrame(watch);
          };
          requestAnimationFrame(watch);
        },{once:true,capture:true});
      });
    },i%2===0);
    await clock.press("Space");
    const elapsed=await page.evaluate(()=>{
      const root=document.documentElement as HTMLElement & {casePaint?:Promise<number>};
      return Promise.race([root.casePaint!,new Promise<number>(resolve=>setTimeout(()=>resolve(-1),1000))]);
    });
    expect(elapsed).toBeGreaterThan(0);
    timings.push(elapsed);
  }
  expect(writes).toEqual([]);
  const p95=timings.sort((a,b)=>a-b)[Math.ceil(0.95*timings.length)-1];
  console.log("Private Q47, 24 clock edits, native key to correct next paint p95 ms:",p95.toFixed(1));
  expect(p95).toBeLessThan(100);
  if(process.env.AXIOM_STUDIO_SCREENS) {
    await clock.press("Space");
    await page.locator("#case-save-links").press("Enter");
    await expect(page.locator(".case-links")).toContainText("Links saved");
    await page.locator("#case-shift").fill("2");
    await page.locator("#case-shift").blur();
    await page.locator("#case-pick-deadline").evaluate(el=>el.scrollIntoView({block:"center"}));
    await page.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,"case-confirmed.png"),animations:"disabled"});
  }
});
