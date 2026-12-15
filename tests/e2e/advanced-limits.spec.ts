import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { GraphPayload } from "../../web/src/domain/snapshot";
import { canary, data, openPlan } from "./advancedWalk";

test.use({viewport:{width:1440,height:900},reducedMotion:"reduce"});

async function graph(name:string):Promise<GraphPayload>{
  return JSON.parse(await readFile("fixtures/studio/"+name+".graph.json","utf8"));
}
const endpoint=(id:string)=>"/api/branches/"+id+"/plan-probes";
const pin=(engine:number,target:number,node_id:string,value_seconds:number,kind="capacity")=>({
  version:1,base_rev:0,engine_version:"routed-week/"+engine,target,
  axis:{node_id,kind,secondary_index:kind==="secondary"?0:null},value_seconds,
});
const counts=(arrived:number,completed:number,retryAttempts=0)=>({
  arrived,completed,retryAttempts,capacityUnknown:0,held:0,rejected:0,deferred:arrived-completed,
});
async function panel(page:Page) {
  const run=page.locator("#plan-limit-run");
  if(!await run.isVisible()) await page.locator("#plan-limits > summary").click();
  await expect(run).toBeEnabled();
  return page.locator("#plan-limit-report");
}
async function checked(page:Page,id:string,button:string) {
  const pending=page.waitForResponse(r=>r.request().method()==="POST"&&r.url().endsWith(endpoint(id)));
  await page.locator("#plan-limit-"+button).click();
  return pending;
}

test("pinning replays a single scalar on the real server; stale permission cannot resurrect the receipt",async({page})=>{
  const g=await graph("ap-joint");
  const branch=await openPlan(page,g);
  const id=branch.id,url=endpoint(id);
  const read=async()=> (await page.request.get("/api/branches/"+id)).json();
  const original=await read();
  const bp="/api/blueprints/"+original.blueprint_id;
  const source=await page.request.post(bp+"/sources",{data:{title:canary,text:canary,share_scope:"shareable"}});
  expect(source.ok()).toBe(true);
  const sourceId=(await source.json()).id;
  const report=await panel(page);
  await page.locator("#plan-limit-run").click();
  await expect(report).toHaveAttribute("data-proof","certified");
  for(const phrase of ["40 s","10/10","39 s","9/10","#10","390 s","19 s"]) await expect(report).toContainText(phrase);
  const body=pin(3,10,"ap-translator",40);
  for(const forged of [{proof:"certified",reason:canary},{after:counts(10,10)},{engine_version:"routed-week/1"}]) {
    const response=await page.request.post(url,{data:{...body,...forged}});
    expect(response.status()).toBe(422);
    expect(await response.text()).not.toContain(canary);
  }
  expect((await (await page.request.get(url+"?base_rev=0")).json()).pins).toEqual([]);
  const write=await checked(page,id,"pin");
  expect(write.status(),write.ok()?"":await write.text()).toBe(200);
  expect(write.request().postDataJSON()).toEqual(body);
  expect(write.headers()["cache-control"]).toBe("no-store");
  const saved=await write.json();
  expect(saved).toEqual({...body,branch_id:id,before:counts(10,9),after:counts(10,10),receipt:expect.stringMatching(/^[a-f0-9]{64}$/)});
  await expect(report).toContainText("Pinned");
  await page.locator("#plan-limit-pins").click();
  await expect(page.locator("#plan-limit-review")).toBeEnabled();
  await expect(page.locator(".plan-limit-history")).not.toContainText(/40 s|target 10/i);
  const check=await checked(page,id,"review");
  expect(check.status()).toBe(200);
  expect(check.request().postDataJSON()).toEqual({...body,expected_receipt:saved.receipt});
  expect(await check.json()).toEqual(saved);
  await expect(page.locator("#plan-limits")).toContainText("Verified");
  await expect(page.locator("#plan-limits")).not.toContainText(saved.receipt);
  const removed=await page.request.post(bp+"/withdrawals",{data:{
    subject_kind:"source",subject_id:sourceId,reason:"Synthetic permission withdrawn",actor:"Exercise owner",
  }});
  expect(removed.status()).toBe(201);
  const stale=await checked(page,id,"review");
  expect(stale.status()).toBe(409);
  // The browser rejects on HTTP status without reading a stale payload.
  // Inspect a repeat of the exact request at the API instead of waiting on
  // the rejected browser stream: it must also omit all saved quantities.
  const repeat=await page.request.post(url,{data:stale.request().postDataJSON()});
  expect(repeat.status()).toBe(409);
  const denial=await repeat.text();
  expect(denial).not.toContain(saved.receipt);
  expect(denial).not.toMatch(/value_seconds|before|after|LOCAL_ONLY/);
  await expect(page.locator(".plan-limit-history")).toContainText("Could not verify");
  await expect(page.locator("#plan-limits")).not.toContainText("Verified");
  await expect(page.locator(".plan-limit-history")).not.toContainText(/40 s|target 10/i);
  const oldList=await page.request.get(url+"?base_rev=0");
  expect(oldList.status()).toBe(409);
  expect(await oldList.text()).not.toContain(saved.receipt);
  expect(await read()).toEqual(original);
});

