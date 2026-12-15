import { expect, test, type Browser, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFHexString, PDFRawStream } from "pdf-lib";
import { projectPlan, projectVectorPlan } from "../../web/src/domain/planProjection";
import { fromBoardPayload, type GraphPayload } from "../../web/src/domain/snapshot";
import { simulatePlan, simulateVectorPlan, type PlanSpec, type VectorSpec } from "../../web/src/engine/routedPlan.mjs";
import { entries } from "./walkZip";

type Branch = { id:string; rev:number; graph:GraphPayload; parent_id:string };
type Comparison = "matched"|"unpaired";
type Spec = PlanSpec|VectorSpec;
type Packet = {version:2;engine:string;engineSha256:string;current:Spec;before:Spec|null;comparison:Comparison};
type Ticket = {token:string;generation_id:string;snapshot:{version:number;comparison:Comparison;before:object|null}};
type Ledger = ReturnType<typeof run>["ledger"];
export const canary = "LOCAL_ONLY_NOT_IN_WALK";
export const data = (g:GraphPayload,id:string) => g.nodes.find(n=>n.id===id)!.data;
const fixture = async (name:string) => JSON.parse(await readFile("fixtures/studio/"+name+".json","utf8"));
const pdfFile="axiom-battle-card.pdf", htmlFile="axiom-sim-routed.html";
const hash = (s:string) => createHash("sha256").update(s).digest("base64");

async function load(page:Page,id:string):Promise<Branch> {
  const response=await page.request.get("/api/branches/"+id);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

/** Real, isolated import and one declared upgrade at a time. No state injection. */
export async function openPlan(page:Page, graph:GraphPayload) {
  const start=await page.request.post("/api/studio/import",{data:await fixture("ap.axiom")});
  expect(start.ok()).toBeTruthy();
  let id=(await start.json()).branch_id;
  for(let version=3;version<=graph.schema_version;version++) {
    const body={base_rev:0,child_id:"br_"+randomUUID().slice(0,12),name:canary+" "+version,
      upgrade:"routed-week/"+(version-1),graph:version===graph.schema_version ? graph : await fixture("ap-plan.graph")};
    const response=await page.request.post("/api/branches/"+id+"/fork",{data:body});
    expect(response.status(),response.ok()?"":await response.text()).toBe(201);
    id=(await response.json()).id;
  }
  await page.goto("/");
  const select=page.locator("#branch-select");
  await expect(select).toBeEnabled();
  await select.selectOption(id);
  await expect(select).toHaveValue(id);
  await expect(page.locator("#plan-export")).toBeEnabled();
  return load(page,id);
}

export async function saveHypothesis(page:Page,parent:Branch) {
  const pending=page.waitForResponse(r=>r.request().method()==="POST" && r.url().endsWith("/api/branches/"+parent.id+"/fork"));
  await page.locator("#plan-fork-variant").click();
  const response=await pending;
  expect(response.status()).toBe(201);
  expect(response.request().postDataJSON()).not.toHaveProperty("upgrade");
  const {id}=await response.json();
  await expect(page.locator("#branch-select")).toHaveValue(id);
  const child=await load(page,id);
  expect(child.parent_id).toBe(parent.id);
  expect(child.graph.schema_version).toBe(parent.graph.schema_version);
  expect((await load(page,parent.id)).graph).toEqual(parent.graph);
  return child;
}

async function download(page:Page,branch:Branch,format:"bundle"|"battle_card"|"simulator") {
  const advanced = branch.graph.schema_version >= 3;
  if(!await page.locator("#walk-export").isVisible()) await page.locator(advanced ? "#plan-export" : "#open-export").click();
  const url="/api/branches/"+branch.id+"/studio-export/";
  const calls:string[]=[];
  const watch=(r:import("@playwright/test").Request)=>{if(r.url().includes(url)) calls.push(r.url().split("/").at(-1)!);};
  page.on("request",watch);
  try {
    const [file,prepare,release]=await Promise.all([
      page.waitForEvent("download",{timeout:16000}),
      page.waitForResponse(r=>r.url().endsWith(url+"prepare")),
      page.waitForResponse(r=>r.url().endsWith(url+"release")),
      page.locator("#walk-"+format.replace("_","-")).click(),
    ]);
    expect(calls).toEqual(["prepare","release"]);
    expect(prepare.status()).toBe(200);
    expect(release.status()).toBe(200);
    const body={base_rev:branch.rev,format,...(advanced ? {snapshot_version:2} : {})};
    expect(prepare.request().postDataJSON()).toEqual(body);
    const ticket:Ticket=await prepare.json();
    expect(ticket.snapshot.version).toBe(advanced ? 2 : 1);
    expect(ticket.snapshot.before == null).toBe(ticket.snapshot.comparison !== "matched");
    expect(release.request().postDataJSON()).toEqual({...body,token:ticket.token,generation_id:ticket.generation_id});
    expect((await release.json()).released).toBe(true);
    expect(file.suggestedFilename()).toBe(({bundle:"axiom-walk-in.zip",battle_card:pdfFile,simulator:htmlFile})[format]);
    expect(await file.failure()).toBeNull();
    return {ticket,bytes:await readFile(await file.path())};
  } finally { page.off("request",watch); }
}

async function decodeCard(bytes:Buffer) {
  const pdf=await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getTitle()).toBe("AXIOM | Executive Battle Card");
  const page=pdf.getPage(0);
  expect(page.getSize()).toEqual({width:612,height:792});
  expect(page.node.Annots()?.size()??0).toBe(0);
  const objects=pdf.context.enumerateIndirectObjects().map(([,v])=>v.toString()).join("\n");
  expect(objects).not.toMatch(/\/(?:URI|JavaScript|JS|Launch|OpenAction|EmbeddedFiles|GoToR|RichMedia)\b/);
  const contents=page.node.Contents();
  const streams=contents instanceof PDFArray ? contents.asArray().map(ref=>pdf.context.lookup(ref)) : [contents];
  const text:string[]=[];
  for(const stream of streams) {
    if(!(stream instanceof PDFRawStream)) throw Error("Expected vector page content");
    const ops=Buffer.from(decodePDFRawStream(stream).decode()).toString();
    for(const m of ops.matchAll(/<([a-fA-F0-9]+)>\s*Tj/g)) text.push(PDFHexString.of(m[1]).decodeText());
  }
  return {objects,text:text.join(" ")};
}

