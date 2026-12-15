import {test,expect,type Page,type Download} from "@playwright/test";
import {readFile, writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {createHash, randomUUID} from "node:crypto";
import {PDFArray,PDFDocument,PDFHexString,PDFRawStream,decodePDFRawStream} from "pdf-lib";
import {entries} from "./walkZip";
import {data,offline,openPlan,run,verifyDisplay} from "./advancedWalk";
import {studioTemplate} from "../../web/src/domain/studioTemplates";
import {simulate, type Scenario} from "../../web/src/engine/simulate.mjs";
import {simulateRouted, type RoutedSpec} from "../../web/src/engine/routed.mjs";
import {fromGraphPayload, type GraphPayload} from "../../web/src/domain/snapshot";
import {projectRouted} from "../../web/src/domain/routedProjection";

test.use({trace:"off",screenshot:"off",video:"off",viewport:{width:1440,height:900}});
const marker="SYNTH_V6_REDACT";
const actor={actor:marker+"_ACTOR",reason:marker+"_WITHDRAWAL"};
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
const clean=(s:string)=>expect(s.toLowerCase().includes(marker.toLowerCase())).toBe(false);
const present=(s:string,key:string)=>expect(s.includes(key), "expected authorized artifact text").toBe(true);
const graph=async (name:string):Promise<GraphPayload>=>
  JSON.parse(await readFile("fixtures/studio/"+name+".graph.json","utf8"));

async function grantFixture(page:Page,advanced:boolean) {
  let branch:string;
  if (advanced) {
    const parent=await openPlan(page,await graph("ap-joint"));
    const next=structuredClone(parent.graph);
    data(next,"ap-translator").availableSeconds=40;
    const fork=await page.request.post("/api/branches/"+parent.id+"/fork",{data:{
      base_rev:parent.rev,child_id:"br_"+randomUUID().slice(0,12),name:marker,graph:next,
    }});
    expect(fork.status()).toBe(201);
    branch=(await fork.json()).id;
  } else {
    const inserted=await page.request.post("/api/studio/import",{
      data:JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"))});
    expect(inserted.ok()).toBeTruthy();
    branch=(await inserted.json()).branch_id;
  }
  const detail=await page.request.get("/api/branches/"+branch);
  expect(detail.ok()).toBeTruthy();
  const {blueprint_id,rev}=await detail.json();
  const bp="/api/blueprints/"+blueprint_id;
  const source=await page.request.post(bp+"/sources",{data:{
    title:marker+"_TITLE",text:marker+"_SOURCE",share_scope:"shareable",applicable_period:"June"}});
  expect(source.status()).toBe(201);
  const {id}=await source.json();
  expect(!!id).toBe(true);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toBeEnabled();
  if(await page.locator("#branch-select").inputValue()!==branch)
    await page.locator("#branch-select").selectOption(branch);
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  await page.locator(advanced?"#plan-export":"#open-export").click();
  await expect(page.locator("#walk-bundle")).toBeEnabled();
  // Instrument only the outgoing save operation. Keep browser download observation separate.
  await page.evaluate(()=>{
    const original=URL.createObjectURL.bind(URL);
    document.documentElement.dataset.walkBlobCount="0";
    URL.createObjectURL=(obj:Blob|MediaSource)=>{
      if(obj instanceof Blob) {
        const d=document.documentElement.dataset;
        d.walkBlobCount=String(Number(d.walkBlobCount)+1);
      }
      return original(obj);
    };
  });
  const downloads:Download[]=[];
  page.on("download",d=>downloads.push(d));
  const base="/api/branches/"+branch+"/studio-export/";
  const withdraw=async()=>{
    const r=await page.request.post(bp+"/withdrawals",{
      data:{...actor,subject_kind:"source",subject_id:id}});
    expect(r.status()).toBe(201);
  };
  async function noMore(n:number) {
    await page.evaluate(()=>new Promise<void>(resolve=>
      requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(page.locator("html")).toHaveAttribute("data-walk-blob-count",String(n));
    expect(downloads.length).toBe(n);
    clean(await page.locator("#walk-export").evaluate(el=>el.outerHTML));
  }
  return {base,rev,withdraw,noMore};
}
async function denied(resp:{status():number;json():Promise<any>},code:string) {
  expect(resp.status()).toBe(409);
  const payload=await resp.json();
  clean(JSON.stringify(payload));
  expect(payload.code===code).toBe(true);
  expect(["token","snapshot","released","generation_id"].some(k=>k in payload)).toBe(false);
}
for(const advanced of [false,true]) for(const point of ["prepared","rendering","rendered","downloaded"] as const)
  test("C26 "+(advanced?"joint":"ordinary")+" withdrawal after "+point,async({page})=>{
    const f=await grantFixture(page,advanced);
    const release=f.base+"release",prepare=f.base+"prepare";
    const phases:string[]=[];
    page.on("request",r=>{
      if(r.url().endsWith(prepare)) phases.push("prepare");
      if(r.url().endsWith(release)) phases.push("release");
    });
    if(point==="prepared") await page.route("**"+prepare,async route=>{
      const issued=await route.fetch();
      expect(issued.status()).toBe(200);
      await f.withdraw(); // ticket issued, render not yet started
      await route.fulfill({response:issued});
    },{times:1});
    let withdrewDuringRender=false;
    if(point==="rendering") await page.route(/\/assets\/battleCard-[^/]+\.js$/,async route=>{
      await f.withdraw(); // prepare returned; PDF import in the render Promise is still pending
      withdrewDuringRender=true;
      await route.continue();
    },{times:1});
    if(point==="rendered") await page.route("**"+release,async route=>{
      await f.withdraw(); // both bytes built, release not yet authorized
      await route.continue();
    },{times:1});
    const downloaded=point==="downloaded"?page.waitForEvent("download",{timeout:16000}):null;
    const [issued,final]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith(prepare)),
      page.waitForResponse(r=>r.url().endsWith(release)),
      page.locator("#walk-bundle").click(),
    ]);
    expect(issued.status()).toBe(200);
    expect(issued.headers()["cache-control"]).toBe("no-store");
    const t=await issued.json();
    clean(JSON.stringify(t.snapshot));
    const body=final.request().postDataJSON();
    expect(t.format==="bundle" && t.base_rev===f.rev && t.snapshot.version===(advanced?2:1) &&
      t.snapshot.comparison===(advanced?"matched":"unpaired") &&
      !!t.token && t.token===body.token && /^[a-f0-9]{64}$/.test(t.generation_id) &&
      t.generation_id===body.generation_id && Number.isFinite(Date.parse(t.expires_at))).toBe(true);
    expect(phases).toEqual(["prepare","release"]);
    expect(withdrewDuringRender).toBe(point==="rendering");
    let saved:string|null=null, before="";
    if(downloaded){
      expect(final.status()).toBe(200);
      expect((await final.json()).released).toBe(true);
      const file=await downloaded;
      expect(await file.failure()).toBeNull();
      saved=await file.path();
      const bytes=await readFile(saved);
      before=digest(bytes);
      const zip=entries(bytes);
      expect(zip.size).toBe(2);
      const html=zip.get("axiom-sim-routed.html")!.toString();
      clean(html);
      await readCard(zip.get("axiom-battle-card.pdf")!);
      expect(!html.includes(t.token) && !html.includes(t.generation_id)).toBe(true);
      await f.withdraw();
    } else {
      await denied(final,"export_blocked");
      await expect(page.locator("#walk-error")).toContainText(/blocked/i);
    }
    await f.noMore(downloaded?1:0);
    await denied(await page.request.post(release,{data:body}),"export_stale");
    const again=page.waitForResponse(r=>r.url().endsWith(prepare));
    await page.locator("#walk-simulator").click();
    await denied(await again,"export_blocked");
    await expect(page.locator("#walk-error")).toContainText(/blocked/i);
    await f.noMore(downloaded?1:0);
    expect(phases).toEqual(["prepare","release","prepare"]);
    if(saved) expect(digest(await readFile(saved))).toBe(before); // no recall claim
  });

async function readCard(bytes:Buffer) {
  const pdf=await PDFDocument.load(bytes);
  expect(pdf.getPageCount()).toBe(1);
  const p=pdf.getPage(0);
  expect(p.getSize()).toEqual({width:612,height:792});
  expect(p.node.Annots()?.size()??0).toBe(0);
  const objects=pdf.context.enumerateIndirectObjects().map(([,obj])=>obj.toString()).join("\n");
  clean(JSON.stringify([pdf.getTitle(),pdf.getSubject(),pdf.getAuthor(),pdf.getKeywords(),
    pdf.getProducer(),pdf.getCreator(),objects]));
  expect(/\/(?:URI|JavaScript|JS|Launch|OpenAction|EmbeddedFiles|GoToR|RichMedia)\b/.test(objects)).toBe(false);
  const raw=p.node.Contents(), fragments:string[]=[];
  const streams=raw instanceof PDFArray?raw.asArray().map(x=>pdf.context.lookup(x)):[raw];
  for(const s of streams) {
    if(!(s instanceof PDFRawStream)) throw Error("No vector page content");
    const ops=Buffer.from(decodePDFRawStream(s).decode()).toString();
    clean(ops);
    for(const m of ops.matchAll(/<([a-fA-F0-9]+)>\s*Tj/g))
      fragments.push(PDFHexString.of(m[1]).decodeText());
  }
  expect(fragments.length).toBeGreaterThan(0);
  const card=fragments.join(" ").replace(/\s+/g," ");
  clean(card);
  return card;
}

type Plan=Awaited<ReturnType<typeof openPlan>>;
async function bundle(page:Page,branch:Plan,comparison:"matched"|"unpaired"){
  const advanced=branch.graph.schema_version>=3;
  await page.locator(advanced?"#plan-export":"#open-export").click();
  const base="/api/branches/"+branch.id+"/studio-export/";
  const [download,a,b]=await Promise.all([page.waitForEvent("download",{timeout:16000}),
    page.waitForResponse(r=>r.url().endsWith(base+"prepare")),
    page.waitForResponse(r=>r.url().endsWith(base+"release")),
    page.locator("#walk-bundle").click()]);
  expect([a.status(),b.status()]).toEqual([200,200]);
  const ticket=await a.json(),grant=b.request().postDataJSON();
  expect(ticket.snapshot.comparison===comparison && ticket.snapshot.version===(advanced?2:1) &&
    (ticket.snapshot.before!==null)===(comparison==="matched") &&
    ticket.base_rev===branch.rev && !!ticket.token && ticket.token===grant.token &&
    !!ticket.generation_id && ticket.generation_id===grant.generation_id).toBe(true);
  clean(JSON.stringify(ticket.snapshot));
  expect(await download.failure()).toBeNull();
  const zip=entries(await readFile(await download.path()));
  expect(zip.size).toBe(2);
  const routed=branch.graph.nodes.some(n=>n.data.family==="decision");
  const name=routed?"axiom-sim-routed.html":"axiom-sim-serial.html";
  const html=zip.get(name)!.toString();
  const pdf=zip.get("axiom-battle-card.pdf")!;
  await writeFile(test.info().outputPath("axiom-battle-card.pdf"),pdf);
  const card=await readCard(pdf);
  clean(html);
  for(const secret of [ticket.token,ticket.generation_id,branch.id,branch.parent_id].filter(Boolean))
    expect(!html.includes(secret) && !card.includes(secret)).toBe(true);
  await test.info().attach("artifact-provenance",{contentType:"application/json",body:JSON.stringify({
    format:ticket.format, snapshotVersion:ticket.snapshot.version, generation:ticket.generation_id,
    currentRevision:branch.rev, parentRevision:ticket.snapshot.before ? (branch as Plan & {parent_rev?:number}).parent_rev ?? null : null,
    expiry:ticket.expires_at, snapshotHash:digest(Buffer.from(JSON.stringify(ticket.snapshot))),
    pdfHash:digest(pdf), htmlHash:digest(Buffer.from(html)),
  })});
  return {html,card,comparison};
}

test("matched 11-pool shuffle: Pool 10 is the same claim in PDF, packet and exact/slider controls",async({page,browser})=>{
  const g=await graph("ap-joint");
  const translator=data(g,"ap-translator"),secondary="d_"+marker;
  Object.assign(translator,{title:marker+"_HIDDEN",resourceId:secondary});
  data(g,"ap-sign").extraResources![0].resourceId=secondary;
  const seed=g.nodes.find(n=>n.id==="ap-translator")!;
  for(let i=1;i<=7;i++) {
    const spare=structuredClone(seed);
    spare.id="auxiliary-"+i;
    Object.assign(spare.data,{title:marker+"_LABEL"+i,resourceId:i===6?"\u{10000}"+marker:i===7?"\uE000"+marker:"zz_"+marker+"_"+i,availableSeconds:700+i});
    spare.position={x:800+i*280,y:780};
    g.nodes.push(spare);
  }
  // Raw lexical order: clerk, d_..., reviewer, signer, zz_1..7.
  // Alias lexical order: p1, p10, p11, p2, p3..9. Array order must not decide identity.
  g.nodes.reverse();
  g.edges.reverse();
  const parent=await openPlan(page,g);
  const changed=structuredClone(g);
  data(changed,"ap-translator").availableSeconds=40;
  const response=await page.request.post("/api/branches/"+parent.id+"/fork",{data:{
    base_rev:parent.rev,child_id:"br_"+randomUUID().slice(0,12),name:marker,graph:changed,
  }});
  expect(response.status(),response.ok()?"":await response.text()).toBe(201);
  const child:Plan=await response.json();
  await page.reload();
  await expect(page.locator("#branch-select")).toBeEnabled();
  await page.locator("#branch-select").selectOption(child.id);
  await expect(page.locator("#plan-export")).toBeEnabled();
  const artifact=await bundle(page,child,"matched");
  present(artifact.card,"Pool 10 capacity: 20 s to 40 s");
  present(artifact.card,"9 to 10 completed");
  await offline(browser,artifact,child,parent,async(p,packet)=>{
    const a=packet.current,b=packet.before!;
    if(a.engineVersion!=="routed-week/3"||b.engineVersion!=="routed-week/3") throw Error("Wrong engine");
    const sign=a.decisions[1].arms.exception.steps[0];
    expect(sign.poolId).toBe("p2");
    expect(sign.extraResources![0].resourceId).toBe("p10");
    expect(b.decisions[1].arms.exception.steps[0].extraResources![0].resourceId).toBe("p10");
    expect(sign.extraResources![0].rateCentsPerHour).toBe(3600);
    expect(a.pools.find(x=>x.id==="p2")?.rateCentsPerHour).toBe(4200);
    const used=(s:typeof a|typeof b)=>Object.fromEntries(s.pools.map(x=>[x.id,x.availableSeconds]));
    expect(used(b)).toEqual({p1:1200,p10:20,p11:1140,p2:120,p3:701,p4:702,p5:703,p6:704,p7:705,p8:706,p9:707});
    expect(used(a)).toEqual({...used(b),p10:40});
    const slider=p.locator("#capacity-p10"), exact=p.locator("#capacity-p10-exact");
    await expect(slider).toHaveAccessibleName(/Pool 10\b/);
    await expect(exact).toHaveAccessibleName(/Pool 10\b/);
    await expect(slider).toHaveValue("40");
    await slider.press("ArrowLeft");
    await expect(exact).toHaveValue("39");
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#saved")).toHaveText("10 / 10");
    await expect(p.locator("#served")).toHaveText("9 / 10");
    const changed=structuredClone(a);
    changed.pools.find(x=>x.id==="p10")!.availableSeconds=39;
    await verifyDisplay(p,changed);
    await p.locator("#case-ordinal").fill("10");
    const debit=p.locator("#case-debits [data-status='deferred'][data-pool='p10']");
    await expect(debit).toHaveAttribute("data-required","20");
    await expect(debit).toHaveAttribute("data-remaining","19");
    await expect(debit).toHaveAttribute("data-charged","0");
    await expect(p.locator("#case-debits [data-status='withheld'][data-pool='p2']")).toHaveAttribute("data-charged","0");
    await exact.fill("40");
    await expect(slider).toHaveValue("40");
    await verifyDisplay(p,a);
    await expect(p.locator("#capacity-p2-exact")).toHaveValue("120");
    clean(await p.locator("body").ariaSnapshot());
    clean(await p.content());
  });
});

for(const alpha of ["fail","pass"] as const)
  test("a global refusal tie preserves raw order on either side of delivery_window: alpha "+alpha,async({page,browser})=>{
    const g=await graph("bike-joint"), demand=data(g,"bike-orders");
    for(const {data:d} of g.nodes) {
      d.detail=marker+"_EVIDENCE</script>";
      d.actor=marker+"_OWNER";
      if(d.observedCases) {
        d.observedCases[0].id=marker+"_RECORD";
        for(const row of d.observedCases) row.source=marker+"_ROW";
      }
    }
    data(g,"bike-safety").retryEvents![0].caseId=marker+"_RECORD";
    Object.assign(demand,{promisedDays:3,buyerMaxDays:1,gates:[
      {id:"z_"+marker,state:"fail",reviewer:marker+"_LAST"},
      {id:"alpha_"+marker,state:alpha,reviewer:marker+"_FIRST"},
    ]});
    const current=await openPlan(page,g);
    const artifact=await bundle(page,current,"unpaired");
    await offline(browser,artifact,current,null,async(p,packet)=>{
      const s=packet.current;
      const winner=alpha==="fail"?"a1":"delivery_window";
      expect(s.gates.find(x=>x.id==="delivery_window")?.state).toBe("fail");
      expect(s.gates.find(x=>x.id==="a1")?.state).toBe(alpha);
      const t=run(s).trace[0];
      expect([t.gateId,t.disposition]).toEqual([winner,"rejected"]);
      await p.locator("#case-ordinal").fill("1");
      await expect(p.locator("#case-disposition")).toHaveText(/rejected/i);
      expect(artifact.card).toMatch(/Authority refused|No authority to proceed/);
      clean(JSON.stringify(packet));
      clean(await p.locator("body").ariaSnapshot());
      clean(await p.content());
    });
  });

async function openOrdinary(page:Page, graph:GraphPayload, payload?:ReturnType<typeof studioTemplate>):Promise<Plan> {
  const fixture=payload ?? JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const imported=await page.request.post("/api/studio/import",{data:fixture});
  expect(imported.status(),imported.ok()?"":await imported.text()).toBe(201);
  const {branch_id,rev}=await imported.json();
  const path="/api/branches/"+branch_id;
  const saved=await page.request.put(path,{data:{base_rev:rev,graph}});
  expect(saved.status(),saved.ok()?"":await saved.text()).toBe(200);
  const branch=await page.request.get(path);
  expect(branch.status()).toBe(200);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#open-export")).toBeEnabled();
  return branch.json();
}

test("ordinary shuffled 11 pools: duplicate Reviewer time labels must not name different controls as one pool",async({page,browser})=>{
  const {graph:g}:{graph:GraphPayload}=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const template=g.nodes.find(n=>n.id==="ap-reviewer")!;
  for(let i=1;i<=9;i++){
    const extra=structuredClone(template);
    extra.id="spare-pool-"+i;
    Object.assign(extra.data,{title:i===1?"Reviewer time":marker+"_LABEL"+i,
      resourceId:i===8?"\u{10000}"+marker:i===9?"\uE000"+marker:"x_"+marker+"_"+i,availableSeconds:700+i});
    extra.position={x:800+i*280,y:780};
    g.nodes.push(extra);
  }
  g.nodes.reverse();
  g.edges.reverse();
  const branch=await openOrdinary(page,g);
  const artifact=await bundle(page,branch,"unpaired");
  const path=test.info().outputPath("axiom-sim-routed.html");
  await writeFile(path,artifact.html);
  const context=await browser.newContext({offline:true,serviceWorkers:"block"});
  try{
    const local=pathToFileURL(path).href, unexpected:string[]=[];
    context.on("request",r=>{if(r.url()!==local||r.resourceType()!=="document") unexpected.push(r.url());});
    const p=await context.newPage();
    p.on("pageerror",e=>unexpected.push(e.message));
    p.on("websocket",s=>unexpected.push(s.url()));
    await p.goto(local);
    const packet:{current:RoutedSpec;poolNames:Record<string,string>}=JSON.parse((await p.locator("#packet").textContent())!);
    const spec=packet.current, reviewer=spec.arms.exception[0].poolId, clerk=spec.intake!.poolId;
    const bound=Object.fromEntries(spec.pools.map(row=>[row.id,[row.availableSeconds,row.rateCentsPerHour]]));
    expect(Object.keys(bound)).toHaveLength(11);
    expect(bound[reviewer]).toEqual([1140,3800]);
    expect(bound[clerk]).toEqual([1200,2200]);
    expect(reviewer).toBe("p10");
    expect(clerk).toBe("p11");
    expect(bound.p9).toEqual([701,null]);
    expect(bound.p1).toEqual([709,null]);
    expect(simulateRouted(spec).ledger.completed).toBe(9);
    await expect(p.locator("#capacity-"+reviewer+"-range")).toHaveAccessibleName("Pool 10 capacity");
    await expect(p.locator("#capacity-p9-range")).toHaveAccessibleName("Pool 9 capacity");
    // The unused duplicate does not alias the actual paid reviewer capacity.
    await p.locator("#capacity-p9").fill("702");
    await expect(p.locator("#capacity-"+reviewer)).toHaveValue("1140");
    await expect(p.locator("#served")).toContainText("9");
    await p.locator("#capacity-"+reviewer).fill("1200");
    await expect(p.locator("#served")).toContainText("10");
    clean(JSON.stringify(packet));
    clean(await p.locator("body").ariaSnapshot());
    clean(await p.content());
    expect(unexpected).toEqual([]);
    present(artifact.card,"Pool 10 load");
    expect(artifact.card.includes("Reviewer time")).toBe(false);
  } finally {await context.close();}
});

test("schema 1 serial PDF and offline control agree across shuffled supplementary pool IDs",async({page,browser})=>{
  const packet=studioTemplate({template:"service",lens:"owner_pl",prompt:marker});
  const g=structuredClone(packet.graph);
  g.schema_version=1;
  const actual=data(g,"capacity");
  Object.assign(actual,{title:"Reviewer time",availableSeconds:4000});
  Object.assign(data(g,"demand"),{requestedUnits:10});
  for(const key of ["check","finish"]) Object.assign(data(g,key),{
    activeSeconds:200, reworkBps:0,setupSeconds:0,batchSize:1,rateCentsPerHour:3600,
  });
  const original=g.nodes.find(n=>n.id==="capacity")!;
  for(let i=1;i<=10;i++){
    const extra=structuredClone(original);
    extra.id="spare-serial-"+i;
    Object.assign(extra.data,{title:i===1?"Reviewer time":marker+"_SERIAL",
      resourceId:i===9?"\u{10000}"+marker:i===10?"\uE000"+marker:"x_"+marker+"_"+i,availableSeconds:700+i});
    extra.position={x:800+i*280,y:780};
    g.nodes.push(extra);
  }
  g.nodes.reverse();
  g.edges.reverse();
  const branch=await openOrdinary(page,g,packet);
  const artifact=await bundle(page,branch,"unpaired");
  const path=test.info().outputPath("axiom-sim-serial.html");
  await writeFile(path,artifact.html);
  const context=await browser.newContext({offline:true,serviceWorkers:"block"});
  try {
    const p=await context.newPage();
    const local=pathToFileURL(path).href;
    const unexpected:string[]=[];
    context.on("request",r=>{if(r.url()!==local||r.resourceType()!=="document") unexpected.push(r.url());});
    p.on("pageerror",e=>unexpected.push(e.message));
    await p.goto(local);
    const safe:{current:Scenario}=JSON.parse((await p.locator("#packet").textContent())!);
    expect(safe.current.steps.map(({resourceId,rateCentsPerHour,activeSeconds})=>[resourceId,rateCentsPerHour,activeSeconds]))
      .toEqual([["p11",3600,200],["p11",3600,200]]);
    expect(safe.current.resources.find(x=>x.id==="p11")?.availableSeconds).toBe(4000);
    expect(safe.current.resources.find(x=>x.id==="p1")?.availableSeconds).toBe(710);
    expect(simulate(safe.current).feasible?.units).toBe(10);
    await expect(p.locator("#capacity-p11-range")).toHaveAccessibleName("Pool 11 capacity");
    await expect(p.locator("#served")).toHaveText("10 / 10");
    await p.locator("#capacity-p11").fill("3999");
    await expect(p.locator("#served")).toHaveText("9 / 10");
    clean(await p.locator("body").ariaSnapshot());
    clean(await p.content());
    expect(unexpected).toEqual([]);
    present(artifact.card,"Pool 11 load");
  } finally {await context.close();}
});

test("schema 3 offline signer controls retain binding and refusal at 119 seconds across 11 pools",async({page,browser})=>{
  const g=await graph("ap-plan");
  data(g,"ap-approval").gates![0].state="pass";
  const original=g.nodes.find(n=>n.id==="ap-signer")!;
  original.data.title=marker+"_SIGNER";
  data(g,"ap-signer").availableSeconds=120;
  for(let i=1;i<=8;i++){
    const extra=structuredClone(original);
    extra.id="spare-plan-"+i;
    Object.assign(extra.data,{title:marker+"_LABEL"+i,resourceId:i===7?"\u{10000}"+marker:i===8?"\uE000"+marker:
      "x_"+marker+"_"+i,availableSeconds:800+i});
    extra.position={x:800+i*280,y:780};
    g.nodes.push(extra);
  }
  g.nodes.reverse();
  g.edges.reverse();
  const branch=await openPlan(page,g);
  const artifact=await bundle(page,branch,"unpaired");
  await offline(browser,artifact,branch,null,async(p,packet)=>{
    const spec=packet.current;
    expect(spec.engineVersion).toBe("routed-week/2");
    expect(spec.decisions[1].arms.exception.steps[0].poolId).toBe("p11");
    const signer=spec.pools.find(x=>x.id==="p11")!;
    expect([signer.availableSeconds,signer.rateCentsPerHour]).toEqual([120,4200]);
    expect(spec.pools.find(x=>x.id==="p8")?.availableSeconds).toBe(807);
    expect(spec.pools.find(x=>x.id==="p9")?.availableSeconds).toBe(808);
    expect(run(spec).ledger.completed).toBe(10);
    const slider=p.locator("#capacity-p11"), exact=p.locator("#capacity-p11-exact");
    await expect(slider).toHaveAccessibleName(/Pool 11\b/);
    await slider.press("ArrowLeft");
    await expect(exact).toHaveValue("119");
    await expect(p.locator("#served")).toHaveText("9 / 10");
    await p.locator("#case-ordinal").fill("10");
    const debit=p.locator("#case-debits [data-status='deferred'][data-pool='p11']");
    await expect(debit).toHaveAttribute("data-required","60");
    await expect(debit).toHaveAttribute("data-remaining","59");
    await expect(debit).toHaveAttribute("data-charged","0");
    clean(await p.locator("body").ariaSnapshot());
    clean(await p.content());
  });
});

test("ordinary offline first refusal tracks the raw tie before reserved delivery",async({page})=>{
  const fixture=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const g:GraphPayload=fixture.graph;
  Object.assign(data(g,"ap-demand"),{promisedDays:3,buyerMaxDays:1,gates:[
    {id:"z_"+marker,state:"fail"},
    {id:"alpha_"+marker,state:"fail"},
  ]});
  const branch=await openOrdinary(page,g);
  const response=page.waitForResponse(r=>r.url().endsWith("/studio-export/prepare"));
  const artifact=await bundle(page,branch,"unpaired");
  const {snapshot}:( {snapshot:{current:{graph:GraphPayload}}} )=await (await response).json();
  const gates=snapshot.current.graph.nodes.find(n=>n.data.family==="demand")!.data.gates!;
  const alpha=gates[1].id;
  expect(alpha < "delivery_window" && "delivery_window" < gates[0].id).toBe(true);
  const packet=JSON.parse(artifact.html.match(/<script id="packet" type="application\/json">([^<]*)<\/script>/)![1]) as {current:RoutedSpec};
  const orderNames=[alpha,"delivery_window",gates[0].id];
  expect(orderNames).toEqual([...orderNames].sort());
  expect(packet.current.requiredGates).toHaveLength(3);
  const raw=fromGraphPayload(g);
  const original=simulateRouted(projectRouted(raw.nodes,raw.edges).spec!);
  const exported=simulateRouted(packet.current);
  expect(original.trace[0].rejectedAt).toBe("alpha_"+marker);
  expect(exported.trace[0].rejectedAt).toBe(packet.current.requiredGates![0]);
  // Only the nine that reach release are rejected: the last case still defers
  // at the reviewer capacity, independently of which authorization lost.
  expect([original.ledger.rejected,original.ledger.deferred,original.ledger.completed]).toEqual([9,1,0]);
  expect(exported.trace.map(row=>row.disposition)).toEqual(original.trace.map(row=>row.disposition));
  clean(JSON.stringify(packet));
});

test("ordinary matched reorder preserves pool identity on both maps and never compares different bottlenecks",async({page,browser})=>{
  const fixture=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const g:GraphPayload=fixture.graph;
  data(g,"ap-clerk").title=marker+"_CLERK";
  data(g,"ap-reviewer").title=marker+"_REVIEWER";
  const parent=await openOrdinary(page,g);
  const childGraph=structuredClone(g);
  childGraph.nodes.reverse();
  childGraph.edges.reverse();
  data(childGraph,"ap-clerk").availableSeconds=450;
  const fork=await page.request.post("/api/branches/"+parent.id+"/fork",{data:{
    base_rev:parent.rev,child_id:"br_"+randomUUID().slice(0,12),name:marker,graph:childGraph,
  }});
  expect(fork.status()).toBe(201);
  const child:Plan=await fork.json();
  expect(child.parent_id).toBe(parent.id);
  await page.reload();
  await page.locator("#branch-select").selectOption(child.id);
  const artifact=await bundle(page,child,"matched");
  const path=test.info().outputPath("axiom-sim-routed.html");
  await writeFile(path,artifact.html);
  const context=await browser.newContext({offline:true,serviceWorkers:"block"});
  try {
    const p=await context.newPage(), local=pathToFileURL(path).href, unexpected:string[]=[];
    context.on("request",r=>{if(r.url()!==local||r.resourceType()!=="document") unexpected.push(r.url());});
    p.on("pageerror",e=>unexpected.push(e.message));
    await p.goto(local);
    const packet:{current:RoutedSpec;before:RoutedSpec}=JSON.parse((await p.locator("#packet").textContent())!);
    for (const [spec, clerkCapacity, clerkUsed, reviewerUsed] of [
      [packet.before,1200,600,840], [packet.current,450,420,420],
    ] as const) {
      expect(spec.intake?.poolId).toBe("p2");
      expect(spec.arms.exception[0].poolId).toBe("p1");
      const result=simulateRouted(spec);
      const pools=Object.fromEntries(result.ledger.pools.map(r=>[r.id,[r.availableSeconds,r.rateCentsPerHour,r.usedSeconds]]));
      expect(pools).toEqual({p1:[1140,3800,reviewerUsed],p2:[clerkCapacity,2200,clerkUsed]});
    }
    await expect(p.locator("#capacity-p1")).toHaveAccessibleName("Pool 1 capacity");
    await expect(p.locator("#capacity-p2")).toHaveAccessibleName("Pool 2 capacity");
    await expect(p.locator("#capacity-p1")).toHaveValue("1140");
    await expect(p.locator("#capacity-p2")).toHaveValue("450");
    await expect(p.locator("#before")).toHaveText("9 / 10");
    await expect(p.locator("#served")).toHaveText("7 / 10");
    clean(await p.locator("body").ariaSnapshot());
    expect(unexpected).toEqual([]);
  } finally {await context.close();}
  // Distinct pools happen to receive the same legacy per-side ordinal. The
  // reviewer remains pool 1 on the before map; two different metrics get no delta.
  present(artifact.card,"Before Pool 1 105.26%");
  present(artifact.card,"After Pool 2 133.33%");
  present(artifact.card,"Pool 2 load 133.33% Measure changed");
  present(artifact.card,"Pool 1 demand 1,200 s Before: 1,200 s");
  expect(artifact.card.includes("Pool 2 load 133.33% Before: 105.26%")).toBe(false);
});
