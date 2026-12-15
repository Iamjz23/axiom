/** V5. Independent, hand-computed service/charge checks. Browser timing is
 * functional only; the separate isolated performance gate owns R5 samples. */
import {expect, test, type Page, type Request} from "@playwright/test";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {studioTemplate} from "../../web/src/domain/studioTemplates";
import {data, openPlan} from "./advancedWalk";
import type {GraphPayload} from "../../web/src/domain/snapshot";

const graph = async (name="ap-joint"):Promise<GraphPayload> =>
  JSON.parse(await readFile("fixtures/studio/"+name+".graph.json","utf8"));
const cell=(page:Page,key:string)=>page.locator('[data-cell="'+key+'"]');
const result=(page:Page)=>page.locator("#study-result");
const notice=(page:Page)=>page.locator("#study-notice");

async function ap(page:Page){
  const payload=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const response=await page.request.post("/api/studio/import",{data:payload});
  expect(response.ok()).toBeTruthy();
  const {branch_id,blueprint}=await response.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  return {id:branch_id as string,project:blueprint.id as string};
}
async function ordinary(page:Page,kind="standardize"){
  await page.locator("#synthesize-ap-exception").press("Enter");
  if(kind!=="standardize") await page.locator('[data-ghost-kind="'+kind+'"]').click();
  await page.locator("#synthesis-adjust").press("Enter");
  await page.locator("#study-open").press("Enter");
}
async function advanced(page:Page,axis?:RegExp,fault?:string){
  await page.locator("#plan-limits > summary").press("Enter");
  if(axis){
    const select=page.locator("#plan-limit-axis");
    const option=select.locator("option").filter({hasText:axis});
    await expect(option).toHaveCount(1);
    await select.selectOption(await option.getAttribute("value") as string);
  }
  if(fault) await page.locator("#plan-limit-fault").selectOption(fault);
  await page.locator("#study-open").press("Enter");
}
async function values(page:Page,...list:number[]){
  for(const [i,v] of list.entries()) await page.locator("#study-axis-"+["value","alt","third"][i]).fill(String(v));
}
async function details(page:Page,cells:number){
  await page.locator("#study-run").click();
  await expect(result(page)).toBeVisible();
  await expect(result(page).locator("strong").first()).toBeFocused();
  await expect(page.locator("#study-next")).toBeInViewport({ratio:0.95});
  await expect(page.locator("[data-cell]")).toHaveCount(0);
  await expect(result(page)).toContainText(cells+" cells");
  await page.locator("#study-details").press("Enter");
  await expect(result(page).locator("[data-cell]")).toHaveCount(cells);
  await expect(page.locator("#study-details")).toBeFocused();
  await expect(result(page)).not.toContainText(/\b(?:certified|guaranteed|will save|cash saved)\b/i);
}
async function shot(page:Page,label:string){
  if(process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path:join(process.env.AXIOM_STUDIO_SCREENS,"v5-golden-"+label+".png"),animations:"disabled"});
}

// Do not retain private request bodies, graph text or storage values in the report.
async function watchLocal(page:Page,id:string){
  const read=async()=> (await page.request.get("/api/branches/"+id)).text();
  const storage=()=>page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]));
  const before=await read(),state=await storage();
  const operations:string[]=[];
  const origin=new URL(page.url()).origin;
  const record=(r:Request)=>{
    const url=new URL(r.url());
    if(url.origin!==origin || url.pathname.startsWith("/api/") || r.method()!=="GET")
      operations.push(r.method()+" "+url.pathname);
  };
  page.on("request",record);
  page.on("download",()=>operations.push("download"));
  return async()=>{
    expect(operations).toEqual([]);
    expect(await storage()===state).toBeTruthy();
    expect(await read()===before).toBeTruthy();
  };
}

