import { expect, test, type Locator, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Q47 } from "./q47";

// All three tasks are synthetic, not a test of human skill. Expectations use
// the source facts, never a second copy of the application's evaluator.
test.use({viewport:{width:1440,height:906}});
const key=()=>randomUUID().replaceAll("-","");
const intake="/api/case-intake";
const asKnown='[data-review="readout"]';
const reviewPost=(page:Page)=>page.waitForResponse(r=>
  r.request().method()==="POST" && r.url().endsWith("/case-reviews"));
const picks=["requested","assigned","approval","submitted","receipt","deadline"];
const canaries=["ACK_ONLY_", "LEAD_ONLY_", "16:05", "#8732"];
const adverse=Q47.replace("R2 approved.","R2 approved. LEAD_ONLY_").replace("receipt #8732","receipt #8732 ACK_ONLY_")
  .replace("15:47 |", "15:46 | Supplier | R2 missing certification received. Required before assignment.\n15:47 |");
const receiptLines=["Requested pricing", "R2 assigned", "LEAD_ONLY_", "upload initiated", "ACK_ONLY_", "Invitation |"];
const received={requested:"14:25",assigned:"15:47",approval:"16:05",submitted:"15:58",receipt:"16:03",deadline:"09:00"};

function span(text:string,needle:string){
  const line=text.split(/\r?\n/).find(x=>x.includes(needle));
  if(!line) throw Error("Missing synthetic evidence line: "+needle);
  const start=[...text.slice(0,text.indexOf(line))].length;
  return {start,end:start+[...line].length};
}
async function postSource(page:Page,text:string){
  const res=await page.request.post(intake,{data:{command_id:key(),title:"Desk Friday",text}});
  expect(res.status()).toBe(201);
  const record=await res.json();
  const path="/api/branches/"+record.branch_id;
  const url=path+"/case-receipt";
  const packet=await (await page.request.get(url+"?base_rev=0")).json();
  return {path,url,record,packet};
}
// Only seed the save preceding the step under test. UI selection itself is
// exercised from a clean paste below; all review inputs use live controls.
async function linked(page:Page,text=adverse,roles=picks,lines=receiptLines,money=false){
  const seed=await postSource(page,text);
  const {record,packet,url}=seed;
  const fields=Object.fromEntries(roles.map((k,i)=>[k,{...span(text,lines[i]),revision:"R2"}]));
  const choices={record:"Q47",revision:"R2",clock:"same_day",picks:fields,
    cutoff:fields.deadline?"16:00":null,inclusive:fields.deadline?true:null,
    terms:money?{price:1900000,net:1600000,freight:30000,floor_bps:1500,currency:"CAD"}:null};
  const data={version:1,base_rev:0,source_id:record.source_id,source_sha256:record.source_sha256,
    expected_receipt:packet.receipt,choices};
  const put=await page.request.put(url,{data});
  expect(put.status()).toBe(200);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(record.branch_id);
  await page.locator("#case-review-open").press("Enter");
  await expect(page.locator("#review-as-of")).toHaveValue("");
  return {...seed,mapping:await put.json(),data};
}
async function setWindow(page:Page,time:string,slots:Record<string,string>={}){
  await page.locator("#review-as-of").fill(time);
  for(const [slot,stamp] of Object.entries(slots)) await page.locator("#review-known-"+slot).fill(stamp);
  const ack=reviewPost(page);
  await page.locator("#review-save-window").press("Enter");
  const response=await ack;
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toContain("no-store");
  await expect(page.locator("#review-as-known")).toHaveAttribute("aria-pressed","true");
  await expect(page.locator(asKnown)).toBeVisible();
  return response.json();
}
async function withheld(page:Page,values:string[]){
  // Include visually hidden markup, hover labels, live regions, and form values.
  const leaked=await page.evaluate(values=>{
    const body=[document.body.textContent??"", ...[...document.querySelectorAll(
      "[title],[aria-label],[aria-description],[data-tooltip],input,textarea")].flatMap(e=>[
        e.getAttribute("title"),e.getAttribute("aria-label"),e.getAttribute("aria-description"),
        e.getAttribute("data-tooltip"),e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement?e.value:""])];
    return values.filter(value=>body.some(v=>v?.includes(value)));
  },values);
  expect.soft(leaked).toEqual([]);
}
async function screens(page:Page,name:string){
  if(process.env.AXIOM_STUDIO_SCREENS)
    await page.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,name+".png"),animations:"disabled"});
}
async function selectView(page:Page,mode:"edit"|"as-known"|"retrospective"){
  const key="#review-"+mode;
  await page.locator(key).press("Enter");
  await expect(page.locator(key)).toHaveAttribute("aria-pressed","true");
}

