import {test,expect,type Page} from "@playwright/test";
import {readFile} from "node:fs/promises";
test.use({viewport:{width:1280,height:799},reducedMotion:"reduce"});

const line="15:58 | Desk | Q47/R2 uploaded \u{1F9FE}";
test("private inspection uses only the selected occurrence and clears on a layer switch",async({page})=>{
  const calls:string[]=[];
  page.on("request",req=>{if(req.url().endsWith("/inspect-decision")) calls.push(req.postData()!);});
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#lens-role_mastery").click();
  await page.locator("#studio-prompt").fill([line,line,"16:02 | Buyer | Q47/R2 receipt SECRET"].join("\n"));
  const created=page.waitForResponse(r=>r.url().endsWith("/api/case-intake"));
  await page.locator("#case-save").click();
  const record=await (await created).json();
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  await page.locator("#case-clock").check();
  for(const [i,role] of ["submitted","receipt"].entries()){
    const row=page.locator(".case-line").nth(i+1);
    await row.locator(".line-details").click();
    await row.locator("select").selectOption(role);
  }
  await page.locator("#case-save-links").click();
  await page.locator("#case-review-open").click();
  await page.locator("#review-as-of").fill("16:00");
  await page.locator("#review-known-submitted").fill("15:58");
  await page.locator("#review-known-receipt").fill("16:02");
  await page.locator("#review-save-window").click();
  await expect(page.locator("#inspection-run")).toBeDisabled();
  await expect(page.locator("#inspection-range-receipt")).toHaveCount(0);
  await page.locator("#inspection-question").selectOption("timing");
  await page.locator("#inspection-range-submitted").check();
  expect(calls).toEqual([]);
  await page.locator("#inspection-run").click();
  await expect(page.locator("#inspection-result")).toContainText("external receipt");
  expect(calls).toHaveLength(2);
  await page.locator("#inspection-ref-0").click();
  await expect(page.locator("#inspection-quote")).toContainText("Line 2");
  await expect(page.locator("#inspection-quote")).toContainText(line);
  expect(calls).toHaveLength(3);
  expect(calls.join("")).not.toMatch(/SECRET|uploaded|Q47/);
  await expect(page.locator("#case-review")).not.toContainText("SECRET");
  await page.locator("#review-retrospective").click();
  await expect(page.locator("#inspection-range-receipt")).toBeVisible();
  await expect(page.locator("#inspection-result")).toHaveCount(0);
  await page.locator("#inspection-question").selectOption("identity");
  await page.locator("#inspection-range-receipt").check();
  await page.locator("#inspection-run").click();
  await expect(page.locator("#inspection-result")).toBeVisible();
  await expect(page.locator("#case-review")).toContainText("SECRET");
  expect((await page.request.post("/api/blueprints/"+record.blueprint.id+"/withdrawals",{
    data:{subject_kind:"source",subject_id:record.source_id,actor:"Test",reason:"Stop access"}})).ok()).toBeTruthy();
  await page.locator("#inspection-ref-0").click();
  await expect(page.locator("#review-blocked")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("SECRET");
  await expect(page.locator("#case-board")).toBeDisabled();
  await expect(page.locator("#case-review,#board,#inspector,#inspection-result,#inspection-quote,[data-review]")).toHaveCount(0);
});

for (const denied of [false,true]) test("attached inspection isolates model evidence: denied="+denied,async({page})=>{
  await page.addInitScript(()=>{
    const log:boolean[]=[];
    Object.assign(window,{modelMessages:log});
    const original=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(message:unknown,...args:unknown[]){
      if ((message as {task?:{type:string}})?.task?.type==="breakpoints")
        log.push(JSON.stringify(message).includes("DENIED_HINT"));
      return Reflect.apply(original,this,[message,...args]);
    };
  });
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const {branch_id,rev} = await (await page.request.post("/api/studio/import",{data})).json();
  const path = "/api/branches/"+branch_id;
  const read = async()=> (await page.request.get(path)).text();
  const {graph,blueprint_id} = JSON.parse(await read());
  const passages=["Six minutes on average.","One exception took seven minutes."];
  if (denied) passages.push("DENIED_HINT not for local modeling.");
  for(const [i,quote] of passages.entries()){
    const source=await (await page.request.post("/api/blueprints/"+blueprint_id+"/sources",{
      data:{title:"Record "+i,text:quote,share_scope:i===2?"private":"shareable"}})).json();
    const key="claim-"+i;
    graph.nodes.push({id:key,type:"card",position:{x:500+i*600,y:500},
      data:{family:"evidence",title:key,sourceId:source.id,sourceStart:0,sourceEnd:quote.length,
        sourceSha256:source.sha256,quote,reviewer:"Test reviewer",review:i?"contradicted":"supported",
        subject:"Review",period:"Week 1",units:"seconds",eligibility:"Exceptions",direction:"Under six minutes"}});
    graph.edges.push({id:"link-"+i,source:key,target:"ap-exception",relation:"attaches_evidence",
      sourceHandle:"evidence_out",targetHandle:"evidence_in"});
  }
  expect((await page.request.put(path,{data:{base_rev:rev,graph}})).ok()).toBeTruthy();
  const before=await read();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await page.locator('[data-id="ap-exception"] article').press("Enter");
  await page.locator("#claim-choice").selectOption("1");
  await page.locator("#claim-run").click();
  await expect(page.locator("#claim-finding")).toHaveAttribute("data-finding","counterevidence");
  await expect(page.locator("#inspection-question")).toHaveValue("");
  await page.locator("#inspection-question").selectOption("cause");
  await page.locator("#inspection-run").click();
  await expect(page.locator("#inspection-result")).toContainText("conflict");
  expect(await page.evaluate(()=>(window as unknown as {modelMessages:boolean[]}).modelMessages)).toEqual(denied?[]:[false]);
  await page.locator("#inspection-ref-0").click();
  await expect(page.locator("#inspection-quote")).toContainText("minutes");
  if(denied) {
    const source=graph.nodes.find((node:{id:string})=>node.id==="claim-0").data.sourceId;
    expect((await page.request.post("/api/blueprints/"+blueprint_id+"/withdrawals",{
      data:{subject_kind:"source",subject_id:source,actor:"Test",reason:"Stop access"}})).ok()).toBeTruthy();
    await page.locator("#inspection-ref-0").click();
    await expect(page.locator("#claim-finding")).toHaveCount(0);
    await expect(page.locator("#claim-check [role=alert]")).toContainText("unavailable");
  } else await page.locator("#claim-choice").selectOption("2");
  await expect(page.locator("#inspection-result")).toHaveCount(0);
  expect(await read()).toBe(before);
});
