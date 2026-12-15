import { expect, test, type Browser, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { GraphPayload } from "../../web/src/domain/snapshot";
import { archive, canary, data, offline, openPlan } from "./advancedWalk";

type Branch=Awaited<ReturnType<typeof openPlan>>;
const file=async (name:string)=>JSON.parse(await readFile("fixtures/studio/"+name+".json","utf8"));
async function fork(page:Page, id:string, graph:GraphPayload):Promise<Branch> {
  const response=await page.request.post("/api/branches/"+id+"/fork",{data:{
    child_id:"br_"+randomUUID().slice(0,12),base_rev:0,name:canary+" option",graph}});
  expect(response.status(),response.ok()?"":await response.text()).toBe(201);
  const key=(await response.json()).id;
  const branch=await page.request.get("/api/branches/"+key);
  expect(branch.ok()).toBe(true);
  const child=await branch.json();
  expect(child.parent_id).toBe(id);
  return child;
}
async function save(page:Page, parent:Branch, g:GraphPayload) {
  const child=await fork(page,parent.id,g);
  // The branch list is not polled for out-of-tab edits.
  await page.goto("/");
  await expect(page.locator("#branch-select")).toBeEnabled();
  await page.locator("#branch-select").selectOption(child.id);
  await expect(page.locator("#branch-select")).toHaveValue(child.id);
  return child;
}

async function parentV2(page:Page, build:(g:GraphPayload)=>void) {
  const seed=await file("ap.axiom");
  const response=await page.request.post("/api/studio/import",{data:seed});
  expect(response.ok()).toBe(true);
  build(seed.graph);
  return fork(page,(await response.json()).branch_id,seed.graph);
}

async function ordinary(browser:Browser,artifact:Awaited<ReturnType<typeof archive>>,checks:(p:Page)=>Promise<void>) {
  const path=test.info().outputPath("axiom-sim-routed.html");
  await writeFile(path,artifact.html);
  const allowed=pathToFileURL(path).href;
  const context=await browser.newContext({offline:true,serviceWorkers:"block"});
  try {
    const errors:string[]=[];
    context.on("request",r=>{if(r.url()!==allowed||r.resourceType()!=="document")errors.push(r.url());});
    const p=await context.newPage();
    p.on("pageerror",err=>errors.push(err.message));
    p.on("websocket",ws=>errors.push(ws.url()));
    p.on("console",e=>{if(e.type()==="error")errors.push(e.text());});
    await p.goto(allowed);
    const packet=JSON.parse((await p.locator("#packet").textContent())!);
    expect(packet.version).toBe(1);
    expect(packet.comparison).toBe(artifact.comparison);
    expect(packet.before===null).toBe(artifact.comparison!=="matched");
    await expect(p.locator("#served")).toBeVisible();
    await expect(p.locator("#comparison")).toHaveAttribute("data-comparison",artifact.comparison);
    await checks(p);
    expect(errors).toEqual([]);
  } finally {await context.close();}
}

async function position(p:Page,ordinal:number,before:string|null,after:string) {
  await p.locator("#case-ordinal").fill(String(ordinal));
  await expect(p.locator("#case-disposition")).toHaveText(after);
  if(before===null) await expect(p.locator("#case-before")).toHaveCount(0);
  else await expect(p.locator("#case-before")).toHaveText(before);
}

for(const v of [2,3,4] as const) {
  for(const kind of ["changed","removed"] as const) test("V1 portable v"+v+": "+kind+" decision owner is a solo model",async({page,browser})=>{
    const parent=v===2?await parentV2(page,()=>{}):await openPlan(page,await file(v===3?"ap-plan.graph":"ap-joint.graph"));
    const g=structuredClone(parent.graph);
    if(kind==="changed") data(g,"ap-demand").decisionOwner=canary+"-owner";
    else delete data(g,"ap-demand").decisionOwner;
    const child=await save(page,parent,g);
    const artifact=await archive(page,child,"unpaired");
    expect(artifact.card).not.toMatch(/Matched parent|Same ordered cases|\d+ gained|\d+ lost|winner/i);
    expect(artifact.card).toContain("CAD");
    expect(artifact.card+artifact.html).not.toContain("AP lead");
    const solo=async(p:Page)=>{
      await expect(p.locator("#before,#delta-completed")).toHaveCount(0);
      await expect(p.locator("#currency")).toContainText("CAD");
      await expect(p.locator("#served")).toHaveText(v===3?"8 / 10":"9 / 10");
      await position(p,10,null,v===3?"held":"deferred");
    };
    if(v===2) await ordinary(browser,artifact,solo);
    else await offline(browser,artifact,child,null,solo);
  });
}

test("V1 portable v2: actual parent 9 to 10 is a strict superset; changing mix drops ordinal pairing",async({page,browser})=>{
  const parent=await parentV2(page,()=>{});
  const g=structuredClone(parent.graph);
  data(g,"ap-exception").activeSeconds=330;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  expect(artifact.card).toContain("Matched parent");
  expect(artifact.card).toContain("1 gained (#10), 0 lost");
  expect(artifact.card.replace(/No winner is implied\./gi,"")).not.toMatch(/winner|\d+ minutes saved/i);
  await ordinary(browser,artifact,async p=>{
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#served")).toHaveText("10 / 10");
    await expect(p.locator("#completion-movement")).toHaveText("1 gained, 0 lost");
    await position(p,10,"deferred","completed");
    await p.locator("#exceptions").fill("3");
    await p.locator("#exceptions").press("Enter");
    await expect(p.locator("#served")).toHaveText("9 / 10");
    await expect(p.locator("#completion-movement")).toHaveCount(0);
    await position(p,10,null,"deferred");
    await p.locator("#reset").click();
    await position(p,10,"deferred","completed");
  });
});

test("V1 portable v2: equal counts conceal displacement; observed order retained, not private case IDs",async({page,browser})=>{
  const parent=await parentV2(page,g=>{
    data(g,"ap-demand").requestedUnits=2;
    data(g,"ap-reviewer").availableSeconds=180;
    Object.assign(data(g,"ap-split"),{order:"observed",standardCases:1,exceptionCases:1,
      observedCases:[{id:canary+"-A",route:"exception"},{id:canary+"-B",route:"standard"}]});
    data(g,"ap-exception").activeSeconds=data(g,"ap-standard").activeSeconds=180;
  });
  const g=structuredClone(parent.graph);
  data(g,"ap-standard").activeSeconds=60;
  data(g,"ap-exception").activeSeconds=360;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  expect(artifact.card).toContain("1 gained (#2), 1 lost (#1)");
  expect(artifact.card.replace(/No winner is implied\./gi,"")).not.toMatch(/winner|\d+ minutes saved/i);
  await ordinary(browser,artifact,async p=>{
    await expect(p.locator("#before")).toHaveText("1 / 2");
    await expect(p.locator("#served")).toHaveText("1 / 2");
    await expect(p.locator("#exceptions")).toHaveCount(0);
    await expect(p.locator("#completion-movement")).toHaveText("1 gained, 1 lost");
    await position(p,1,"completed","deferred");
    await position(p,2,"deferred","completed");
  });
});

for(const status of ["fail","unknown"] as const) test("V1 portable v2: release "+status+", USD and charged work survive redaction",async({page,browser})=>{
  const parent=await parentV2(page,g=>{
    data(g,"ap-outcome").currency=data(g,"ap-demand").currency="USD";
    data(g,"ap-demand").unitPriceCents=100;
    Object.assign(data(g,"ap-split"),{holdGate:"release_check",holdPlacement:"before_exception"});
    data(g,"ap-exception").gates=[{id:"release_check",state:status,reviewer:canary+"-reviewer"}];
  });
  const g=structuredClone(parent.graph);
  data(g,"ap-reviewer").availableSeconds=1200;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  expect(artifact.card).toContain("USD");
  await ordinary(browser,artifact,async p=>{
    await expect(p.locator("#currency")).toContainText("USD");
    await expect(p.locator("#served")).toHaveText("8 / 10");
    await expect(p.locator("#held")).toHaveText(status==="unknown"?"2":"0");
    await expect(p.locator("#rejected")).toHaveText(status==="fail"?"2":"0");
    await expect(p.locator("#deferred")).toHaveText("0");
    await expect(p.locator("#revenue")).toHaveText("USD 8.00");
    // Revenue is 800 cents; charge (600*2200+480*3800)/3600 cents, rounding just once.
    await expect(p.locator("#contribution")).toHaveText(/^[−-]USD 0\.73$/);
    const stop=status==="fail"?"rejected":"held";
    await position(p,9,stop,stop);
  });
});

for(const [v,filing] of [[3,75],[4,83]] as const) test("V1 portable v"+v+": 76 to "+filing+"s changes the identity of completed work",async({page,browser})=>{
  const graph=await file(v===3?"ap-plan.graph":"ap-joint.graph");
  data(graph,"ap-approval").gates![0].state="pass";
  data(graph,"ap-signer").availableSeconds=120;
  if(v===4)data(graph,"ap-translator").availableSeconds=40;
  data(graph,"ap-file").activeSeconds=76;
  const parent=await openPlan(page,graph);
  const g=structuredClone(parent.graph);
  data(g,"ap-file").activeSeconds=filing;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  const displaced=filing===83;
  expect(artifact.card).toContain(displaced?"1 gained (#10), 1 lost (#9)":"1 gained (#10), 0 lost");
  expect(artifact.card.replace(/No winner is implied\./gi,"")).not.toMatch(/winner|\d+ minutes saved/i);
  await offline(browser,artifact,child,parent,async p=>{
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#served")).toHaveText(displaced?"9 / 10":"10 / 10");
    await position(p,9,"completed",displaced?"deferred":"completed");
    await position(p,10,"deferred","completed");
  });
});

test("V1 portable v2: unknown reviewer capacity is a range, never a ten-case loss",async({page,browser})=>{
  const parent=await parentV2(page,()=>{});
  const g=structuredClone(parent.graph);
  data(g,"ap-reviewer").availableSeconds=null;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  expect(artifact.card).not.toMatch(/\d+ gained|\d+ lost/);
  await ordinary(browser,artifact,async p=>{
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#served")).toHaveText(/^0[-–]10 \/ 10$/);
    await expect(p.locator("#unresolved")).toHaveText("10");
    await expect(p.locator("#completion-movement")).toHaveCount(0);
    await expect(p.locator("#revenue")).toHaveText("Unknown");
    await position(p,10,"deferred","capacity unknown");
  });
});

for(const promise of [5,null] as const) test("V1 C07: buyer max 3, seller promise 2 to "+promise+" keeps all labor but no receipts",async({page,browser})=>{
  const parent=await parentV2(page,g=>{
    data(g,"ap-reviewer").availableSeconds=1200;
    Object.assign(data(g,"ap-demand"),{buyerMaxDays:3,promisedDays:2,unitPriceCents:100});
  });
  const g=structuredClone(parent.graph);
  data(g,"ap-demand").promisedDays=promise;
  const child=await save(page,parent,g);
  const artifact=await archive(page,child,"matched");
  await ordinary(browser,artifact,async p=>{
    await expect(p.locator("#before")).toHaveText("10 / 10");
    await expect(p.locator("#served")).toHaveText("0 / 10");
    await expect(p.locator("#held")).toHaveText(promise===null?"10":"0");
    await expect(p.locator("#rejected")).toHaveText(promise===null?"0":"10");
    await expect(p.locator("#deferred")).toHaveText("0");
    await expect(p.locator("#revenue")).toHaveText("CAD 0.00");
    // 600 clerk + 1,200 reviewer seconds = (600*2200+1200*3800)/3600 cents.
    await expect(p.locator("#contribution")).toHaveText(/^[−-]CAD 16\.33$/);
    await position(p,10,"completed",promise===null?"held":"rejected");
  });
});
