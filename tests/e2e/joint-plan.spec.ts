import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({viewport:{width:1440,height:900}, reducedMotion:"reduce"});

type Branch = {
  id:string; rev:number; parent_id:string|null;
  graph:{schema_version:number;nodes:{id:string;data:Record<string,unknown>}[]};
};
const card = (b:Branch,id:string) => b.graph.nodes.find(n=>n.id===id)!.data;
async function read(page:Page,id:string):Promise<Branch> {
  const response = await page.request.get("/api/branches/"+encodeURIComponent(id));
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function fork(page:Page,parent:string,button:string,version:number) {
  const reply = page.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/api/branches/"+parent+"/fork"));
  await page.locator(button).click();
  const response = await reply;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().upgrade).toBe("routed-week/"+(version-1));
  const id = (await response.json()).id;
  await expect(page.locator("#branch-select")).toHaveValue(id);
  const saved = await read(page,id);
  expect(saved.graph.schema_version).toBe(version);
  expect(saved.parent_id).toBe(parent);
  expect(saved.id).not.toBe(parent);
  return saved;
}
async function apply(page:Page,id:string) {
  const saved = page.waitForResponse(r=>r.request().method()==="PUT" && r.url().endsWith("/api/branches/"+id));
  await page.locator("#joint-apply").click();
  expect((await saved).ok()).toBeTruthy();
  await expect(page.locator("#save-state")).toHaveText("Saved");
}
async function inspect(page:Page,ordinal:number,status:string) {
  await page.locator("#plan-case").fill(String(ordinal));
  await expect(page.locator("#joint-witness")).toHaveAttribute("data-disposition",status);
}

