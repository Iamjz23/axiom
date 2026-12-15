import {expect, test, type Page, type Response} from "@playwright/test";
import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";

// Independent synthetic user journeys. No provider, real records, study keys
// or claim that the UI proves a person's proficiency.
test.use({viewport:{width:1440,height:906},reducedMotion:"reduce"});
const key=()=>randomUUID().replaceAll("-","");
const route="/inspect-decision";
const panel="#local-inspection", question="#inspection-question", result="#inspection-result";
const privateLine="15:56 | Desk | Q47/R2 approval entered. EXACT_FORENSIC";
const receiptLine="16:02 | Portal | Q47/R2 receipt. LATE_ACK";
const deadline="Buyer | Q47/R2 portal cutoff 16:00 inclusive.";
const submitted="15:58 | Desk | Q47/R2 upload began.";
const filler="Do not expose adjacent notes. NEIGHBOUR_ONLY";
const privateTerms={actor:"Synthetic custodian",reason:"Synthetic scope check"};
function anchor(text:string,line:string) {
  const at=text.lastIndexOf(line);
  if(at<0) throw Error("Missing synthetic witness");
  const start=Array.from(text.slice(0,at)).length;
  return {start,end:start+Array.from(line).length,revision:"R2"};
}
function evidenceText(approval=privateLine,limit=deadline){
  return ["📄 Décision 🧾",approval,...Array(40).fill("Unrelated row"),"",filler,approval,filler,
    submitted,receiptLine,limit].join("\r\n");
}
async function seed(page:Page,approval=privateLine,limit=deadline) {
  const text=evidenceText(approval,limit);
  const created=await page.request.post("/api/case-intake",{data:{command_id:key(),text,title:"Ops desk"}});
  expect(created.status()).toBe(201);
  const row=await created.json();
  const path="/api/branches/"+row.branch_id,url=path+"/case-receipt";
  const receipt=await(await page.request.get(url+"?base_rev=0")).json();
  const picks={approval:anchor(text,approval),submitted:anchor(text,submitted),receipt:anchor(text,receiptLine),deadline:anchor(text,limit)};
  const data={version:1,base_rev:0,source_id:row.source_id,source_sha256:row.source_sha256,
    expected_receipt:receipt.receipt,choices:{record:"Q47",revision:"R2",clock:"same_day",
      picks,cutoff:"16:00",inclusive:true,terms:null}};
  const save=await page.request.put(url,{data});
  expect(save.status()).toBe(200);
  const mapping=await save.json();
  const times={approval:"16:05",submitted:"15:58",receipt:"16:03",deadline:"09:00"};
  const review=await page.request.post(path+"/case-reviews",{data:{version:1,base_rev:0,command_id:key(),
    mapping_receipt:mapping.receipt,expected_parent:null,kind:"window",
    body:{as_of:"16:00",slots:Object.fromEntries(Object.entries(times).map(([k,known_at])=>
      [k,{basis:"same_day_minute",known_at}]))}}});
  expect(review.ok()).toBe(true);
  const history=await review.json();
  const check={version:1,kind:"private_case",base_rev:0,blueprint_id:row.blueprint.id,target_id:row.target_id,
    review_receipt:history.receipt,mapping_receipt:mapping.receipt,confirm_local:true,question_code:"authority",
    selected_slots:["approval"],layer:"retrospective",prior:null};
  return {row,path,url,data,picks,history,mapping,check};
}
type Seed=Awaited<ReturnType<typeof seed>>;
async function enter(page:Page,s:Seed,retro=false){
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(s.row.branch_id);
  await page.locator("#case-review-open").press("Enter");
  await page.locator(retro?"#review-retrospective":"#review-as-known").press("Enter");
  await expect(page.locator(panel)).toBeVisible();
}
async function capture(page:Page,name:string){
  if(process.env.AXIOM_STUDIO_SCREENS)
    await page.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,name+".png"),animations:"disabled"});
}
function guard(page:Page) {
  const unexpected:string[]=[], inspections:string[]=[];
  const watch=/EXACT_FORENSIC|LATE_ACK|NEIGHBOUR_ONLY|AP_H8_|DO_NOT_SCORE|PRIVATE_CANARY/;
  const origin=new URL(page.url()).origin;
  page.on("request",r=>{
    const target=new URL(r.url());
    if(target.pathname.endsWith(route)) inspections.push(r.method());
    const unsafe=target.origin!==origin || r.method()!=="GET" && !/\/(?:inspect-decision|evidence-check)$/.test(target.pathname);
    if(unsafe || watch.test(decodeURIComponent(r.url())) || watch.test(r.postData()??""))
      unexpected.push(r.method()+" "+target.pathname);
  });
  page.on("console",e=>{if(watch.test(e.text()))unexpected.push("console");});
  page.on("pageerror",e=>{if(watch.test(e.message))unexpected.push("pageerror");});
  return {inspections,verify:async()=>{
    expect(unexpected).toEqual([]);
    expect(await page.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))).not.toMatch(watch);
  }};
}
function prior(r:{inspection_receipt:string;expires_at:string}){
  return {inspection_receipt:r.inspection_receipt,expires_at:r.expires_at};
}
async function choose(page:Page,code:string,roles:string[]=[]) {
  await page.locator(question).selectOption(code);
  for(const role of roles) await page.locator("#inspection-range-"+role).check();
}
async function run(page:Page) {
  const first=page.waitForResponse(r=>r.url().endsWith(route));
  await page.locator("#inspection-run").press("Enter");
  const response:Response=await first;
  expect(response.status()).toBe(200);
  expect(response.headers()["cache-control"]).toContain("no-store");
  const wire=await response.json();
  expect(JSON.stringify(wire)).not.toMatch(/EXACT_FORENSIC|LATE_ACK|AP_H8_|PRIVATE_CANARY|NEIGHBOUR_ONLY/);
  await expect(page.locator(result)).toBeVisible();
  const blocks=await page.locator(result+" p").allTextContents();
  const steps=blocks.filter(x=>/^If (yes|no):/.test(x)).map(x=>x.split(":").slice(1).join(":").trim());
  expect(new Set(steps).size).toBe(2);
  return wire;
}
async function refuse(page:Page,path:string,data:object,code=409){
  const response=await page.request.post(path+route,{data});
  expect(response.status()).toBe(code);
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(await response.text()).not.toMatch(/EXACT_FORENSIC|LATE_ACK|PRIVATE_CANARY|NEIGHBOUR_ONLY|16:05|Q47|[0-9a-f]{32}/);
}