test("C18 • a faster step can consume more time; same target, one second changes who fits",async({page})=>{
  const {id}=await ap(page);
  await ordinary(page);
  await expect(page.locator("#study-burden")).toHaveValue("reviewer");
  const local=await watchLocal(page,id);
  for(const [seconds,served,demand,occupied,left] of [[331,9,"1,142","811","329"],[330,10,"1,140","1,140","0"]] as const){
    await page.locator("#ghost-active_seconds").fill(String(seconds));
    await expect(result(page)).toHaveCount(0);
    if(seconds===331) await page.locator("#study-cut").check();
    await details(page,8);
    const control=cell(page,"original:control"), edited=cell(page,"original:standardize");
    await expect(control).toContainText("1,200 s demanded");
    await expect(control).toContainText("840 s used");
    await expect(control).toContainText("300 s left");
    await expect(control).toContainText("needs 360 s, 300 left, 0 s charged");
    await expect(edited).toContainText(served+"/10");
    await expect(edited).toContainText(demand+" s demanded");
    await expect(edited).toContainText(occupied+" s used");
    await expect(edited).toContainText(left+" s left of 1,140 s");
    if(seconds===331) await expect(edited).toContainText("needs 331 s, 329 left, 0 s charged");
    else await expect(edited).toContainText("1 gained (first #10)");
    await expect(cell(page,"cut:standardize")).toContainText("9/10");
    await expect(cell(page,"cut:standardize")).toContainText("1,083 s");
  }
  // Dismissing the *legacy* panel subsequently reopens its ordinary liability-history read.
  await local();
  await page.keyboard.press("Escape");
  await expect(result(page)).toHaveCount(0);
  await expect(page.locator("#synthesize-ap-exception")).toBeFocused();
});

