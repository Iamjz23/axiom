import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";
import { join } from "node:path";
import { Q47 } from "./q47";

test.use({ viewport: {width:1280,height:799}, reducedMotion:"reduce" });

async function injector(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  return page.locator("#studio-prompt");
}

test("a 1,534-character event sheet is a private source, never a 120-character AI topic", async ({page}) => {
  const prompt = await injector(page);
  const posts:{path:string;body:any}[] = [];
  page.on("request", r => {
    if (r.method()==="POST") posts.push({path:new URL(r.url()).pathname,body:r.postDataJSON()});
  });
  expect(Q47.length).toBe(1534);
  await prompt.fill(Q47);
  await expect(prompt).toHaveValue(Q47);
  await expect(page.locator("#case-size")).toContainText("1,534");
  await expect(page.locator("#case-size")).toContainText(Buffer.byteLength(Q47).toLocaleString("en-CA"));
  await expect(page.locator("#studio-deconstruct")).toHaveCount(0);
  await page.locator("#case-title").fill("Friday quote check");
  expect(posts).toEqual([]);
  const response = page.waitForResponse(r=>r.url().endsWith("/api/case-intake"));
  await page.locator("#case-save").press("Enter");
  await expect(page.locator("#case-receipt")).toBeVisible();
  expect(posts.some(p => p.path.endsWith("/deconstruct"))).toBeFalsy();
  const writes=posts.filter(p=>p.path==="/api/case-intake");
  expect(writes).toHaveLength(1);
  expect(writes[0].body).toMatchObject({text:Q47,title:"Friday quote check"});
  expect(posts.filter(p=>p.path!=="/api/case-intake").every(p=>!JSON.stringify(p.body).includes("Q47"))).toBe(true);
  const {source_id}=await (await response).json();
  const saved=await page.request.get("/api/sources/"+source_id);
  expect(await saved.json()).toMatchObject({text:Q47,share_scope:"private"});
  if(process.env.AXIOM_STUDIO_SCREENS)
    await page.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,"g-case.png"),animations:"disabled"});
});

test("long topics never silently clip and a rejected oversize paste remains fully editable", async ({page}) => {
  const input=await injector(page);
  const writes:string[]=[];
  page.on("request",r=>{ if(r.method()==="POST") writes.push(r.url()); });
  await input.fill("a".repeat(120));
  await expect(page.locator("#studio-deconstruct")).toBeEnabled();
  await input.press("End"); await page.keyboard.type("b");
  await expect(input).toHaveValue("a".repeat(120)+"b");
  await expect(page.locator("#case-save")).toBeVisible();
  const oversized = "X".repeat(200000)+"!";
  await input.fill(oversized);
  await expect(input).toHaveValue(oversized);
  await expect(page.locator("#case-size")).toContainText("200,000");
  await expect(page.locator("#case-save")).toBeDisabled();
  expect(writes).toEqual([]);
});

test("private case retry retains leading/trailing whitespace, emoji, and the original idempotent source ID", async ({page}) => {
  const input=await injector(page);
  const original="  Start 🧾\nFirst handoff\nSecond handoff.  \n";
  const attempts:any[]=[];
  await page.route("**/api/case-intake",async route=>{
    if(route.request().method()!=="POST")return route.continue();
    attempts.push(route.request().postDataJSON());
    if(attempts.length===1){const response=await route.fetch();expect(response.ok()).toBeTruthy();return route.abort();}
    return route.continue();
  });
  await input.fill(original);
  await page.locator("#case-title").fill("Shift handoff");
  await page.locator("#case-save").click();
  await expect(input).toHaveValue(original);
  await expect(page.locator("#case-save")).toContainText("Retry");
  await page.locator("#case-save").click();
  await expect(page.locator("#case-receipt")).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toMatchObject({text:original,command_id:expect.stringMatching(/^[0-9a-f]{32}$/)});
  expect(attempts[1]).toEqual(attempts[0]);
});

async function source(page:Page, title:string, body:string) {
  await page.locator("#source-title").fill(title);
  await page.locator("#source-text").fill(body);
  await page.locator("#save-source").click();
  await expect(page.locator("#source-body")).toHaveValue(body);
}
async function quote(page:Page, selected:string) {
  await page.locator("#source-body").evaluate((el:HTMLTextAreaElement, text)=>{
    const idx=el.value.indexOf(text);
    if(idx<0) throw Error("Missing fixture quote");
    el.focus();el.setSelectionRange(idx,idx+text.length);
  },selected);
  await page.locator("#use-selection").click();
}
test("two literal quotes attach to the chosen process, never to the prior claim card", async ({page})=>{
  await openSeed(page);
  await page.locator('.react-flow__node[data-id="print"]').click();
  await page.locator("#open-sources").click();
  const clips=["The press had a paper jam.","Three pages were reprinted."];
  const body="🖨️ "+clips.join("\n");
  await source(page,"Press record",body);
  const writes:any[]=[];
  page.on("request",r=>{
    if(r.method()==="PUT" && r.url().includes("/api/branches/")) writes.push(r.postDataJSON());
  });
  for(const text of clips){
    await quote(page,text);
    await expect(page.locator("#locate-result mark")).toHaveText(text);
    await expect(page.locator("#claim-target")).toHaveValue("print");
    await expect(page.locator("#claim-target option[value=operator-pool]")).toHaveCount(0);
    await expect(page.locator("#attach-claim")).toContainText("Print labels");
    await page.locator("#attach-claim").click();
    await expect(page.locator("#attach-note")).toContainText("Print labels");
    await expect(page.locator("#save-state")).toHaveText("Saved");
  }
  const branch=await page.locator("#branch-select").inputValue();
  await expect.poll(async()=>{
    const response=await page.request.get("/api/branches/"+branch);
    const {graph}=await response.json();
    return graph.nodes.filter((n:any)=>n.data.sourceTitle==="Press record").map((n:any)=>({
      quote:n.data.quote,start:n.data.sourceStart,end:n.data.sourceEnd,
      targets:graph.edges.filter((e:any)=>e.source===n.id && e.relation==="attaches_evidence").map((e:any)=>e.target)
    }));
  }).toEqual(clips.map(quote=>{
    const start=Array.from(body.slice(0,body.indexOf(quote))).length;
    return {quote,start,end:start+Array.from(quote).length,targets:["print"]};
  }));
  expect(writes.length).toBeGreaterThan(0);
});

test("a delayed literal match can never attach to another source",async({page})=>{
  await openSeed(page);
  await page.locator("#open-sources").click();
  await source(page,"Record A","Leave parcel at the front.");
  await source(page,"Record B","Move parcel to shipping.");
  let finish!:()=>void;
  const deferred = new Promise<void>(resolve=>{finish=resolve;});
  let seen!:()=>void;
  const started = new Promise<void>(resolve=>{seen=resolve;});
  await page.route("**/api/sources/*/locate", async route=>{
    const response=await route.fetch();
    seen();await deferred;await route.fulfill({response});
  });
  await quote(page,"Move parcel to shipping.");
  await started;
  await page.locator("#source-list").getByText("Record A",{exact:true}).click();
  await expect(page.locator("#source-body")).toHaveValue("Leave parcel at the front.");
  const done = page.waitForResponse(r=>r.url().endsWith("/locate"));
  finish();await done;
  await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  await expect(page.locator("#locate-result,#attach-claim")).toHaveCount(0);
  await expect(page.locator(".source-reader")).not.toContainText("Move parcel to shipping.");
});