test("C13 a real paste: Friday's 82 minutes stay elapsed, even when a prerequisite changes my first guess",async({page})=>{
  const ignored:string[]=[];
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(await page.locator("#branch-select").count())await page.locator("#studio-target").press("Enter");
  await expect(page.locator("#studio-prompt")).toBeVisible();
  page.on("request",req=>{
    const url=new URL(req.url());
    if(url.origin!==new URL(page.url()).origin || /\/(stress|probe|deconstruct|synthesize|analytics|actions|studio-export)(\/|$)/.test(url.pathname))
      ignored.push(req.method()+" unexpected route");
  });
  await page.locator("#studio-prompt").fill(adverse);
  await page.locator("#case-save").press("Enter");
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  await page.locator("#case-clock").check();
  for(const role of picks.filter(s=>s!=="receipt"))await page.locator("#case-pick-"+role).click();
  // Both a supplier and a portal received something. Choose the actual buyer acknowledgement.
  await expect(page.locator("#case-pick-receipt")).toHaveCount(0);
  const acknowledgement=page.locator(".case-line").filter({hasText:"ACK_ONLY_"});
  await acknowledgement.locator(".line-details").click();
  await acknowledgement.getByRole("combobox").selectOption("receipt");
  const contrary=page.locator(".case-line").filter({hasText:"missing certification"});
  await contrary.locator(".line-details").click();
  await contrary.getByRole("combobox").selectOption("status");
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","late");
  await page.locator("#case-save-links").press("Enter");
  await page.locator("#case-review-open").press("Enter");
  await expect(page.locator("#review-first")).toHaveValue("");
  await page.locator("#review-first").selectOption("assignment");
  await page.locator("#review-save-first").click();
  await expect(page.locator("#review-revised")).toHaveValue("");
  await expect(page.locator("#review-contrary")).toHaveValue("");
  await page.locator("#review-contrary").selectOption("status");
  await expect(page.locator("#case-review")).toContainText("missing certification received");
  await page.locator("#review-revised").selectOption("dependency");
  await page.locator("#review-save-revision").click();
  await setWindow(page,"16:00",{...received,status:"15:46"});
  await expect(page.locator(asKnown)).toContainText(/receipt not established/i);
  await expect(page.locator("#case-review")).toContainText(/82 min elapsed, not measured labor/);
  await expect(page.locator("#case-review")).toContainText(/Approval: unknown/i);
  await withheld(page,canaries);
  await screens(page,"v3-known");
  await selectView(page,"retrospective");
  const display=page.locator("#case-review");
  await expect(display).toContainText("2 min late");
  await expect(display).toContainText(/First: Assignment/);
  await expect(display).toContainText(/Revised: Upstream dependency/);
  await expect(display.locator("section").filter({hasText:"What changed"})).toContainText("missing certification");
  await expect(display).toContainText(/recorded at 15:56/);
  await expect(display).toContainText("16:02");
  await expect(display).toContainText("82 min elapsed");
  await expect(display).toContainText(/authority is not established/i);
  await expect(display).toContainText(/contents (?:not |un)verified/i);
  await expect(page.locator(asKnown)).toContainText(/upstream|prerequisite/i);
  await expect(display).toContainText(/linked evidence in source order/i);
  const order=await display.locator(".review-stamp bdi").allTextContents();
  expect(order.slice(0,6).map(v=>v.slice(0,5))).toEqual(["14:25","15:46","15:47","15:56","15:58","16:02"]);
  await screens(page,"v3-retro");
  await selectView(page,"as-known");
  await withheld(page,canaries);
  await page.reload();
  await page.locator("#case-review-open").click();
  await expect(page.locator(asKnown)).toContainText(/receipt not established/i);
  await withheld(page,canaries);
  await selectView(page,"retrospective");
  await expect(display).toContainText(/First: Assignment/);
  await expect(display).toContainText(/Revised: Upstream dependency/);
  expect(ignored).toEqual([]);
});

