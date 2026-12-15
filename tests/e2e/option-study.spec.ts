import {expect,test,type Page} from "@playwright/test";
import {readFile} from "node:fs/promises";
import {openPlan} from "./advancedWalk";
test.use({viewport:{width:1440,height:900},reducedMotion:"reduce"});

async function example(page:Page) {
  const data=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const record=await page.request.post("/api/studio/import",{data});
  expect(record.ok()).toBeTruthy();
  return (await record.json()).branch_id as string;
}
async function adjust(page:Page,branch:string){
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  await page.locator("#synthesize-ap-exception").click();
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-active_seconds").fill("330");
  await page.locator("#study-open").click();
}
test("two edited drafts face one explicit workload without a write or a pin",async({page})=>{
  const branch=await example(page);
  await adjust(page,branch);
  const requests:string[]=[];
  page.on("request",req=>{if(req.url().includes("/api/")) requests.push(req.url());});
  await page.locator("#study-mix").check();
  await page.locator("#study-count").fill("3");
  await page.locator("#study-run").click();
  const result=page.locator("#study-result");
  await expect(result).toContainText("10/10");
  await expect(result).toContainText("330 s");
  await page.locator("#study-details").click();
  await expect(page.locator("[data-cell='original:standardize']")).toContainText("1,140");
  await expect(page.locator("[data-cell='mix:standardize']")).toContainText("9/10");
  await page.locator("#ghost-active_seconds").fill("331");
  await expect(result).toHaveCount(0);
  await page.locator("#study-run").click();
  await expect(result).toContainText("331 s");
  await expect(result).not.toContainText("330 s");
  expect(requests).toEqual([]);
});
test("joint plan compares two independent scalar settings and shows the displaced attempt",async({page})=>{
  const graph=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  await openPlan(page,graph);
  await page.locator("#plan-limits > summary").click();
  await page.locator("#study-open").click();
  await page.locator("#study-axis-value").fill("39");
  await page.locator("#study-axis-alt").fill("40");
  await page.locator("#study-run").click();
  await expect(page.locator("#study-result")).toContainText("39 s");
  await page.locator("#study-details").click();
  const miss=page.locator("[data-cell='original:first']");
  await expect(miss).toContainText("9/10");
  await expect(miss).toContainText("390 s");
  await expect(page.locator("[data-cell='original:second']")).toContainText("10/10");
  await page.locator("#plan-limits > summary").click();
  await expect(page.locator("#study-result")).toHaveCount(0);
});

async function observe(page:Page){
  await page.addInitScript(()=>{
    let sequence=0;
    window.Worker=class extends Worker {
      tracked:boolean;
      constructor(url:string|URL,options?:WorkerOptions){
        super(url,options);
        this.tracked=options?.name==="axiom-option-study";
        if(!this.tracked) return;
        const n=++sequence;
        performance.mark("study-start");
        this.addEventListener("message",e=>{
          if(n===1){
            e.stopImmediatePropagation();
            const release=()=>this.onmessage?.(new MessageEvent("message",{data:e.data}));
            window.addEventListener("return-first",release,{once:true});
            performance.mark("study-held");
          } else if(n===3){
            e.stopImmediatePropagation();
            this.dispatchEvent(new ErrorEvent("error"));
          }
        });
      }
      terminate(){if(this.tracked)performance.mark("study-stop");super.terminate();}
    };
  });
}
const marks=(page:Page,id:string)=>page.evaluate(key=>performance.getEntriesByName("study-"+key).length,id);

