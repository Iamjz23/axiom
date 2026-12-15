import {expect,test,type Download} from "@playwright/test";
import {randomUUID,createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {archive,data} from "./advancedWalk";
import {entries} from "./walkZip";

test.use({trace:"off",video:"off",screenshot:"off",viewport:{width:1440,height:900}});
const sha=(b:Buffer)=>createHash("sha256").update(b).digest("hex");

test("V6 C26 same-total displacement: one authorized offline packet; queued release gets no second file after withdrawal",async({page,browser})=>{
  const seed=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  data(seed.graph,"ap-demand").requestedUnits=2;
  Object.assign(data(seed.graph,"ap-split"),{standardCases:1,exceptionCases:1,missingCases:0});
  data(seed.graph,"ap-reviewer").availableSeconds=180;
  data(seed.graph,"ap-standard").activeSeconds=180;
  data(seed.graph,"ap-exception").activeSeconds=180;
  const first=await page.request.post("/api/studio/import",{data:seed});
  expect(first.status()).toBe(201);
  const parent=(await first.json()).branch_id;
  const v=structuredClone(seed.graph);
  // Case 1 cannot take even one step from the remaining reviewer pool.
  // Case 2 then fits. The baseline did the opposite at the same total.
  data(v,"ap-standard").activeSeconds=181;
  data(v,"ap-exception").activeSeconds=60;
  const marker="V6_SYNTHETIC_NOT_IN_ARTIFACT_"+randomUUID();
  const fork=await page.request.post("/api/branches/"+parent+"/fork",{data:{
    base_rev:0,child_id:"br_"+randomUUID().slice(0,12),name:marker,graph:v}});
  expect(fork.status(),fork.ok()?"":await fork.text()).toBe(201);
  const id=(await fork.json()).id;
  const saved=await (await page.request.get("/api/branches/"+id)).json();
  const bp="/api/blueprints/"+saved.blueprint_id;
  const source=await page.request.post(bp+"/sources",{data:{title:marker,text:marker,share_scope:"shareable"}});
  expect(source.status()).toBe(201);
  const sourceId=(await source.json()).id;
  await page.goto("/");
  await page.locator("#branch-select").selectOption(id);
  await expect(page.locator("#branch-select")).toHaveValue(id);
  const good=await archive(page,saved,"matched",true);
  expect(good.card).toContain("1 gained (#2), 1 lost (#1)");
  expect(good.card+good.html).not.toContain(marker);
  expect(good.card+good.html).not.toContain(sourceId);
  expect(good.card).toContain("Not measured savings");
  expect(good.card.replace(/No winner is implied\.|Not measured savings/gi,"")).not.toMatch(/winner|savings|minutes saved/i);
  const file=test.info().outputPath("v6-original-allowed.html");
  await writeFile(file,good.html);
  const original=sha(await readFile(file));

  const received:Download[]=[];
  page.on("download",d=>received.push(d));
  await page.evaluate(()=>{
    let blobs=0;
    const original=URL.createObjectURL.bind(URL);
    const exposed=globalThis as typeof globalThis & {walkV6BlobCount?:()=>number};
    exposed.walkV6BlobCount=()=>blobs;
    URL.createObjectURL=(arg:Blob|MediaSource)=>{if(arg instanceof Blob)blobs++;return original(arg);};
  });
  const relative="/api/branches/"+id+"/studio-export/";
  const requests:string[]=[];
  page.on("request",r=>{if(r.url().includes(relative))requests.push(r.url().split("/").at(-1)!);});
  let issued=false;
  await page.route("**"+relative+"release",async route=>{
    expect(issued).toBe(true);
    const withdrawal=await page.request.post(bp+"/withdrawals",{data:{
      subject_kind:"source",subject_id:sourceId,reason:marker+" WITHDRAWN",actor:"Fixture authority"}});
    expect(withdrawal.status()).toBe(201);
    return route.continue();
  },{times:1});
  await page.route("**"+relative+"prepare",async route=>{
    const r=await route.fetch();expect(r.status()).toBe(200);
    issued=true;
    return route.fulfill({response:r});
  },{times:1});
  const [response]=await Promise.all([
    page.waitForResponse(r=>r.url().endsWith(relative+"release")),
    page.locator("#walk-bundle").click(),
  ]);
  expect(response.status()).toBe(409);
  const rejected=await response.json();
  expect(rejected).toMatchObject({code:"export_blocked"});
  expect(JSON.stringify(rejected)).not.toContain(marker);
  expect(requests).toEqual(["prepare","release"]);
  await expect(page.locator("#walk-error")).toContainText(/blocked/i);
  await expect(page.locator("#walk-export")).not.toContainText(marker);
  const repeat=await page.request.post(relative+"release",{data:response.request().postDataJSON()});
  expect(repeat.status()).toBe(409);
  expect(await repeat.text()).not.toContain(marker);
  expect(await page.evaluate(()=>(globalThis as any).walkV6BlobCount())).toBe(0);
  expect(received).toHaveLength(0);
  expect(sha(await readFile(file))).toBe(original);
  const ctx=await browser.newContext({offline:true,serviceWorkers:"block"});
  try{
    const expected=pathToFileURL(file).href;
    const paths:string[]=[];
    ctx.on("request",r=>paths.push(r.url()));
    const p=await ctx.newPage();
    p.on("pageerror",e=>paths.push(e.message));
    await p.goto(expected);
    await expect(p.locator("#comparison")).toHaveAttribute("data-comparison","matched");
    await expect(p.locator("#before")).toHaveText("1 / 2");
    await expect(p.locator("#served")).toHaveText("1 / 2");
    await expect(p.locator("#completion-movement")).toHaveText("1 gained, 1 lost");
    for(const [n,before,after] of [[1,"completed","deferred"],[2,"deferred","completed"]] as const){
      await p.locator("#case-ordinal").fill(String(n));
      await expect(p.locator("#case-before")).toHaveText(before);
      await expect(p.locator("#case-disposition")).toHaveText(after);
    }
    expect(paths).toEqual([expected]);
  }finally{await ctx.close();}
  // Fresh output is allowed only if the already-withdrawn source cannot
  // participate. Nothing from that source can be recovered from a new file.
  const next=await page.request.post(relative+"prepare",{data:{base_rev:saved.rev,format:"bundle"}});
  const nextText=await next.text();
  expect(nextText).not.toContain(marker);
  expect(nextText).not.toContain(sourceId);
  if(next.ok()){
    await page.reload();
    await page.locator("#branch-select").selectOption(id);
    await page.locator("#open-export").click();
    const zipPromise=page.waitForEvent("download");
    await page.locator("#walk-bundle").click();
    const zip=entries(await readFile(await (await zipPromise).path()));
    for(const contents of zip.values()) {
      expect(contents.includes(Buffer.from(marker))).toBe(false);
      expect(contents.includes(Buffer.from(sourceId))).toBe(false);
    }
  }else expect(next.status()).toBe(409);
});