test("C13 event, acquired, and decision clocks differ; change the selected cutoff, not the record",async({page})=>{
  const seed=await linked(page);
  const before=await (await page.request.get(seed.path)).json();
  const report=page.locator("#case-review");
  for(const [time,late,known] of [["16:02",false,false],["16:03",true,false],["16:05",true,true]] as const) {
    if(time!=="16:02")await selectView(page,"edit");
    await setWindow(page,time,time==="16:02"?received:{});
    await expect(page.locator(asKnown)).toContainText(late?"2 min late":"receipt not established");
    await expect(report).toContainText(known?"recorded at 15:56":"Approval: unknown");
    if(!late) await withheld(page,["ACK_ONLY_","#8732"]);
    if(!known)await withheld(page,["LEAD_ONLY_","15:56"]);
  }
  await selectView(page,"edit");
  const empty=await setWindow(page,"16:15",{receipt:"",approval:""});
  expect(empty.window.slots.approval.known_at).toBeNull();
  await withheld(page,canaries);
  await expect(page.locator(asKnown)).toContainText("receipt not established");
  const after=await (await page.request.get(seed.path)).json();
  expect([after.rev,after.graph]).toEqual([before.rev,before.graph]);
  expect(await (await page.request.get(seed.url+"?base_rev=0")).json()).toEqual(seed.mapping);
});

test("C13 rule known does not mean applicable; decision and approval use different instants",async({page})=>{
  await linked(page,adverse,[...picks,"terms","rule"],[...receiptLines,"R2 entered","Desk rule"],true);
  const report=page.locator("#case-review");
  await page.locator("#review-applies").selectOption("event");
  await page.locator("#review-effective-from").fill("15:57");
  await setWindow(page,"16:05",{...received,terms:"14:21",rule:"10:00"});
  await expect(report).not.toContainText("14.21%");
  await expect(report).toContainText(/rule was in effect|effective/i);
  await selectView(page,"edit");
  await page.locator("#review-applies").selectOption("decision");
  await setWindow(page,"16:05");
  await expect(report).toContainText("14.21%");
  await expect(report).toContainText("Lead review required");
  await selectView(page,"edit");
  await page.locator("#review-effective-until").fill("16:05");
  await setWindow(page,"16:05");
  await expect(report).not.toContainText("14.21%");
  await selectView(page,"edit");
  await setWindow(page,"16:04",{rule:""});
  await expect(report).not.toContainText("14.21%");
  await expect(report).toContainText("2 min late");
});

type Item = [key:string,variant:string,unit:string,quantity:string,scale?:number,zero?:boolean];
const lamp:Item=["light","L","each","20"],control:Item=["control","C2","each","6"];
type Package = {required:Item[];sent:Item[];partial?:boolean;stale?:boolean};
async function itemRow(side:Locator,line:number,[key,variant,unit,count,scale,zero]:Item){
  await side.getByRole("button",{name:/Add .* line/}).click();
  const form=side.locator(".manifest-row").last();
  for(const [label,value] of [["Source line",String(line)],["Item key",key],["Variant",variant],["Unit",unit],["Quantity",count]])
    await form.getByLabel(label,{exact:true}).fill(value);
  if(scale)await form.getByLabel("Scale").selectOption(String(scale));
  if(zero)await form.getByLabel("Zero permitted").check();
}