test("C18/C20 • 20 direct cells, own stress controls, retained partial step, priority displacement and no inferred savings",async({page})=>{
  const {id}=await ap(page);
  await ordinary(page);
  const local=await watchLocal(page,id);
  for(const id of ["mix","cut","priority","full"]) await page.locator("#study-"+id).check();
  await expect(page.locator("#study-count")).toHaveValue("3");
  await details(page,20);
  for(const [key,n,work,used] of [
    ["mix:control",9,"1,500","1,140"],["mix:standardize",9,"1,230","960"],
    ["mix:prefill",9,"1,176","1,140"],["mix:assist",10,"1,029","1,029"],
    ["original:assist",10,"886","886"],["full:assist",10,"1,020","1,020"],
    ["full:standardize",10,"1,020","1,020"],["cut:standardize",10,"1,020","1,020"],
  ] as const){
    const c=cell(page,key);
    await expect(c).toContainText(n+"/10");
    await expect(c).toContainText(work+" s demanded");
    await expect(c).toContainText(used+" s used");
  }
  await expect(cell(page,"mix:prefill")).toContainText("276 s retained");
  await expect(cell(page,"mix:prefill")).toContainText("needs 36 s, 0 left, 0 s charged");
  await expect(cell(page,"mix:prefill")).toContainText("0 gained");
  await expect(cell(page,"mix:assist")).toContainText("1 gained (first #10)");
  await expect(cell(page,"priority:control")).toContainText(/1 gained.*#2.*1 lost.*#8/);
  await expect(cell(page,"original:assist")).toContainText("23 s check");
  await expect(cell(page,"full:assist")).toContainText("90 s check");
  await expect(result(page)).toContainText(/First break: 3 exceptions.*#10/);
  await page.locator("#study-cost").check();
  await page.locator("#study-run").click();
  await expect(result(page)).toHaveAttribute("data-verdict","unresolved");
  await expect(result(page)).toContainText(/unpriced|unverified/i);
  await expect(page.locator("#study-next")).toBeInViewport({ratio:0.95});
  await shot(page,"ap");
  await local();
});

test("C19 • check time rounds up, not to nearest; 33.33% and 33.34% have different service",async({page})=>{
  await ap(page);
  await ordinary(page,"assist");
  await page.locator("#study-mix").check();
  for(const [p,extra,work,n] of [["33.33",61,"1,143",9],["33.34",60,"1,140",10]] as const){
    await page.locator("#ghost-auto_pass_bps").fill(p);
    await details(page,8);
    const c=cell(page,"mix:assist");
    await expect(c).toContainText(work+" s demanded");
    await expect(c).toContainText(extra+" s check");
    await expect(c).toContainText(n+"/10");
    if(n===9) await expect(c).toContainText("needs 61 s, 58 left, 0 s charged");
    else await expect(c).toContainText("0 s left of 1,140 s");
  }
});

test("C22 • two independent capacities, one joint debit, no authority or export from the study",async({page})=>{
  const {id}=await openPlan(page,await graph());
  await advanced(page);
  await expect(page.locator("#study-burden")).toHaveValue("translator");
  const local=await watchLocal(page,id);
  await values(page,39,40);
  await details(page,3);
  const a=cell(page,"original:first"),b=cell(page,"original:second");
  await expect(a).toContainText("9/10");
  await expect(a).toContainText("First stop #10");
  await expect(a).toContainText("390 s retained");
  await expect(a).toContainText("needs 60 s, 60 left, 0 s charged");
  await expect(a).toContainText("needs 20 s, 19 left, 0 s charged");
  await expect(b).toContainText("10/10");
  await expect(b).toContainText("1 gained (first #10)");
  await expect(b).toContainText("First changed #10");
  await expect(b).toContainText("120 s used");
  await expect(b).toContainText("40 s used");
  await expect(result(page).getByRole("button",{name:/pin|save|share|export/i})).toHaveCount(0);
  await a.scrollIntoViewIfNeeded();
  await shot(page,"partners");
  await local();
});

test("C22 • unknown release authority is not a capacity shortage, regardless of service target",async({page})=>{
  await openPlan(page,await graph("ap-plan"));
  await advanced(page);
  await values(page,120);
  await page.locator("#study-target").fill("8");
  await details(page,2);
  for(const k of ["control","first"]){
    const c=cell(page,"original:"+k);
    await expect(c).toContainText("8/10");
    await expect(c).toContainText("2 held");
    await expect(c).toContainText("0 deferred");
    await expect(c).toContainText("First stop #8");
  }
  await expect(result(page)).toHaveAttribute("data-verdict","unresolved");
  await expect(result(page)).not.toContainText(/best on|not outperformed/i);
});

// Listen before the controller's callback, but keep the actual browser worker.
// A captured reply is delivered by hand after cancellation or branch return.
type Fault="ticker"|"fakeGain"|"splitDebit"|"hold"|"volume"|"pool"|"rollback"|"policy"|"clock"|"missing"|"duplicate"|"empty"|"crash"|"pass";
type Counts={sent:number;arrived:number;done:number;leak:boolean;sequence:number[]};
type Lane={mode:Fault;stats:Counts;release:()=>void};
type Observed=Window & {studyLane:Lane};
async function instrument(page:Page){
  await page.addInitScript(()=>{
    const lane:Lane={mode:"pass",stats:{sent:0,arrived:0,done:0,leak:false,sequence:[]},release:()=>{}};
    (window as Observed).studyLane=lane;
    const Real=window.Worker;
    window.Worker=class extends Real{
      study=false;
      constructor(url:string|URL,config?:WorkerOptions){
        super(url,config);
        this.study=config?.name==="axiom-option-study";
        if(!this.study) return;
        this.addEventListener("message",(event:MessageEvent)=>{
          lane.stats.arrived++;
          const data=event.data;
          switch(lane.mode){
            case "hold":{
              event.stopImmediatePropagation();
              const fn=this.onmessage;
              lane.release=()=>{fn?.call(this,event);lane.release=()=>{};};
              return;
            }
            case "crash": event.stopImmediatePropagation(); this.dispatchEvent(new ErrorEvent("error"));return;
            case "ticker": data.cells[1].pools[0].demandTicks="1e3";break;
            case "fakeGain": data.cells[1].gained=10;break;
            case "splitDebit": data.cells[0].firstStop.claims[0].chargedSeconds=1;break;
            case "policy": data.binding.policyGeneration+=":changed";break;
            case "clock": data.binding.sequence++;break;
            case "missing": data.cells.pop();data.complete=false;data.status="incomplete";data.missingCells=1;
              data.frontier=[];data.summaries=[];data.reason="missing_cells";break;
            case "duplicate": data.cells[1]=data.cells[0];break;
            case "empty": data.cells[1].pools=[];break;
            case "volume": data.cells[1].served=11;break;
            case "pool": data.cells[1].pools[0].usedTicks="-1";break;
            case "rollback": data.summaries[1].survived=-1;break;
          }
        },true);
      }
      postMessage(msg:any){
        if(this.study){
          lane.stats.sent++;
          lane.stats.leak ||= JSON.stringify(msg).includes("NEVER_FOR_STUDY");
          lane.stats.sequence.push(msg.request.binding.sequence);
        }
        super.postMessage(msg);
      }
      terminate(){
        if(this.study)lane.stats.done++;
        super.terminate();
      }
    };
  });
}
const stats=(p:Page)=>p.evaluate(()=>(window as Observed).studyLane.stats);
const mode=(p:Page,m:Fault)=>p.evaluate(v=>{(window as Observed).studyLane.mode=v;},m);
async function release(page:Page){
  await page.evaluate(()=>new Promise<void>(resolve=>{
    (window as Observed).studyLane.release();
    requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()));
  }));
}
async function hold(page:Page){
  const n=(await stats(page)).sent+1;
  await mode(page,"hold");
  await page.locator("#study-run").click();
  await expect.poll(async()=>(await stats(page)).arrived).toBe(n);
  await expect(result(page)).toHaveCount(0);
  await expect(page.locator("#study-cancel")).toHaveText("Cancel");
}