for(const version of [3,4]) test("bike v"+version+": bounded capacity and step replays stay off the legacy path",async({page})=>{
  const g=await graph(version===3?"bike-plan":"bike-joint");
  data(g,"bike-inspection").gates![0].state="pass";
  const branch=await openPlan(page,g),root="/api/branches/"+branch.id,url=endpoint(branch.id);
  const trials=version===3
    ? [pin(2,6,"bike-technician",1320),pin(2,6,"bike-technician",1319),
       pin(2,6,"bike-safety",60,"primary"),pin(2,6,"bike-safety",61,"primary")]
    : [pin(3,6,"bike-inspector",90),pin(3,6,"bike-inspector",89),
       pin(3,6,"bike-safety",20,"secondary"),pin(3,6,"bike-safety",21,"secondary")];
  const receipts=new Set<string>();
  for(const [i,body] of trials.entries()){
    const res=await page.request.post(url,{data:body});
    expect(res.status(),res.ok()?"":await res.text()).toBe(200);
    const answer=await res.json();
    expect(answer).toEqual({...body,branch_id:branch.id,receipt:expect.stringMatching(/^[a-f0-9]{64}$/),
      before:counts(6,5,version-3),after:counts(6,i%2?5:6,version-3)});
    expect(JSON.stringify(answer)).not.toMatch(/bike-Z|bike-A|Qualified service inspector/);
    receipts.add(answer.receipt);
    const altered=await page.request.post(url,{data:{...body,target:5,expected_receipt:answer.receipt}});
    expect(altered.status()).toBe(409);
  }
  expect(receipts.size).toBe(4);
  const legacy=await page.request.post(root+"/probes",{data:{version:1,base_rev:0,
    engine_version:"routed-week/1",library_version:"stress-library/3",result_digest:"c".repeat(16),
    faults:[{kind:"half_capacity",node_id:"bike-technician"}]}});
  expect(legacy.status()).toBe(422);
  expect((await legacy.json()).code).toBe("unsupported_plan_operation");
  expect((await page.request.get(root+"/probes?base_rev=0")).status()).toBe(422);
  const pins=await (await page.request.get(url+"?base_rev=0")).json();
  expect(pins.stale_count).toBe(0);
  expect(new Set(pins.pins.map((p:{receipt:string})=>p.receipt))).toEqual(receipts);
  expect(await (await page.request.get(root)).json()).toEqual(branch);
});