async function prepare(page:Page,pack:Package) {
  const describe=(ref:string,revision:string)=>(line:Item)=>["Q47",revision,ref,...line.slice(0,3),line[3]||"unknown"].join(" ");
  const text=["09:00 | Buyer | Q47 R2 NEED required items",
    "15:53 | Sender | Q47 R2 SENT package contents",
    "15:58 | Portal | Q47 R2 upload initiated SENT",
    "16:02 | Portal | Q47 R2 receipt #8732 SENT",
    "Buyer rule | Receipt by 16:00 inclusive.",...pack.required.map(describe("NEED","R2")),
    ...pack.sent.map(describe("SENT",pack.stale?"R1":"R2"))].join("\n");
  const seed=await linked(page,text,["requirements","contents","submitted","receipt","deadline"],
    ["required items","package contents","upload","receipt #","Buyer rule"]);
  await setWindow(page,"16:00",{requirements:"09:00",contents:"15:53",submitted:"15:58",receipt:"16:03",deadline:"09:00"});
  await expect(page.locator(asKnown)).not.toContainText(/all listed items match/i);
  await selectView(page,"edit");
  const panel=page.getByRole("region",{name:"Package comparison"});
  await panel.getByRole("radio",{name:"Upload",exact:true}).check();
  let index=6;
  for(const side of ["required","submitted"] as const){
    const form=page.getByTestId("manifest-"+side);
    await form.getByLabel("Package reference").fill(side==="required"?"NEED":"SENT");
    for(const item of (side==="required"?pack.required:pack.sent))await itemRow(form,index++,item);
    if(side==="required" || !pack.partial)await form.getByLabel("Complete list").check();
  }
  return seed;
}
async function savePackage(page:Page) {
  const ack=reviewPost(page);
  await page.getByRole("button",{name:"Save package review"}).click();
  const response=await ack;
  expect(response.ok()).toBe(true);
  await expect(page.locator("#review-retrospective")).toHaveAttribute("aria-pressed","true");
  return response.json();
}

test("C14 one short item is the same discrepancy on the board, selected step, and text outline",async({page})=>{
  await prepare(page,{required:[lamp,control],sent:[["control","C2","each","4"],lamp]});
  const submitted=page.getByTestId("manifest-submitted");
  const sourceLine=submitted.locator(".manifest-row").first().getByLabel("Source line");
  await sourceLine.fill("6"); // reuses the original requirement
  await expect(page.getByRole("button",{name:"Save package review"})).toBeDisabled();
  await sourceLine.fill("8");
  await expect(submitted.getByLabel("Complete list")).not.toBeChecked();
  await submitted.getByLabel("Complete list").check();
  await expect(page.locator("#review-save-window")).toBeDisabled();
  await expect(page.locator("#review-close")).toBeDisabled();
  await expect(page.locator("#review-unsaved")).toContainText(/package/i);
  const inactive=await page.locator("#review-save-window").boundingBox();
  const active=await page.getByRole("button",{name:"Save package review"}).boundingBox();
  expect(inactive!.height).toBeLessThanOrEqual(active!.height*2);
  await screens(page,"v3-inputs");
  const written=await savePackage(page);
  expect(written.manifest.submitted.rows[0].quantity).toBe("4");
  const summary=page.locator(asKnown);
  await expect(summary).toContainText(/C2.*short 2 each/);
  await expect(page.locator("#case-review")).toContainText(/Required: 6/);
  await expect(page.locator("#case-review")).toContainText(/Submitted: 4/);
  await expect(summary).toContainText("2 min late");
  await selectView(page,"as-known");
  await expect(summary).toContainText("receipt not established");
  await expect(summary).toContainText(/C2.*short 2 each/);
  await withheld(page,canaries);
  const exact=await summary.textContent();
  await page.locator("#case-board").press("Enter");
  const same=async(place:string)=>{
    await expect(page.locator('[data-review="'+place+'"]')).toHaveText(exact!);
    await withheld(page,canaries);
  };
  await same("board");
  await page.locator('[data-id="case-handoff"] article').click();
  await same("selected");
  await expect(page.locator("#tab-evidence,#panel-evidence")).toHaveCount(0);
  await page.locator("#studio-tools").press("Enter");
  await same("text");
  await page.locator("#case-view").click();
  await expect(summary).toHaveText(exact!);
});