test("older native reply after newer edit, worker crash, retry and close",async({page})=>{
  await observe(page);
  await adjust(page,await example(page));
  const run=page.locator("#study-run"),answer=page.locator("#study-result");
  await run.click();
  await expect.poll(()=>marks(page,"held")).toBe(1);
  await page.locator("#ghost-active_seconds").fill("331");
  await expect.poll(()=>marks(page,"stop")).toBe(1);
  await run.click();
  await expect(answer).toContainText("331 s");
  const fresh=await answer.innerText();
  await page.evaluate(()=>window.dispatchEvent(new Event("return-first")));
  expect(await answer.innerText()).toBe(fresh);
  await run.click();
  await expect(page.locator("#study-notice")).toContainText("No verdict");
  await expect(answer).toHaveCount(0);
  await page.locator("#ghost-active_seconds").fill("328");
  await run.click();
  await expect(answer).toContainText("328 s");
  await page.locator("#study-open").click();
  await expect(answer).toHaveCount(0);
  await page.locator("#synthesis-close").click();
  await expect(page.locator("#branch-select")).toBeEnabled();
});
test("switching branch while held kills the active job and leaves plan controls editable",async({page})=>{
  await observe(page);
  const graph=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  const current=await openPlan(page,graph);
  await page.locator("#plan-limits > summary").click();
  await page.locator("#study-open").click();
  await page.locator("#study-axis-value").fill("40");
  await page.locator("#study-run").click();
  await expect.poll(()=>marks(page,"held")).toBe(1);
  await page.locator("#branch-select").selectOption(current.parent_id);
  await expect(page.locator("#branch-select")).toHaveValue(current.parent_id);
  await expect.poll(()=>marks(page,"stop")).toBe(1);
  await page.evaluate(()=>window.dispatchEvent(new Event("return-first")));
  await expect(page.locator("#study-result,#study-notice")).toHaveCount(0);
  await expect(page.locator("#plan-export")).toBeEnabled();
});
test("bootstrap [] is not clearance and the completed metadata read catches a new source",async({page})=>{
  await observe(page);
  const branch=await example(page);
  const {blueprint_id}=await (await page.request.get("/api/branches/"+branch)).json();
  let resume!:()=>void;
  const delay=new Promise<void>(ok=>{resume=ok;});
  let held=false;
  await page.route("**/api/branches/*/logs",async route=>{held=true;await delay;await route.continue();});
  try {
    await adjust(page,branch);
    await expect.poll(()=>held).toBe(true);
    await expect(page.locator("#study-notice")).toContainText("source-free");
    await expect(page.locator("#study-run")).toHaveCount(0);
    expect((await page.request.post("/api/blueprints/"+blueprint_id+"/sources",{
      data:{title:"LOCAL_TEST",text:"LOCAL_ONLY_EVIDENCE",share_scope:"private"}})).ok()).toBeTruthy();
    const response=page.waitForResponse(r=>r.url().endsWith("/api/blueprints/"+blueprint_id));
    resume();
    await response;
    await page.locator("#study-open").click();
    await page.locator("#study-open").click();
    await expect(page.locator("#study-notice")).toContainText("source-free");
    await expect(page.locator("#study-run")).toHaveCount(0);
    expect(await marks(page,"start")).toBe(0);
  } finally {resume();}
});

test("a full manual check is not the occupied review cost under the assist assumption",async({page})=>{
  await adjust(page,await example(page));
  await page.locator("#study-full").check();
  await page.locator("#study-run").click();
  await expect(page.locator("#study-result")).toContainText("23 s check");
  await page.locator("#study-details").click();
  await expect(page.locator("[data-cell='original:assist']")).toContainText("23 s check");
  await expect(page.locator("[data-cell='full:assist']")).toContainText("90 s check");
});
test("unknown translator capacity cannot prove unused signer time",async({page})=>{
  const graph=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  graph.nodes.find((n:{id:string})=>n.id==="ap-translator").data.availableSeconds=null;
  await openPlan(page,graph);
  await page.locator("#plan-limits > summary").click();
  await page.locator("#plan-limit-axis").selectOption("1");
  await page.locator("#study-open").click();
  await page.locator("#study-axis-value").fill("121");
  await page.locator("#study-run").click();
  await page.locator("#study-details").click();
  const control=page.locator("[data-cell='original:control']");
  await expect(control).toContainText("remaining unknown");
  await expect(control).not.toContainText("120 s left");
});

test("displacement comes from the full check, not the skipped-check rate",async({page})=>{
  const branch=await example(page);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="assist"]').click();
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-active_seconds").fill("180");
  await page.locator("#ghost-review_seconds").fill("550");
  await page.locator("#study-open").click();
  await page.locator("#study-full").check();
  await page.locator("#study-cost").check();
  await page.locator("#study-run").press("Enter");
  await expect(page.locator("#study-result > strong")).toContainText("138 s check");
  await expect(page.locator("#study-result .study-warning").first()).toContainText("550 s check");
  await expect(page.locator("#study-result")).toContainText("loses case #9 under Full review");
  await expect(page.locator("#study-result")).toContainText("Met service target");
  await expect(page.locator("#study-result > strong")).toBeFocused();
  await expect(page.locator("#study-next")).toBeInViewport();
  await page.locator("#study-details").press("Enter");
  await expect(page.locator("[data-cell='full:assist']")).toContainText("550 s check");
  await expect(page.locator("#study-details")).toBeFocused();
});
