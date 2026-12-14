import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { openPlan } from "./advancedWalk";
import { openAccounting } from "./open";

test.use({ viewport: {width: 1440, height: 900}, reducedMotion: "reduce" });
const packet = async (name: string) => JSON.parse(await readFile("fixtures/studio/" + name + ".json", "utf8"));
const release = "Payment requires sign-off by an AP reviewer.";

async function start(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").press("Enter");
  await page.locator("#ap-investigate").press("Enter");
  await expect(page.locator("#ap-predict")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(release);
  await page.locator('#ap-prediction [value="cannot_tell"]').press("Space");
  await expect(page.locator("#ap-policy")).toHaveCount(0);
  await page.locator("#ap-begin").press("Enter");
}

test("a synthetic authority rule appears only on reveal; uncertainty is not consent or payment", async ({page})=>{
  await start(page);
  await expect(page.locator("#ap-reveal #ap-policy")).toContainText(release);
  await expect(page.locator("#ap-reveal #ap-policy")).toContainText("Synthetic exercise policy");
  await page.reload();
  await expect(page.locator("#ap-reveal #ap-policy")).toContainText(release);
  for (const [step,choice] of ["cannot_tell","compare_fields","cannot_tell","footer_absent"].entries()) {
    await expect(page.locator("#ap-revise input:checked")).toHaveCount(0);
    await page.locator('#ap-revise [value="'+choice+'"]').press("Space");
    if (step<3) await page.locator("#ap-next").press("Enter");
  }
  const results=page.waitForResponse(r=>r.url().endsWith("/ap-practice") && r.request().method()==="POST");
  await page.locator("#ap-submit").press("Enter");
  expect(await (await results).json()).toMatchObject({
    stage:"review", revision:{authority:"cannot_tell"}, review:{status:"abstained"}, policy:{version:"ap-release/1"},
  });
  await expect(page.locator("#ap-practice-rail")).toHaveAttribute("data-verdict","abstained");
  await page.locator("#ap-read").press("Enter");
  await expect(page.locator("#ap-defense")).toContainText(release);
  await expect(page.locator("#ap-defense")).toContainText("does not grant approval");
});

test("an old or incomplete policy response cannot supply a guessed answer or enable revision", async ({page})=>{
  // Fault injection only: remove the issued control from a real response.
  // Opening the new exercise also re-reads it by project id. Fault both
  // responses so a valid revalidation cannot repair the missing policy.
  await page.route("**/ap-practice", async route=>{
    const response=await route.fetch();
    const body=await response.json();
    expect(body.policy.version).toBe("ap-release/1");
    delete body.policy;
    await route.fulfill({response,json:body});
  });
  await start(page);
  await expect(page.getByRole("alert").filter({hasText:"policy is unavailable"})).toBeVisible();
  await expect(page.locator("#ap-revise,#ap-submit,#ap-defense,#board")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(release);
});

test("the AP route switches at 330 seconds, never labels modeled completion as a release",async({page})=>{
  const result=await page.request.post("/api/studio/import",{data:await packet("ap.axiom")});
  expect(result.ok()).toBeTruthy();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue((await result.json()).branch_id);
  const input=page.locator("#inline-value-ap-exception");
  const duration=page.locator('[data-id="ap-exception"] .live-duration');
  const metric=page.locator('[data-id="ap-outcome"] .live-output');
  for(let n=0;n<3 && !(await input.isVisible());n++) await page.locator(".react-flow__controls-zoomin").click();
  await expect(input).toHaveValue("360");
  await expect(input).toHaveAccessibleName(/seconds/);
  await expect(duration).toHaveText("6 min");
  await expect(metric).toHaveText("9 completed in model");
  for(const [seconds,completed] of [[331,9],[330,10],[300,10],[360,9]]) {
    await input.fill(String(seconds));
    await input.press("Enter");
    await expect(input).toHaveValue(String(seconds));
    await expect(metric).toHaveText(completed+" completed in model");
    if(seconds%60===0) await expect(duration).toHaveText(seconds/60+" min");
    else await expect(duration).toHaveCount(0);
  }
});

for(const version of [3,4]) test("v"+version+" keyboard card focus leads to its own budget without changing model",async({page})=>{
  const joint=version===4;
  const graph=await packet(joint?"ap-joint.graph":"ap-plan.graph");
  const saved=await openPlan(page,graph);
  const card=page.locator(joint?'[data-id="ap-translator"] article':'[data-id="ap-signer"] article');
  const destination=page.locator(joint?"#joint-capacity":"#plan-capacity");
  await card.press("Enter");
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue(joint?"20":"60");
  if(joint) {
    if (!await page.locator("#plan-limit-run").isVisible()) await page.locator("#plan-limits > summary").click();
    await page.locator("#plan-limit-run").press("Enter");
    const report=page.locator("#plan-limit-report");
    await expect(report.locator(".limit-witness")).toContainText("At 39 s");
    await expect(report.locator(".limit-witness")).toContainText("19 s left");
    await expect(report).toContainText("At 40 s: 1 gained");
  }
  const loaded=await (await page.request.get("/api/branches/"+saved.id)).json();
  expect(loaded.graph).toEqual(saved.graph);
  expect(loaded.rev).toBe(saved.rev);
});

test("private source blocks a numeric contract even without excerpts and without a fixture charge",async({page})=>{
  const usage=async()=> (await page.request.get("/api/usage")).json();
  const initial=await usage();
  expect(initial.provider).toBe("fixture");
  await openAccounting(page);
  const id=await page.locator("#branch-select").inputValue();
  const branch=await (await page.request.get("/api/branches/"+id)).json();
  const bp=branch.blueprint_id;
  const stress=(numeric:boolean)=>page.request.post("/api/stress",{headers:{"X-AXIOM-Expected-Provider":initial.provider_guard},
    data:{branch_id:id,blueprint_id:bp,request_id:randomUUID(),target_id:"review",base_rev:branch.rev,source_spans:[],
      args:{lever:"capacity",...(numeric?{contract:{demand_units:11,capacity_units:4}}:{})}}});
  const clean=await stress(true);
  expect(clean.status(),clean.ok()?"":await clean.text()).toBe(200);
  const canary="Private synthetic entry "+randomUUID();
  const source=await page.request.post("/api/blueprints/"+bp+"/sources",{data:{
    title:"Local synthetic record",text:canary,share_scope:"private",
  }});
  expect(source.ok()).toBe(true);
  const before=await usage();
  const refusal=await stress(true);
  expect(refusal.status()).toBe(422);
  expect((await refusal.json()).code).toBe("provider_blocked");
  expect(await refusal.text()).not.toContain(canary);
  const after=await usage();
  expect(after.by_status).toEqual(before.by_status);
  expect(after.spent_or_held_microusd).toBe(before.spent_or_held_microusd);
  const question=await stress(false);
  expect(question.status()).toBe(200);
  expect(await question.text()).not.toContain(canary);
});