const packages:{name:string;pack:Package;answer:RegExp}[]=[
  {name:"equal count, wrong model",pack:{required:[lamp,control],sent:[lamp,["control","C1","each","6"]]},answer:/C2.*missing/},
  {name:"wrong revision",pack:{required:[control],sent:[control],stale:true},answer:/conflict|revision.*check/i},
  {name:"unknown coverage",pack:{required:[lamp,control],sent:[lamp],partial:true},answer:/unresolved|incomparable/i},
  {name:"duplicate declarations",pack:{required:[control],sent:[control,control]},answer:/conflict/i},
  {name:"carton and each",pack:{required:[control],sent:[["control","C2","carton","6"]]},answer:/units|incomparable/i},
  {name:"known shortage plus blank",pack:{required:[lamp,control],sent:[["light","L","each","18"],["control","C2","each",""]]},answer:/short 2 each/i},
  {name:"one billionth is not a rounding tie",pack:{required:[["wire","Cu","m","9007199254740992.000000001",9]],sent:[["wire","Cu","m","9007199254740992"]]},answer:/short 0\.000000001 m/},
];
for(const {name,pack,answer} of packages) test("C14 no full match: "+name,async({page})=>{
  await prepare(page,pack);
  await savePackage(page);
  const report=page.locator("#case-review");
  await expect(report).not.toContainText("All listed items match");
  await expect(report).toContainText(answer);
  if(pack.partial)await expect(report).not.toContainText(/C2.*(?:missing|short)/);
  await expect(report).toContainText("2 min late");
});

test("C14 complete lists reordered, exact scaled equality and permitted zero still do not establish release",async({page})=>{
  const zero:Item=["spares","V","each","0",0,true];
  await prepare(page,{required:[["wire","Cu","m","2.50",2],zero],sent:[zero,["wire","Cu","m","2.5",1]]});
  await savePackage(page);
  await expect(page.locator(asKnown)).toContainText("All listed items match");
  await expect(page.locator(asKnown)).toContainText("2 min late");
  await expect(page.locator("#case-review")).toContainText("Release authority is not established");
  await selectView(page,"edit");
  await setWindow(page,"15:57");
  await expect(page.locator("#case-review")).not.toContainText("All listed items match");
  await expect(page.locator("#case-review")).not.toContainText("16:02");
});

async function withPriorClaim(page:Page) {
  const {path,url,record}=await postSource(page,adverse);
  await page.goto("/");
  await page.locator("#studio-sources").click();
  await page.locator("#source-list button").first().click();
  const body=page.locator("#source-body");
  await expect(body).toHaveValue(adverse);
  await page.locator("#claim-target").selectOption(record.target_id);
  const quote=adverse.split("\n").find(l=>l.includes("ACK_ONLY_"))!;
  await body.evaluate((e:HTMLTextAreaElement,q)=>{
    const start=e.value.indexOf(q);
    e.focus();
    e.setSelectionRange(start,start+q.length);
    e.dispatchEvent(new Event("select",{bubbles:true}));
  },quote);
  await page.locator("#use-selection").click();
  await expect(page.locator("#locate-result mark")).toHaveText(quote);
  const written=page.waitForResponse(r=>r.url().endsWith(path)&&r.request().method()==="PUT");
  await page.locator("#attach-claim").click();
  expect((await written).ok()).toBe(true);
  await expect(page.locator("#save-state")).toHaveText("Saved");
  const branch=await (await page.request.get(path)).json();
  const claim=branch.graph.nodes.find((n:{data:{quote?:string}})=>n.data.quote===quote).id;
  const edge=branch.graph.edges.find((e:{source:string;target:string})=>
    e.source===claim && e.target===record.target_id).id;
  expect(branch.rev).toBe(1);
  const packet=await (await page.request.get(url+"?base_rev="+branch.rev)).json();
  const choices={record:"Q47",revision:"R2",clock:"same_day",cutoff:"16:00",inclusive:true,terms:null,
    picks:Object.fromEntries(picks.map((k,i)=>[k,{...span(adverse,receiptLines[i]),revision:"R2"}]))};
  const data={version:1,base_rev:branch.rev,source_id:record.source_id,source_sha256:record.source_sha256,
    expected_receipt:packet.receipt,choices};
  expect((await page.request.put(url,{data})).ok()).toBe(true);
  await page.reload();
  await page.locator("#case-review-open").click();
  await setWindow(page,"16:00",received);
  await withheld(page,canaries);
  return {claim,edge,record};
}

