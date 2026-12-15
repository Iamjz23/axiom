import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

async function sources(page:Page, wrongBookmark=false, sibling=false) {
  await openSeed(page);
  const branch = await page.locator("#branch-select").inputValue();
  const read = await page.request.get("/api/branches/"+branch);
  const {blueprint_id:project, graph, rev}=await read.json();
  const add=async(title:string,text:string)=>{
    const r=await page.request.post("/api/blueprints/"+project+"/sources",{
      data:{title,text,share_scope:"shareable"},
    });
    expect(r.status()).toBe(201);
    return r.json();
  };
  const a=await add("First","Only the first consent text \u{1f9fe}.");
  const b=await add("Second","Only the other selected clause \u{1f9fe}.");
  if(wrongBookmark){
    const position={x:20,y:30};
    graph.nodes.push({id:"mismatch",type:"card",position,data:{
      family:"evidence",title:"Wrong attachment",sourceId:a.id,sourceSha256:a.sha256,
      sourceStart:0,sourceEnd:16,quote:"Entirely wrong!",
    }});
    const write=await page.request.put("/api/branches/"+branch,{data:{base_rev:rev,graph}});
    expect(write.ok()).toBe(true);
  }
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  if (sibling) {
    await page.fill("#fork-name","Another branch");
    await page.click("#fork-button");
    await expect(page.locator("#branch-select option")).toHaveCount(2);
    await expect(page.locator("#branch-select")).not.toHaveValue(branch);
  }
  await page.locator("#open-ai").click();
  await expect(page.locator("#action-source")).toContainText("Second");
  return {a,b,branch};
}

async function pauseSource(page:Page,id:string){
  let resume!:()=>void, pending!:()=>void;
  const wait=new Promise<void>(yes=>{resume=yes;});
  const inFlight=new Promise<void>(yes=>{pending=yes;});
  await page.route("**/api/sources/"+id,async route=>{
    const response=await route.fetch();
    pending();
    await wait;
    await route.fulfill({response});
  });
  return {resume,inFlight};
}

test("a newly selected but pending file cannot inherit an already approved excerpt",async({page})=>{
  const {a,b}=await sources(page);
  const hold=await pauseSource(page,b.id);
  await page.selectOption("#action-source",a.id);
  await page.locator("#include-context").check();
  await page.selectOption("#action-source",b.id);
  await hold.inFlight;
  try {
    expect(await page.locator("#action-context-preview").count()).toBe(0);
    expect(await page.locator("#include-context").count()).toBe(0);
  } finally { hold.resume(); }
  await expect(page.locator("#action-context-preview")).toContainText("Only the other selected");
  await expect(page.locator("#include-context")).not.toBeChecked();
});

test("an older response never changes the selected file, visible words or Unicode range sent",async({page})=>{
  const {a,b}=await sources(page);
  const hold=await pauseSource(page,a.id);
  await page.selectOption("#action-source",a.id);
  await hold.inFlight;
  await page.selectOption("#action-source",b.id);
  await expect(page.locator("#action-context-preview")).toContainText("Only the other selected");
  await page.locator("#include-context").check();
  const delivered=page.waitForResponse(r=>r.url().endsWith("/sources/"+a.id));
  hold.resume();
  await (await delivered).finished();
  await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  expect(await page.locator("#action-context-preview").textContent()).toBe("Only the other selected clause \u{1f9fe}.");
  await page.fill("#deconstruct-topic","Example");
  const sent=page.waitForRequest("**/api/deconstruct");
  await page.click("#run-deconstruct");
  expect((await sent).postDataJSON().source_spans).toEqual([
    {source_id:b.id,start:0,end:Array.from("Only the other selected clause \u{1f9fe}.").length},
  ]);
  await expect(page.locator("#action-origin")).toHaveText("fixture");
});

test("a graph quote that does not match the immutable bookmarked span cannot issue a request",async({page})=>{
  await sources(page,true);
  let posts=0;
  page.on("request",r=>{if(r.url().endsWith("/api/deconstruct"))posts++;});
  await page.selectOption("#action-span","mismatch");
  await page.fill("#deconstruct-topic","Example");
  await page.click("#run-deconstruct");
  await expect(page.locator("#action-error")).toContainText(/passage|bookmark/i,{timeout:3000});
  expect(posts).toBe(0);
  await expect(page.locator("#action-origin")).toHaveCount(0);
});

test("a revision change clears excerpt permission without forgetting the topic",async({page})=>{
  const {a}=await sources(page);
  await page.selectOption("#action-source",a.id);
  await page.locator("#include-context").check();
  await page.fill("#deconstruct-topic","Example");
  await page.locator("#orders-slider").focus();
  await page.locator("#orders-slider").press("ArrowRight");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#include-context")).toHaveCount(0,{timeout:3000});
  await expect(page.locator("#action-source")).toHaveValue("");
  await expect(page.locator("#deconstruct-topic")).toHaveValue("Example");
});

test("a pending read cannot carry permission to a sibling at the same revision",async({page})=>{
  const {a,branch}=await sources(page,false,true);
  const hold=await pauseSource(page,a.id);
  await page.selectOption("#action-source",a.id);
  await hold.inFlight;
  const delivered=page.waitForResponse(r=>r.url().endsWith("/sources/"+a.id));
  try {
    await page.selectOption("#branch-select",branch);
    await expect(page.locator(".branchbar")).toContainText("baseline");
  } finally { hold.resume(); }
  await (await delivered).finished();
  await page.evaluate(()=>new Promise<void>(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
  await expect(page.locator("#action-source")).toHaveValue("",{timeout:2000});
  await expect(page.locator("#include-context")).toHaveCount(0);
  await expect(page.locator("#action-context-preview")).toHaveCount(0);
});

for (const mismatch of ["bytes","foreign id","permission"] as const) {
  test("source read refuses a changed "+mismatch+" before showing the excerpt",async({page})=>{
    const {a,b}=await sources(page);
    await page.route("**/api/sources/"+a.id,async route=>{
      const response=await route.fetch();
      const source=await response.json();
      if(mismatch==="foreign id") source.id=b.id;
      if(mismatch==="bytes") source.text="Altered response never approved.";
      if(mismatch==="permission") source.share_scope="private";
      await route.fulfill({response,json:source});
    });
    await page.selectOption("#action-source",a.id);
    await expect(page.locator("#action-error")).toContainText(/passage|source/i,{timeout:2500});
    await expect(page.locator("#include-context")).toHaveCount(0);
    await expect(page.locator("#action-context-preview")).toHaveCount(0);
  });
}