test("C11 original CRLF and two identical rows: the second anchor survives, not the first or its neighbours",async({page})=>{
  const s=await seed(page);
  await enter(page,s);
  const watch=guard(page);
  await expect(page.locator(question)).toHaveValue("");
  await expect(page.locator("#inspection-run")).toBeDisabled();
  await expect(page.locator("#inspection-range-approval,#inspection-range-receipt")).toHaveCount(0);
  await expect(page.locator("#case-review")).not.toContainText(/EXACT_FORENSIC|LATE_ACK|NEIGHBOUR_ONLY/);
  await choose(page,"timing",["submitted"]);
  await page.locator("#inspection-cancel").press("Enter");
  await expect(page.locator(question)).toHaveValue("");
  expect(watch.inspections).toHaveLength(0);
  await choose(page,"timing",["submitted","deadline"]);
  const a=await run(page);
  expect(a.refs.map((v:{role:string})=>v.role)).toEqual(["submitted","deadline"]);
  await expect(page.locator(result)).toContainText(/external receipt/i);
  await expect(page.locator(result)).not.toContainText(/16:02|16:05|LATE_ACK|EXACT_FORENSIC/);
  await page.locator("#review-retrospective").press("Enter");
  await expect(page.locator("#inspection-range-approval")).toBeVisible();
  await expect(page.locator(result)).toHaveCount(0);
  await choose(page,"authority",["approval"]);
  const b=await run(page);
  expect(b.refs).toEqual([expect.objectContaining({role:"approval",start:s.picks.approval.start,
    end:s.picks.approval.end,source_id:s.row.source_id,sha256:s.row.source_sha256})]);
  await expect(page.locator(result)).toContainText(/Authority unresolved.*process owner/i);
  await expect(page.locator(result)).toContainText(/operation.*delegat|delegat.*operation/i);
  await page.locator("#inspection-ref-0").press("Enter");
  const quote=page.locator("#inspection-quote");
  await expect(quote).toContainText("Line 45");
  await expect(quote).toContainText(privateLine);
  await expect(quote).not.toContainText(/LATE_ACK|NEIGHBOUR_ONLY/);
  await capture(page,"v4-owner");
  await page.locator("#review-as-known").press("Enter");
  await expect(page.locator("#inspection-range-submitted")).toBeVisible();
  await expect(page.locator(result+",#inspection-quote,#inspection-range-approval")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/EXACT_FORENSIC|LATE_ACK/);
  await watch.verify();
  const after=await page.request.get(s.path+"/case-reviews?base_rev=0&mapping_receipt="+s.mapping.receipt);
  expect((await after.json()).receipt).toBe(s.history.receipt);
});