test("C31 prior claim: no full graph, inspector or edge route back to the future in a historical layer",async({page})=>{
  const {claim,edge}=await withPriorClaim(page);
  const button=page.locator("#case-board");
  await expect(button).toBeDisabled();
  await expect(page.locator("#review-board-limit")).toContainText(/unreviewed/i);
  // Synthetic click on the disabled control must not bypass the visual guard.
  await button.evaluate(e=>(e as HTMLButtonElement).click());
  await expect(page.locator(asKnown)).toContainText("receipt not established");
  await expect(page.locator('#board,#studio-tools,#outline-case-handoff,#outline-'+claim+
    ',#select-'+edge+',#tab-evidence,#edge-inspector,#source-body')).toHaveCount(0);
  await withheld(page,canaries);
  await selectView(page,"retrospective");
  await expect(page.locator("#case-review")).toContainText("#8732");
  await selectView(page,"as-known");
  await withheld(page,canaries);
  await expect(button).toBeDisabled();
  await hidden(page);
  await blocked(page);
});

// Whole-second integration audit is intentionally not the minute-grid adapter.
for(const [label,events,match] of [
  ["not refreshed",["11:00:00"],false],
  ["one second later",["11:00:01"],true],
  ["exactly at cutoff",["11:06:00"],true],
  ["after cutoff",["11:06:01"],false],
  ["other tenant",["B:11:01:00"],false],
  ["other record",["Z:11:01:00"],false],
  ["opposed observations",["11:02:00","!11:04:00"],false],
  ["opposed, reverse order",["!11:04:00","11:02:00"],false],
  ["two rules",["11:02:00"],false],
] as const) test("C15 status record: "+label,async({page})=>{
  const policy="Rule | Pending Sync Approval | Custodian | Inspect hold | Verify state | Do not post | Discard draft";
  const text=["Status handoff | 1",
    "Scope | A | J3 | 2026-12-01T11:00:00Z | 2026-12-01T11:06:00Z",
    ...events.map(t=>"Status | "+(t.startsWith("B:")?"B":"A")+" | "+(t.startsWith("Z:")?"J2":"J3")+
      " | 2026-12-01T"+t.replace(/^(?:[BZ]:|!)/,"")+"Z | "+(t.startsWith("!")?"Synced":"Pending Sync Approval")),
    policy,"Rule | Synced | Operator | Inspect target | Confirm receipt | No resend | Discard draft",
    ...(label==="two rules"?[policy.replace("Custodian","Manager")]:[])].join("\n");
  await postSource(page,text);
  await page.goto("/");
  const readout=page.locator("#status-handoff");
  await expect(readout).toHaveAttribute("data-status",match?"matched":"withheld");
  await expect(page.locator("#case-review-open,#review-as-of,#case-shift")).toHaveCount(0);
  if(match){
    await expect(readout).toContainText("Custodian");
    await expect(readout).toContainText("Expected, not observed");
    await expect(readout).toContainText("does not authorize");
  } else await expect(readout).not.toContainText(/Custodian|Inspect hold/);
});

const focus=(page:Page)=>page.evaluate(()=>window.dispatchEvent(new Event("focus")));
const hidden=(page:Page)=>page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
function deferred() {
  let done!:()=>void;
  const promise=new Promise<void>(resolve=>{done=resolve;});
  return {done,promise};
}
async function blocked(page:Page) {
  await expect(page.locator("#review-blocked")).toBeVisible();
  await expect(page.locator("#case-review,#source-body,[data-review],.case-line")).toHaveCount(0);
  await withheld(page,canaries);
}