test("C25 • delayed valid response after cancel, visible→hidden and equal inputs on reopen cannot displace a fresh run",async({page})=>{
  await instrument(page);
  const {id}=await openPlan(page,await graph());
  await advanced(page);
  await values(page,40);
  const local=await watchLocal(page,id);
  for (const action of ["cancel","hide","close"]){
    await hold(page);
    if(action==="cancel") await page.locator("#study-cancel").click();
    if(action==="hide") await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{value:true,configurable:true});
      document.dispatchEvent(new Event("visibilitychange"));
      Reflect.deleteProperty(document,"hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    if(action==="close") {
      await page.locator("#study-open").press("Enter");
      await page.locator("#study-open").press("Enter");
      await values(page,40);
    }
    const count=(await stats(page)).sent;
    await expect.poll(async()=>(await stats(page)).done).toBe(count);
    await expect(result(page)).toHaveCount(0);
    await mode(page,"pass");
    await page.locator("#study-run").click();
    await expect(result(page)).toContainText("10/10");
    const report=await result(page).innerText();
    await release(page);
    expect(await result(page).innerText()).toBe(report);
    await expect(page.locator("#study-cancel")).toHaveText("Clear");
  }
  // A numerically different latest result makes stale replacement visible, too.
  await hold(page);
  await values(page,39);
  await mode(page,"pass");
  await page.locator("#study-run").click();
  await expect(result(page)).toContainText("39 s");
  await release(page);
  await expect(result(page)).not.toContainText("10/10");
  const s=await stats(page);
  expect(s.sent).toBe(8);
  expect(new Set(s.sequence).size).toBe(s.sent);
  expect(s.done).toBe(s.sent);
  await local();
});

test("C25 • an equal-valued sibling is still a different branch; returning to the first branch cannot resurrect a result",async({page})=>{
  await instrument(page);
  const g=await graph(),{id,rev}=await openPlan(page,g);
  const sibling="br_"+crypto.randomUUID().replaceAll("-","").slice(0,12);
  const r=await page.request.post("/api/branches/"+id+"/fork",{data:{
    base_rev:rev,child_id:sibling,name:"Same numerical inputs",graph:g}});
  expect(r.status(),r.ok()?"":await r.text()).toBe(201);
  await page.reload();
  const branches=page.locator("#branch-select");
  await branches.selectOption(id);
  await advanced(page);
  await values(page,40);
  await hold(page);
  await branches.selectOption(sibling);
  await expect(branches).toHaveValue(sibling);
  await expect.poll(async()=>(await stats(page)).done).toBe(1);
  await expect(result(page)).toHaveCount(0);
  await branches.selectOption(id);
  await expect(branches).toHaveValue(id);
  await expect(page.locator("#plan-return")).toBeEnabled();
  await release(page);
  await expect(result(page)).toHaveCount(0);
  await expect(page.locator("#joint-capacity")).toBeEditable();
  await expect(page.locator("#plan-limit-pin")).toHaveCount(0);
});