test("V4 evidence actually changes the question: missing → upload only → matching external record; no automatic check",async({page})=>{
  const s=await seed(page);
  await enter(page,s,true);
  const watch=guard(page);
  await choose(page,"timing");
  expect(watch.inspections).toHaveLength(0);
  const none=await run(page);
  expect(none.refs).toEqual([]);
  expect(none.evidence_status).toBe("missing");
  await page.locator("#inspection-range-submitted").check();
  await expect(page.locator(result)).toHaveCount(0);
  const partial=await run(page);
  await expect(page.locator(result)).toContainText(/upload alone/i);
  await page.locator("#inspection-range-receipt").check();
  await page.locator("#inspection-range-deadline").check();
  await expect(page.locator("#inspection-range-approval")).toBeDisabled();
  const complete=await run(page);
  expect(new Set([none.check,partial.check,complete.check]).size).toBe(3);
  await expect(page.locator(result)).toContainText(/same record.*revision/i);
  await expect(page.locator(result)).not.toContainText(/won|approved for payment|saved money|completed sale/i);
  await page.locator("#inspection-cancel").press("Enter");
  await expect(page.locator(result)).toHaveCount(0);
  await watch.verify();
});

for(const [title,line] of [
  ["wrong sibling","15:56 | Desk | Q48/R2 approved. PRIVATE_CANARY"],
  ["wrong revision","15:56 | Desk | Q47/R1 approved. PRIVATE_CANARY"],
  ["wrong ID prefix","15:56 | Desk | Q470/R2 approved. PRIVATE_CANARY"],
  ["foreign offset","15:56 | Desk | Q47/R2 approved EST. PRIVATE_CANARY"]
]) test("C31 "+title+" omitted in the interface must also be refused by the server",async({page})=>{
  const s=await seed(page,line);
  await enter(page,s,true);
  await expect(page.locator("#inspection-range-approval")).toHaveCount(0);
  await refuse(page,s.path,s.check);
});

test("C31 mixed receipts, stale window and adjusted expiry do not confer new rights",async({page})=>{
  const a=await seed(page),b=await seed(page);
  const checked=await page.request.post(a.path+route,{data:a.check});
  expect(checked.status()).toBe(200);
  const issued=await checked.json();
  const old={...a.check,prior:prior(issued)};
  expect((await page.request.post(a.path+route,{data:old})).status()).toBe(200);
  expect(a.row.source_sha256).toBe(b.row.source_sha256);
  await refuse(page,b.path,{...b.check,prior:old.prior});
  await refuse(page,a.path,{...old,review_receipt:b.history.receipt});
  await refuse(page,a.path,{...old,target_id:"case-handoff-b"});
  await refuse(page,a.path,{...old,question_code:"contents"});
  await refuse(page,a.path,{...a.check,layer:"as_known"});
  await refuse(page,a.path,{...a.check,confirm_local:false},422);
  await refuse(page,a.path,{...a.check,note:"PRIVATE_CANARY"},422);
  for (const offset of [-1000,1000]) {
    const expires_at=new Date(Date.parse(issued.expires_at)+offset).toISOString().replace(".000Z","Z");
    await refuse(page,a.path,{...old,prior:{...old.prior,expires_at}});
  }
  const clear=await page.request.put(a.url,{data:{...a.data,expected_receipt:a.mapping.receipt,choices:null}});
  const restore=await page.request.put(a.url,{data:{...a.data,expected_receipt:(await clear.json()).receipt}});
  expect(restore.status()).toBe(200);
  await refuse(page,a.path,a.check);
  await refuse(page,a.path,old);
});