test("C31 focused case cannot adopt a review from an equal text, branch revision, and title",async({page})=>{
  const first=await linked(page);
  const a=await setWindow(page,"16:05",received);
  const second=await linked(page);
  const b=await setWindow(page,"16:00",received);
  expect([a.source_sha256,a.base_rev]).toEqual([b.source_sha256,b.base_rev]);
  expect(first.record.blueprint.id).not.toBe(second.record.blueprint.id);
  expect(a.receipt).not.toBe(b.receipt);
  await page.route("**/case-reviews?*",async route=>{
    const peer=await page.request.get(first.path+"/case-reviews?base_rev=0&mapping_receipt="+first.mapping.receipt);
    expect(peer.ok()).toBe(true);
    await route.fulfill({response:peer});
  });
  await focus(page);
  await blocked(page);
});

test("C31 saved window remains on one mapping only even after clear and identical relink",async({page})=>{
  const seed=await linked(page);
  const ack=await setWindow(page,"16:05",received);
  const clear=await page.request.put(seed.url,{data:{...seed.data,expected_receipt:seed.mapping.receipt,choices:null}});
  expect(clear.ok()).toBe(true);
  const restored=await page.request.put(seed.url,{data:{...seed.data,expected_receipt:(await clear.json()).receipt}});
  expect(restored.ok()).toBe(true);
  const packet=await restored.json();
  expect(packet.choices).toEqual(seed.mapping.choices);
  expect(packet.receipt).not.toBe(seed.mapping.receipt);
  await focus(page);
  await blocked(page);
  await page.reload();
  await page.locator("#case-review-open").click();
  await expect(page.locator("#review-as-of")).toHaveValue("");
  const old=await page.request.get(seed.path+"/case-reviews?base_rev=0&mapping_receipt="+ack.mapping_receipt);
  expect(old.status()).toBe(409);
  expect(old.headers()["cache-control"]).toContain("no-store");
  expect(await old.text()).not.toContain("16:05");
});

test("C31 withdrawal during an otherwise successful read supersedes that response; restoring permission is not restoring answers",async({page})=>{
  const seed=await linked(page);
  await setWindow(page,"16:00",received);
  const got=deferred(),release=deferred();
  await page.route("**/case-reviews?*",async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    got.done();
    await release.promise;
    await route.fulfill({response});
  },{times:1});
  const url="/api/blueprints/"+seed.record.blueprint.id+"/withdrawals";
  const reason={actor:"Synthetic custodian",reason:"Private access check"};
  await page.locator("#review-retrospective").click();
  await got.promise;
  const revoke=await page.request.post(url,{data:{...reason,subject_kind:"source",subject_id:seed.record.source_id}});
  release.done();
  expect(revoke.status()).toBe(201);
  await blocked(page);
  const undo=await page.request.post(url+"/"+(await revoke.json()).id+"/reinstate",{data:reason});
  expect(undo.status()).toBe(201);
  const fresh=await (await page.request.get(seed.url+"?base_rev=0")).json();
  expect(fresh.choices).toBeNull();
  expect(fresh.receipt).not.toBe(seed.mapping.receipt);
  await page.reload();
  await expect(page.locator("#case-record")).toHaveValue("");
  await expect(page.locator("#case-review-open,#case-review,[data-review]")).toHaveCount(0);
});

test("C31 hide during the click preflight prevents the private write, even if its preflight returns 200",async({page})=>{
  const seed=await linked(page);
  await page.locator("#review-first").selectOption("entry");
  let writes=0;
  page.on("request",r=>{if(r.method()==="POST" && r.url().endsWith("/case-reviews"))++writes;});
  const got=deferred(),release=deferred();
  await page.route("**/case-reviews?*",async route=>{
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    got.done();
    await release.promise;
    await route.fulfill({response});
  },{times:1});
  await page.locator("#review-save-first").click();
  await got.promise;
  const returned=page.waitForResponse(r=>r.url().includes("/case-reviews?"));
  await hidden(page);
  release.done();
  await returned;
  await blocked(page);
  const actual=await page.request.get(seed.path+"/case-reviews?base_rev=0&mapping_receipt="+seed.mapping.receipt);
  expect((await actual.json()).review_head).toBeNull();
  expect(writes).toBe(0);
});