export async function archive(page:Page, branch:Branch, comparison:Comparison, individual=false) {
  const release=await download(page,branch,"bundle");
  expect(release.ticket.snapshot.comparison).toBe(comparison);
  const zip=entries(release.bytes);
  expect([...zip.keys()].sort()).toEqual([pdfFile,htmlFile]);
  const card=await decodeCard(zip.get(pdfFile)!);
  const html=zip.get(htmlFile)!.toString();
  const secrets=[canary,branch.id,branch.parent_id,release.ticket.token,release.ticket.generation_id,
    "ap-approval","authorized_release","bike-safety","qualified_inspection","bike-Z","AP reviewer"];
  for(const secret of secrets) {
    expect(JSON.stringify(release.ticket.snapshot).includes(secret)).toBe(false);
    expect(release.bytes.includes(Buffer.from(secret))).toBe(false);
    expect((card.objects+card.text).includes(secret)).toBe(false);
  }
  if(individual) for(const format of ["battle_card","simulator"] as const){
    const {ticket,bytes}=await download(page,branch,format);
    expect(ticket.generation_id).toBe(release.ticket.generation_id);
    expect(ticket.snapshot).toEqual(release.ticket.snapshot);
    expect(bytes.equals(zip.get(format==="simulator"?htmlFile:pdfFile)!)).toBe(true);
  }
  return {html,card:card.text,comparison};
}

export function run(spec:Spec) {
  return spec.engineVersion==="routed-week/3" ? simulateVectorPlan(spec) : simulatePlan(spec);
}
function original(branch:Branch) {
  const {nodes,edges,requestedUnits}=fromBoardPayload(branch.graph);
  const plan=branch.graph.schema_version===3 ? projectPlan(nodes,edges,requestedUnits) : projectVectorPlan(nodes,edges,requestedUnits);
  expect(plan.issues).toEqual([]);
  return run(plan.spec!);
}