test("native workers are killed on edit and branch change before a delayed script can publish or pin",async({page})=>{
  // Delay delivery, never substitute worker output. Marks count actual termination.
  await page.addInitScript(()=>{
    window.Worker=class extends Worker {
      private readonly tracked:boolean;
      private ended=false;
      constructor(url:string|URL,opts?:WorkerOptions) {
        super(url,opts);
        this.tracked=opts?.name==="axiom-plan-limits";
        if(this.tracked) {
          performance.mark("limits:start");
          this.addEventListener("message",()=>performance.mark("limits:reply"));
        }
      }
      terminate(){
        if(this.tracked&&!this.ended)performance.mark("limits:stop");
        this.ended=true;
        super.terminate();
      }
    };
  });
  const marks=async()=>page.evaluate(()=>performance.getEntriesByType("mark").map(x=>x.name).filter(n=>n.startsWith("limits:")));
  const branch=await openPlan(page,await graph("ap-joint"));
  const pins:string[]=[];
  page.on("request",r=>{if(r.url().includes("/plan-probes")) pins.push(r.method());});
  const report=await panel(page);
  const pauses:(()=>void)[]=[];
  await page.route("**/planLimits.worker-*.js",async route=>{
    if(pauses.length<2) await new Promise<void>(resolve=>pauses.push(resolve));
    await route.continue();
  });
  try{
    await page.locator("#plan-limit-run").click();
    await expect.poll(()=>pauses.length).toBe(1);
    await page.locator("#joint-capacity").fill("39");
    await expect.poll(marks).toEqual(["limits:start","limits:stop"]);
    await expect(report).toHaveCount(0);
    pauses[0]();
    await page.locator("#plan-revert").click();
    await panel(page);
    await page.locator("#plan-limit-run").click();
    await expect.poll(()=>pauses.length).toBe(2);
    await page.locator("#branch-select").selectOption(branch.parent_id);
    await expect(page.locator("#branch-select")).toHaveValue(branch.parent_id);
    await expect.poll(marks).toEqual(["limits:start","limits:stop","limits:start","limits:stop"]);
    await expect(report).toHaveCount(0);
  }finally{for(const release of pauses) release();}
  await panel(page);
  await page.locator("#plan-limit-run").click();
  await expect(report).toHaveAttribute("data-proof","blocked");
  await expect(report).toContainText(/hold|held/i);
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  await expect(page.locator("#plan-limit-pin")).toHaveCount(0);
  await expect.poll(marks).toEqual(["limits:start","limits:stop","limits:start","limits:stop","limits:start","limits:reply","limits:stop"]);
  expect(pins).toEqual([]);
});

test("an adverse replay can exhaust an actual second check; it is not a pinnable override",async({page})=>{
  const g=await graph("ap-joint");
  data(g,"ap-signer").availableSeconds=180;
  data(g,"ap-translator").availableSeconds=60;
  data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
  const branch=await openPlan(page,g);
  const report=await panel(page);
  const calls:string[]=[];
  page.on("request",r=>{if(r.method()!=="GET") calls.push(r.url());});
  const fault=page.locator("#plan-limit-fault");
  const option=fault.locator("option").filter({hasText:/retry|second check|repeat check/i});
  await expect(option).toHaveCount(1);
  await fault.selectOption((await option.getAttribute("value"))!);
  await page.locator("#plan-limit-probe").click();
  await expect(report).toHaveAttribute("data-proof","setback");
  for(const term of ["#8","280 s","1 held","9/10"]) await expect(report).toContainText(term);
  await expect(report).toContainText(/exhaust/i);
  await expect(page.locator("#plan-limit-pin:enabled,#plan-limit-try:enabled")).toHaveCount(0);
  await expect(page.locator("#plan-summary")).toContainText("10 of 10 completed");
  expect(calls).toEqual([]);
  expect(await (await page.request.get("/api/branches/"+branch.id)).json()).toEqual(branch);
});

test("a partial target labels the observed reversal as tested points only",async({page})=>{
  const g=await graph("ap-plan");
  data(g,"ap-approval").gates![0].state="pass";
  data(g,"ap-reviewer").availableSeconds=329;
  data(g,"ap-signer").availableSeconds=120;
  const routes=["ee","ss","ss","ss","ss","ss","ss","ss","se","es"];
  for(const [k,id] of ["ap-split","ap-approval"].entries()){
    const d=data(g,id);
    d.order="observed";
    delete d.jointCounts;
    d.observedCases=routes.map((r,i)=>({id:"test-only-"+(99-i),route:r[k]==="s"?"standard":"exception"}));
  }
  await openPlan(page,g);
  const report=await panel(page);
  const axis=page.locator("#plan-limit-axis");
  const reviewer=axis.locator("option").filter({hasText:/reviewer.*capacity/i});
  await expect(reviewer).toHaveCount(1);
  await axis.selectOption((await reviewer.getAttribute("value"))!);
  await page.locator("#plan-limit-target").fill("5");
  await page.locator("#plan-limit-run").click();
  await expect(report).toHaveAttribute("data-proof","adjacent");
  for(const term of ["329 s","5/10","330 s","1/10"]) await expect(report).toContainText(term);
  await expect(report).toContainText(/non.?monoton/i);
  await expect(report).toContainText(/330 s: 1 gained.*5 lost/i);
  await expect(report).toContainText(/tested|sampled|replayed/i);
  await expect(report).not.toContainText(/test-only-|no solution|optimal (?:capacity|value)|minimum required/i);
  await expect(page.locator("#plan-limit-pin:enabled,#plan-limit-try:enabled")).toHaveCount(0);
});