test("C31 lost review acknowledgement: same command can recover, but after a newer head it cannot be reused",async({page})=>{
  const seed=await linked(page);
  const commands:string[]=[];
  await page.route("**/case-reviews",async route=>{
    commands.push(route.request().postData()!);
    if(commands.length!==1)return route.continue();
    const response=await route.fetch();
    expect(response.ok()).toBe(true);
    return route.abort("failed");
  });
  await page.locator("#review-first").selectOption("entry");
  await page.locator("#review-save-first").click();
  await expect(page.locator("#review-revised")).toHaveValue("");
  expect(commands).toHaveLength(2);
  expect(commands[0]).toBe(commands[1]);
  expect(commands[0]).not.toContain("ACK_ONLY_");
  const now=await setWindow(page,"16:00",received);
  const old=await page.request.post(seed.path+"/case-reviews",{data:JSON.parse(commands[0])});
  expect(old.status()).toBe(409);
  expect(old.headers()["cache-control"]).toContain("no-store");
  const head=await page.request.get(seed.path+"/case-reviews?base_rev=0&mapping_receipt="+seed.mapping.receipt);
  expect(await head.json()).toEqual(now);
});


test("C31 delayed successful review POST cannot resurrect a prediction withdrawn by the other writer",async({page})=>{
  const seed=await linked(page);
  const got=deferred(),release=deferred();
  let prior:string|null=null;
  await page.route("**/case-reviews",async route=>{
    const accepted=await route.fetch();
    expect(accepted.ok()).toBe(true);
    prior=(await accepted.json()).review_head;
    got.done();
    await release.promise;
    await route.fulfill({response:accepted});
  },{times:1});
  await page.locator("#review-first").selectOption("entry");
  await page.locator("#review-save-first").click();
  await got.promise;
  const endpoint=seed.path+"/case-reviews";
  const peer=await page.request.post(endpoint,{data:{version:1,base_rev:0,mapping_receipt:seed.mapping.receipt,
    command_id:key(),expected_parent:prior,kind:"withdraw_review",body:{}}});
  release.done();
  expect(peer.ok()).toBe(true);
  await blocked(page);
  const now=await (await page.request.get(endpoint+"?base_rev=0&mapping_receipt="+seed.mapping.receipt)).json();
  expect(now.prediction).toBeNull();
  expect(now.review_head).not.toBe(prior);
  await page.reload();
  await page.locator("#case-review-open").click();
  await expect(page.locator("#review-first")).toHaveValue("");
});

test("C13 neither a minute tie nor an offset mixed into local records establishes precedence",async({page})=>{
  const text=adverse.replace("15:56 | Pricing","15:58 | Pricing")
    .replace("16:02 | Portal","16:02 -05:00 | Portal");
  await linked(page,text);
  await setWindow(page,"16:15",received);
  const panel=page.locator("#case-review");
  await expect(panel).not.toContainText("Approval: recorded at");
  await expect(panel).toContainText("Release authority is not established");
  await expect(page.locator(asKnown)).toContainText("receipt not established");
  await withheld(page,["ACK_ONLY_","#8732"]);
});

test("C13 section draft can be discarded without resetting a saved window or disclosing later events",async({page})=>{
  await linked(page);
  await setWindow(page,"16:00",received);
  await selectView(page,"edit");
  await page.locator("#review-as-of").fill("16:10");
  await expect(page.locator("#review-unsaved")).toBeVisible();
  await expect(page.locator("#review-first")).toBeDisabled();
  await expect(page.locator("#review-as-known")).toBeDisabled();
  await page.getByRole("button",{name:"Discard section changes"}).press("Enter");
  await expect(page.locator("#review-as-of")).toHaveValue("16:00");
  await selectView(page,"as-known");
  await withheld(page,canaries);
});