test("joint sign-off is a separate branch: spend together, retry only an explicit case, never waive authority",async({page})=>{
  const errors:string[]=[], forbidden:string[]=[];
  let advanced=false;
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    // The original v2 project may fetch its saved synthesis during load.
    // Neither upgraded variant may issue even a read for old-model features.
    if(!advanced && r.method()==="GET") return;
    if(/\/(actions|export|studio-export|synthesis|probe)(\/|$)/.test(path)) forbidden.push(path);
  });
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").click();
  await expect(page.locator("#plan-preview")).toBeVisible();
  const branch=page.locator("#branch-select"), summary=page.locator("#plan-summary");
  const original=await read(page,await branch.inputValue());
  advanced=true;
  const parent=await fork(page,original.id,"#plan-fork",3);
  await page.locator("#plan-joint-open").click();
  await expect(page.locator("#joint-preview")).toBeVisible();
  await expect(page.locator("#plan-export")).toHaveCount(0);
  const gate=page.locator("#plan-gate-state"), signer=page.locator("#plan-capacity");
  const translator=page.locator("#joint-capacity"), seconds=page.locator("#joint-work-seconds");
  const rate=page.locator("#joint-rate"), witness=page.locator("#joint-witness");
  await expect(gate).toHaveValue("unknown");
  await expect(signer).toHaveValue("60");
  await expect(translator).toHaveValue("");
  await expect(rate).toHaveValue("");
  await gate.selectOption("pass");
  await signer.fill("120");
  await seconds.fill("20");
  await translator.fill("20");
  await rate.fill("3600");
  const child=await fork(page,parent.id,"#joint-fork",4);
  await expect(page.locator("#joint-workspace")).toBeVisible();
  await expect(page.locator("#plan-export")).toBeEnabled();
  expect(card(child,"ap-sign").extraResources).toEqual([
    {resourceId:"translator",activeSeconds:20,rateCentsPerHour:3600},
  ]);
  expect(card(child,"ap-sign").retryEvents??[]).toEqual([]);
  expect(card(child,"ap-signer").availableSeconds).toBe(120);
  expect(card(child,"ap-translator").availableSeconds).toBe(20);
  await expect(summary).toContainText("9 of 10 completed");
  await inspect(page,8,"completed");
  await inspect(page,10,"deferred");
  await expect(witness).toContainText("390 s");
  await expect(witness.locator("[data-claim='withheld']")).toContainText(/Signer.*0 s.*withheld/i);
  await expect(witness.locator("[data-claim='deferred']")).toContainText(/Translator.*0 s.*short/i);
  const usage=page.locator("#joint-usage");
  await expect(usage.locator("[data-joint-pool='signer']")).toContainText(/60 s charged.*120 s planned/);
  await expect(usage.locator("[data-joint-pool='translator']")).toContainText(/20 s charged.*40 s planned/);
  for(const id of ["open-export","open-ai","open-field-records","synthesize-ap-intake","probe-ap-intake","mode-proof","plan-overlap"]) {
    const el=page.locator("#"+id);
    if(await el.isVisible()) await expect(el).toBeDisabled();
  }

  // A partial input hides results; trying a boundary does not rewrite the branch.
  await seconds.fill("0");
  await expect(page.locator("#plan-export")).toBeDisabled();
  await expect(page.locator("#joint-apply")).toBeDisabled();
  await expect(summary).not.toContainText("9 of 10 completed");
  await page.locator("#plan-revert").click();
  await translator.fill("39");
  await expect(summary).toContainText("9 of 10 completed");
  await translator.fill("40");
  await expect(summary).toContainText("10 of 10 completed");
  await page.locator("#plan-revert").click();
  expect((await read(page,child.id)).rev).toBe(child.rev);

  const choice=page.locator("#joint-retry-case"), outcome=page.locator("#joint-retry-outcome");
  await expect(choice.locator("option:not([value=''])")).toHaveText(["#8","#10"]);
  await choice.selectOption("8");
  await expect(page.locator("#joint-add-retry")).toBeDisabled();
  await expect(page.locator("#joint-apply")).toBeDisabled();
  await outcome.selectOption("pass");
  await page.locator("#joint-add-retry").click();
  await apply(page,child.id);
  await expect(summary).toContainText("8 of 10 completed");
  await inspect(page,8,"deferred");
  await expect(witness).toContainText(/retry deferred/i);
  await expect(witness.locator("[data-attempt='2'] [data-claim='charged']")).toHaveCount(0);
  await expect(usage.locator("[data-joint-pool='signer']")).toContainText(/60 s charged.*180 s planned/);
  await expect(usage.locator("[data-joint-pool='translator']")).toContainText(/20 s charged.*60 s planned/);
  await inspect(page,10,"deferred");
  await expect(witness.locator("[data-attempt='2']")).toHaveCount(0);

  await translator.fill("60");
  await signer.fill("179");
  await expect(summary).toContainText("9 of 10 completed");
  await signer.fill("180");
  await apply(page,child.id);
  await expect(summary).toContainText("10 of 10 completed");
  await inspect(page,8,"completed");
  await expect(witness).toContainText(/retry passed/i);
  await expect(witness.locator("[data-attempt='2'] [data-claim='charged']")).toHaveCount(2);

  for(const [result,stop] of [["unknown","unconfirmed"],["fail","exhausted"]]) {
    await page.locator("#joint-retry-edit-8").click();
    await outcome.selectOption(result);
    await page.locator("#joint-add-retry").click();
    await apply(page,child.id);
    await expect(summary).toContainText("9 of 10 completed");
    await inspect(page,8,"held");
    await expect(witness).toHaveAttribute("data-retry-stop",stop);
    await expect(witness).toContainText("Retry "+stop);
  }
  await page.reload();
  await expect(branch).toHaveValue(child.id);
  await inspect(page,8,"held");
  await expect(witness).toHaveAttribute("data-retry-stop","exhausted");
  expect(card(await read(page,child.id),"ap-sign").retryEvents).toEqual([
    {ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"fail"},
  ]);
  if(process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path:join(process.env.AXIOM_STUDIO_SCREENS,"joint-child.png"),animations:"disabled",
  });
  await gate.selectOption("fail");
  await expect(summary).toContainText("2 rejected");
  await inspect(page,8,"rejected");
  await expect(witness.locator("[data-attempt='2']")).toHaveCount(0);
  await page.locator("#plan-revert").click();
  await page.locator("#plan-return").click();
  await expect(branch).toHaveValue(parent.id);
  await expect(gate).toHaveValue("unknown");
  await expect(signer).toHaveValue("60");
  await expect(page.locator("#joint-workspace")).not.toBeVisible();
  for(const saved of [parent,original]) {
    const current=await read(page,saved.id);
    expect(current.rev).toBe(saved.rev);
    expect(current.graph).toEqual(saved.graph);
  }
  expect(errors).toEqual([]);
  expect(forbidden).toEqual([]);
});