function gate(){
  let release!:(value?:void)=>void;
  const wait=new Promise<void>(done=>{release=done;});
  return {wait,release};
}
async function holdFirst(page:Page){
  const got=gate(),send=gate(),settled=gate();
  await page.route("**"+route,async r=>{
    const response=await r.fetch();
    expect(response.status()).toBe(200);
    got.release();
    await send.wait;
    try {await r.fulfill({response});} finally {settled.release();}
  },{times:1});
  return {started:got.wait,deliver:async()=>{send.release();await settled.wait;}};
}
for(const change of ["identity","review layer","cancel","page hidden"]) test("C31 an earlier 200 cannot paint after changing "+change,async({page})=>{
  const s=await seed(page);
  await enter(page,s,true);
  await choose(page,"authority",["approval"]);
  const held=await holdFirst(page);
  await page.locator("#inspection-run").click();
  await held.started;
  if(change==="identity")await choose(page,"identity");
  if(change==="review layer")await page.locator("#review-as-known").click();
  if(change==="cancel")await page.locator("#inspection-cancel").click();
  if(change==="page hidden")await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
  await held.deliver();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.locator(result+",#inspection-quote")).toHaveCount(0);
  if(change==="page hidden"||change==="review layer")
    await expect(page.locator("body")).not.toContainText(/EXACT_FORENSIC|LATE_ACK/);
  if(change==="identity"){
    await expect(page.locator(question)).toHaveValue("identity");
    await run(page);
    await expect(page.locator(result)).toContainText(/same record.*revision/i);
  }
});
test("C31 withdrawn while active: delayed inspection does not leave private chronology behind after the refusal",async({page})=>{
  const s=await seed(page);
  await enter(page,s,true);
  await choose(page,"authority",["approval"]);
  await expect(page.locator("#case-review")).toContainText("EXACT_FORENSIC");
  const held=await holdFirst(page);
  await page.locator("#inspection-run").click();
  await held.started;
  const path="/api/blueprints/"+s.row.blueprint.id+"/withdrawals";
  const revoked=await page.request.post(path,{data:{...privateTerms,subject_kind:"source",subject_id:s.row.source_id}});
  expect(revoked.status()).toBe(201);
  const denied=page.waitForResponse(r=>r.url().endsWith(route)&&r.status()===409);
  await held.deliver();
  await denied;
  await expect(page.locator(result+",#inspection-quote")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(/EXACT_FORENSIC|LATE_ACK/,{timeout:2500});
  const restore=await page.request.post(path+"/"+(await revoked.json()).id+"/reinstate",{data:privateTerms});
  expect(restore.status()).toBe(201);
  await refuse(page,s.path,s.check);
  expect((await(await page.request.get(s.url+"?base_rev=0")).json()).choices).toBeNull();
});

type Claim={quote?:string;full?:string;subject?:string;deny?:boolean;contra?:boolean};
const report:Claim={quote:"AP_H8_REPORT Clerk reports a missing PO at intake."};
const opposed:Claim={quote:"AP_H8_ORIGINAL Footer has 1907.",contra:true};
const denied:Claim={quote:"DO_NOT_SCORE private control H8 AP missing PO at intake.",deny:true,contra:true};
async function attach(page:Page,claims:Claim[]) {
  const data=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const created=await page.request.post("/api/studio/import",{data});
  expect(created.ok()).toBe(true);
  const {branch_id,rev}=await created.json();
  const path="/api/branches/"+branch_id;
  const read=async()=>await(await page.request.get(path)).json();
  const {graph,blueprint_id}=await read();
  const ids:string[]=[];
  for(const [i,c] of claims.entries()){
    const id="h8-record-"+i;
    let source={};
    if(c.quote){
      const text=c.full??c.quote;
      const saved=await page.request.post("/api/blueprints/"+blueprint_id+"/sources",{data:{
        title:"Synthetic AP note "+i,text,share_scope:c.deny?"private":"shareable",applicable_period:"June",
      }});
      expect(saved.ok()).toBe(true);
      const s=await saved.json();
      ids.push(s.id);
      const located=await page.request.post("/api/sources/"+s.id+"/locate",{data:{start:0,end:Array.from(c.quote).length,quote:c.quote}});
      const found=await located.json();
      expect(found.status).toBe("matched");
      source={quote:c.quote,sourceId:s.id,sourceSha256:found.source_sha256,sourceStart:0,sourceEnd:found.span.end};
    }
    graph.nodes.push({id,type:"card",position:{x:440+i*305,y:610},
      data:{family:"evidence",title:"Intake record "+i,subject:c.subject??"H8",period:"June",eligibility:"AP",
        units:"invoice",direction:"PO omitted",reviewer:"Test role",review:c.contra?"contradicted":"supported",...source}});
    graph.edges.push({id:"link-"+i,relation:"attaches_evidence",source:id,target:"ap-exception",
      sourceHandle:"evidence_out",targetHandle:"evidence_in"});
  }
  const put=await page.request.put(path,{data:{base_rev:rev,graph}});
  expect(put.status(),await put.text()).toBe(200);
  const saved=await read();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  const watch=guard(page);
  await page.locator('[data-id="ap-exception"] article').press("Enter");
  if(claims.length>1)await page.locator("#claim-choice").selectOption("1");
  const response=page.waitForResponse(r=>r.url().endsWith("/evidence-check"));
  await page.locator("#claim-run").press("Enter");
  const packet=await(await response).json();
  await expect(page.locator("#claim-finding")).toBeVisible();
  await expect(page.locator(question)).toHaveValue("");
  expect(watch.inspections).toHaveLength(0);
  return {path,watch,before:saved,read,ids,packet,branch_id,blueprint_id};
}

test("C16 clerk report only: request the same original, not a supplier correction, preserving the existing model check",async({page})=>{
  const s=await attach(page,[report]);
  await page.locator("#decision-inspect").press("Enter");
  await expect(page.locator("#decision-result")).toContainText("330 s");
  await expect(page.locator("#decision-result")).toContainText("331 s");
  await page.locator("#decision-inspect").press("Enter");
  await choose(page,"cause");
  const w=await run(page);
  expect(w.refs).toHaveLength(1);
  const answer=page.locator(result);
  await expect(answer).toContainText(/original.*intake/i);
  await expect(answer).toContainText(/lookup input.*known-good/i);
  await expect(answer).toContainText(/required before requesting a correction/i);
  await expect(answer).not.toContainText(/4821|caused by|payment authorized/i);
  await page.locator("#inspection-ref-0").click();
  await expect(page.locator("#inspection-quote")).toHaveText(report.quote!);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  expect(await s.read()).toEqual(s.before);
  await s.watch.verify();
});

test("C16 no attached original: no conclusion, no inherited exercise answer, ask for the record first",async({page})=>{
  const s=await attach(page,[{}]);
  await choose(page,"cause");
  const w=await run(page);
  expect(w.evidence_status).toBe("missing");
  expect(w.refs).toHaveLength(0);
  await expect(page.locator(result)).toContainText(/locate the original/i);
  await expect(page.locator(result)).not.toContainText(/4821|supplier|extraction|modeled only/i);
  await s.watch.verify();
});

for(const reversed of [false,true])test("C17 strongest adverse original survives four copied opinions and lexical distractors "+(reversed?"reversed":"forward"),async({page})=>{
  const workers:string[]=[];
  await page.exposeFunction("markSyntheticWorker",(x:string)=>{workers.push(x);});
  await page.addInitScript(()=>{
    const send=Worker.prototype.postMessage;
    Worker.prototype.postMessage=function(data,options){
      if(data?.task?.type==="breakpoints" && /DO_NOT_SCORE|AP_H80/.test(JSON.stringify(data)))
        void (window as Window & {markSyntheticWorker?:(x:string)=>void}).markSyntheticWorker?.("unapproved evidence");
      return send.call(this,data,options as StructuredSerializeOptions);
    };
  });
  const other={...opposed,subject:"H80",quote:"AP_H80 H8 Clerk reports a missing PO at intake."};
  const rest=[report,report,report,other,denied,opposed];
  const s=await attach(page,[report,...(reversed?rest.reverse():rest)]);
  await choose(page,"cause");
  const w=await run(page);
  expect(w.refs.length).toBeLessThanOrEqual(3);
  const sourceIds:string[]=w.refs.map((r:{source_id:string})=>r.source_id);
  expect(sourceIds).toContain(s.ids[0]);
  const contrary=s.ids[reversed?1:6];
  expect(sourceIds).toContain(contrary);
  expect(sourceIds).not.toContain(s.ids[reversed?3:4]);
  expect(sourceIds).not.toContain(s.ids[reversed?2:5]);
  await expect(page.locator(result)).toHaveAttribute("data-status","disputed");
  await expect(page.locator(result)).toContainText(/conflict|contrary/i);
  await expect(page.locator(result)).not.toContainText(/DO_NOT_SCORE|AP_H80|modeled only/i);
  await page.locator("#inspection-ref-"+sourceIds.indexOf(contrary)).press("Enter");
  await expect(page.locator("#inspection-quote")).toHaveText(opposed.quote!);
  if(!reversed) await capture(page,"v4-dispute");
  expect(workers).toEqual([]);
  await page.locator("#claim-choice").selectOption("2");
  await expect(page.locator(result+",#inspection-quote")).toHaveCount(0);
  expect(await s.read()).toEqual(s.before);
  await s.watch.verify();
});

test("C16 exercise: commit before the reveal; change the diagnosis, not the reviewer, work or saved case",async({page})=>{
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(!await page.locator("#studio-injector").count())await page.locator("#studio-target").press("Enter");
  const unexpected:string[]=[];
  page.on("request",r=>{
    if(r.method()!=="GET"&&!r.url().includes("ap-practice"))unexpected.push(new URL(r.url()).pathname);
  });
  await page.locator("#ap-investigate").press("Enter");
  await expect(page.locator("#ap-predict")).not.toContainText(/footer|4821|blank|deferred/i);
  await expect(page.locator(panel+",#ap-reveal,#ap-policy")).toHaveCount(0);
  await page.locator('#ap-prediction [value="supplier"]').press("Space");
  const receipt=page.waitForResponse(r=>r.url().endsWith("/api/ap-practice")&&r.request().method()==="POST");
  await page.locator("#ap-begin").press("Enter");
  const project=await(await receipt).json();
  expect(project).toMatchObject({stage:"reveal",prediction:"supplier",revision:null,review:null});
  const path="/api/branches/"+project.branchId;
  const read=async()=>await(await page.request.get(path)).json();
  const before=await read();
  expect(before.graph.nodes.find((node:{id:string})=>node.id==="ap-exception").data.activeSeconds).toBe(360);
  await expect(page.locator("#ap-reveal")).toContainText(/footer.*4821.*blank.*later manual lookup/i);
  await expect(page.locator("#ap-policy")).toContainText(/sign-off by an AP reviewer/i);
  const guessed={version:1,kind:"attached_claim",base_rev:0,blueprint_id:project.blueprintId,
    target_id:"ap-exception",claim_id:"h8-record-0",expected_receipt:"1".repeat(64),confirm_local:true,question_code:"cause",
    reviewed_ranges:[],prior:null};
  await refuse(page,path,guessed);
  const choices=["extraction","compare_fields","reviewer","footer_absent"];
  for(const [i,code] of choices.entries()){
    await expect(page.locator("#ap-revise input:checked")).toHaveCount(0);
    await page.locator('#ap-revise [value="'+code+'"]').press("Space");
    if(i<3)await page.locator("#ap-next").press("Enter");
  }
  await page.locator("#ap-submit").press("Enter");
  await page.locator("#ap-read").press("Enter");
  const defense=page.locator("#ap-defense");
  await expect(defense).toContainText(/supplier left off.*lost in extraction.*AP reviewer/i);
  await expect(defense).toContainText(/intake lookup.*known-good/i);
  await expect(defense).toContainText(/6 min needed.*5 min left/);
  await expect(defense).toContainText(/does not grant approval/i);
  await defense.locator("summary").first().press("Enter");
  await expect(defense.locator('[data-exhibit="E5"] [data-support]')).toContainText(/Outside/i);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  await expect(page.locator(panel)).toHaveCount(0);
  await refuse(page,path,guessed);
  expect((await read()).graph).toEqual(before.graph);
  expect(unexpected).toEqual([]);
});

test("C31 permission narrowed before Locate invalidates the prior legacy finding and the newer local result",async({page})=>{
  const s=await attach(page,[report,opposed]);
  await choose(page,"cause");
  await run(page);
  await expect(page.locator("#claim-finding")).toContainText(/disagreement/i);
  const reduced=await page.request.patch("/api/sources/"+s.ids[1]+"/share",{data:{share_scope:"private"}});
  expect(reduced.ok()).toBe(true);
  const denied=page.waitForResponse(r=>r.url().endsWith(route)&&r.status()===409);
  await page.locator("#inspection-ref-1").click();
  await denied;
  await expect(page.locator("#claim-finding,#decision-result,#inspection-result,#inspection-quote,[data-claim-pin]")).toHaveCount(0);
  await expect(page.locator("#claim-check [role=alert]")).toContainText(/unavailable/i);
  expect((await s.read()).graph).toEqual(s.before.graph);
  await s.watch.verify();
});

test("C17 a terminal exception on the next line cannot be dropped from an otherwise exact quote",async({page})=>{
  const s=await attach(page,[{...report,full:report.quote+"\r\nUnless a number was supplied in a separate schedule."}]);
  await expect(page.locator("#claim-finding")).toContainText(/Quote located/i);
  await choose(page,"cause");
  const w=await run(page);
  expect(w.refs).toHaveLength(0);
  expect(w.stop_reason).toBe("incomplete");
  await expect(page.locator(result)).not.toContainText(/modeled only/i);
  await s.watch.verify();
});