for(const corrupt of ["policy","clock","duplicate","volume","pool","empty","rollback","ticker","fakeGain","splitDebit","missing","crash"] as const){
  test("C25 • reject incomplete or inconsistent native worker response: "+corrupt,async({page})=>{
    await instrument(page);
    const {id}=await openPlan(page,await graph());
    await advanced(page);
    await values(page,40);
    const local=await watchLocal(page,id);
    const detail=corrupt==="splitDebit";
    if(detail){
      await page.locator("#study-run").click();
      await expect(result(page)).toContainText("10/10");
    }
    await mode(page,corrupt);
    await page.locator(detail?"#study-details":"#study-run").click();
    await expect.poll(async()=>(await stats(page)).done).toBe(detail?2:1);
    await expect(result(page)).toHaveCount(0,{timeout:1000});
    await expect(notice(page)).toContainText((corrupt==="missing"?"1":"2")+" cells missing");
    await expect(page.locator("#study-run")).toBeEnabled();
    await mode(page,"pass");
    await values(page,39);
    await page.locator("#study-run").click();
    await expect(result(page)).toContainText("39 s");
    await expect(page.locator("#joint-capacity")).toBeEditable();
    await local();
  });
}

test("C25 • legacy measured source cannot be sent to the option worker",async({page})=>{
  await instrument(page);
  const g=await graph();
  data(g,"ap-approval").gates![0].measured="source src_hidden · NEVER_FOR_STUDY";
  const saved=await openPlan(page,g);
  expect(data(saved.graph,"ap-approval").gates![0].measured).toContain("NEVER_FOR_STUDY");
  await advanced(page);
  await expect(notice(page)).toContainText("source-free");
  await expect(page.locator("#study-run")).toHaveCount(0);
  expect(await stats(page)).toMatchObject({sent:0,leak:false});
});

test("C25 • delayed empty logs do not establish permission before confirmation",async({page})=>{
  await instrument(page);
  let unblock!:()=>void,seen!:()=>void;
  const waiting=new Promise<void>(resolve=>{unblock=resolve;});
  const hit=new Promise<void>(resolve=>{seen=resolve;});
  await page.route("**/api/branches/*/logs",async route=>{
    const response=await route.fetch();
    seen();
    await waiting;
    await route.fulfill({response});
  });
  try{
    await ap(page);
    await hit;
    await ordinary(page);
    await expect(notice(page)).toContainText("source-free");
    await expect(page.locator("#study-run")).toHaveCount(0);
    expect((await stats(page)).sent).toBe(0);
  } finally {unblock();}
  await expect(page.locator("#study-run")).toBeEnabled();
  await page.locator("#study-run").click();
  await expect(result(page)).toContainText("270 s");
  expect((await stats(page)).sent).toBe(1);
});

test("C22 • simultaneous retry threshold and retained attempt when verification fails",async({page})=>{
  const g=await graph();
  data(g,"ap-translator").availableSeconds=60;
  data(g,"ap-signer").availableSeconds=180;
  data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
  const {id}=await openPlan(page,g);
  await advanced(page,undefined,"retry-0");
  const local=await watchLocal(page,id);
  await values(page,59);
  await page.locator("#study-setback").check();
  await details(page,4);
  const base=cell(page,"original:control"),reduced=cell(page,"original:first"),failed=cell(page,"setback:control");
  await expect(base).toContainText("10/10");
  await expect(base).toContainText("180 s used");
  await expect(reduced).toContainText("9/10");
  await expect(reduced).toContainText("needs 20 s, 19 left, 0 s charged");
  await expect(reduced).toContainText("First changed #10");
  await expect(failed).toContainText("1 held");
  await expect(failed).toContainText("First stop #8");
  await expect(failed).toContainText("180 s used");
  await expect(failed).toContainText("60 s used");
  await expect(result(page)).toHaveAttribute("data-verdict","unresolved");
  await local();
});

test("C25 • one candidate can miss an otherwise reachable retry; a partial table is not a shortlist",async({page})=>{
  const g=await graph();
  data(g,"ap-translator").availableSeconds=60;
  data(g,"ap-signer").availableSeconds=180;
  data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
  await openPlan(page,g);
  await advanced(page,undefined,"retry-0");
  await values(page,20);
  await page.locator("#study-setback").check();
  await page.locator("#study-run").click();
  await expect(notice(page)).toContainText(/1 cells? missing/);
  await expect(notice(page)).toContainText(/not reached/);
  await expect(result(page)).toHaveCount(0);
});