// Compare *pre*-alias engine output to the exported engine's actual result.
// Ignore only rewritten IDs and human labels. All ordered case impacts, pool
// time claims and retry outcomes must survive projection, even for large runs.
function profile(result:ReturnType<typeof run>) {
  const {pools,...ledger}=result.ledger;
  const traces=result.trace.map(t=>[t.ordinal,t.basis,t.first,t.second,t.disposition,
    t.attempts.map(a=>[a.requiredSeconds,a.remainingSeconds,a.chargedSeconds,a.status]),
    "visits" in t ? t.visits.map(v=>[v.attempt,v.trigger,v.outcome]) : null]);
  return {...ledger,pools:pools.map(({id,...amounts})=>JSON.stringify(amounts)).sort(),trace:hash(JSON.stringify(traces))};
}
function parity(spec:Spec,branch:Branch) {
  expect(spec.engineVersion).toBe("routed-week/"+(branch.graph.schema_version-1));
  expect(spec.cases.every((c,i)=>c.id==="c"+(i+1))).toBe(true);
  expect(spec.pools.every(p=>/^p\d+$/.test(p.id))).toBe(true);
  const result=run(spec);
  expect(profile(result)).toEqual(profile(original(branch)));
}
const num=(v:number|bigint)=>v.toLocaleString("en-CA");
function amount(value:string|null) {
  if(value==null) return "Unknown";
  const cents = BigInt(value), magnitude=cents<0n?-cents:cents;
  return (cents<0n?"-":"")+"CAD "+num(magnitude/100n)+"."+String(magnitude%100n).padStart(2,"0");
}
function served(l:Ledger) {
  return (l.completedKnown?num(l.completed):num(l.completedBounds.min)+"-"+num(l.completedBounds.max))+" / "+num(l.arrived);
}
export async function verifyDisplay(page:Page,spec:Spec) {
  const {ledger:l}=run(spec);
  const rows={served:served(l),held:num(l.held),deferred:num(l.deferred),rejected:num(l.rejected),
    unresolved:num(l.capacityUnknown),revenue:amount(l.revenueCents),contribution:amount(l.contributionCents),
    labour:amount(l.labourCents),...("retryAttempts" in l ? {"retry-attempts":num(l.retryAttempts),
      "retry-exhausted":num(l.retryExhausted),"retry-unconfirmed":num(l.retryUnconfirmed)}:{})};
  for(const [id,value] of Object.entries(rows)) await expect(page.locator("#"+id)).toHaveText(value);
  for(const pool of l.pools){
    const available=pool.availableSeconds===null?"Unknown":num(pool.availableSeconds)+" s";
    await expect(page.locator("#load-"+pool.id)).toHaveText(num(pool.demandSeconds)+" s / "+available);
    await expect(page.locator("#used-"+pool.id)).toHaveText(num(pool.usedSeconds)+" s");
  }
}
export async function offline(browser:Browser,artifact:Awaited<ReturnType<typeof archive>>,branch:Branch,
  before:Branch|null,check:(p:Page,packet:Packet)=>Promise<void>) {
  const {html,comparison}=artifact;
  const path=test.info().outputPath(htmlFile);
  await writeFile(path,html);
  const context=await browser.newContext({offline:true,serviceWorkers:"block"});
  try {
    const blocked:string[]=[];
    const allowed=[path,test.info().outputPath("changed-event.html")].map(f=>pathToFileURL(f).href);
    context.on("request",r=>{if(!allowed.includes(r.url()) || r.resourceType()!=="document") blocked.push(r.url());});
    const p=await context.newPage();
    p.on("pageerror",err=>blocked.push(err.message));
    p.on("console",e=>{if(e.type()==="error") blocked.push(e.text());});
    p.on("websocket",ws=>blocked.push(ws.url()));
    await p.goto(pathToFileURL(path).href);
    await expect(p.locator("#served")).toBeVisible();
    const packet:Packet=JSON.parse((await p.locator("#packet").textContent())!);
    const engine=(await readFile("web/src/engine/routedPlan.mjs","utf8")).replace(/\r\n?/g,"\n");
    expect(html.includes(engine)).toBe(true);
    expect(packet.engineSha256).toBe(hash(engine));
    expect(packet.engine).toBe(packet.current.engineVersion);
    expect(packet.version).toBe(2);
    expect(packet.comparison).toBe(comparison);
    await expect(p.locator("#comparison")).toHaveAttribute("data-comparison",comparison);
    parity(packet.current,branch);
    if(before) {
      expect(packet.before).not.toBeNull();
      parity(packet.before!,before);
      await expect(p.locator("#before")).toHaveText(served(run(packet.before!).ledger));
    } else {
      expect(packet.before).toBeNull();
      await expect(p.locator("#delta-completed")).toHaveCount(0);
    }
    await verifyDisplay(p,packet.current);
    await check(p,packet);
    expect(blocked).toEqual([]);
  } finally {await context.close();}
}