test("C18 • 5 percent cut floors each option's retained seconds; only the candidate crosses",async({page})=>{
  // 8×60 + 2×302 = 1084 needed. A cut on 1141 leaves 1083, on 1142 it leaves 1084.
  const g=await graph("ap-plan");
  data(g,"ap-approval").gates![0].state="pass";
  data(g,"ap-signer").availableSeconds=120;
  data(g,"ap-reviewer").availableSeconds=1141;
  data(g,"ap-exception").activeSeconds=302;
  await openPlan(page,g);
  await advanced(page,/Reviewer capacity/i);
  await values(page,1142);
  await page.locator("#study-cut").check();
  await details(page,4);
  const old=cell(page,"cut:control"),next=cell(page,"cut:first");
  await expect(old).toContainText(/1,?141 s.*95%.*1,?083 s.*rounded down/);
  await expect(next).toContainText(/1,?142 s.*95%.*1,?084 s.*rounded down/);
  await expect(old).toContainText("9/10");
  await expect(old).toContainText("needs 302 s, 301 left, 0 s charged");
  await expect(next).toContainText("10/10");
  await expect(result(page)).toHaveAttribute("data-verdict","unresolved");
});

test("C25 • refresh after a private record appeared invalidates a delayed source-free result, even at the same revision",async({page})=>{
  await instrument(page);
  const g=await graph(),{id,parent_id,rev}=await openPlan(page,g);
  await advanced(page);
  await values(page,40);
  await hold(page);
  const branch=await (await page.request.get("/api/branches/"+id)).json();
  const response=await page.request.post("/api/blueprints/"+branch.blueprint_id+"/sources",{data:{
    title:"Synthetic late note",text:"NEVER_FOR_STUDY",share_scope:"private"}});
  expect(response.ok(),response.ok()?"":await response.text()).toBeTruthy();
  // No polling by the study. A normal branch read is the permission refresh.
  const select=page.locator("#branch-select");
  await select.selectOption(parent_id);
  await expect(select).toHaveValue(parent_id);
  await select.selectOption(id);
  await expect(select).toHaveValue(id);
  expect((await (await page.request.get("/api/branches/"+id)).json()).rev).toBe(rev);
  await advanced(page);
  await expect(notice(page)).toContainText("source-free");
  await release(page);
  await expect(page.locator("#study-run")).toHaveCount(0);
  await expect(result(page)).toHaveCount(0);
  expect(await stats(page)).toMatchObject({sent:1,done:1,leak:false});
  await expect(page.locator("#joint-capacity")).toBeEditable();
});

test("C25 • service with explicitly missing setup time keeps honest unknowns, not a broken worker or synthetic IDs",async({page})=>{
  await instrument(page);
  const payload=studioTemplate({template:"service",lens:"owner_pl",prompt:""});
  const first=data(payload.graph,"check");
  first.setupSeconds=null;
  first.provenance={...first.provenance,setupSeconds:"unknown"};
  payload.confidence.check.setupSeconds={kind:"missing"};
  const saved=await page.request.post("/api/studio/import",{data:payload});
  expect(saved.ok(),saved.ok()?"":await saved.text()).toBeTruthy();
  const {branch_id}=await saved.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await page.locator("#synthesize-finish").press("Enter");
  await page.locator("#synthesis-adjust").press("Enter");
  await page.locator("#ghost-active_seconds").fill("659");
  await page.locator("#study-open").press("Enter");
  const local=await watchLocal(page,branch_id);
  await details(page,4);
  await expect(result(page)).toHaveAttribute("data-verdict","unresolved");
  await expect(cell(page,"original:standardize")).toContainText(/unknown demanded/i);
  await expect(cell(page,"original:standardize")).not.toContainText(/#[0-9]|0 s demanded|first stop/i);
  await expect(result(page)).toContainText(/unknown demand/i);
  expect((await stats(page)).sent).toBe(2);
  await local();
});
