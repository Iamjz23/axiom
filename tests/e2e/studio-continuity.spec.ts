import {openPlan} from "./advancedWalk";
import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.use({ viewport: {width:1440, height:900}, reducedMotion:"reduce" });
async function board(page:Page) {
  const data=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const response=await page.request.post("/api/studio/import",{data});
  expect(response.ok()).toBe(true);
  const branch=(await response.json()).branch_id as string;
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch);
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  return branch;
}
const card=(page:Page,id="ap-exception")=>page.locator(".react-flow__node[data-id='"+id+"'] article");
test("one next action names the actual failing invoice",async({page})=>{
  await board(page);
  const button=page.locator("#studio-cue");
  await expect(button).toHaveAccessibleName("Trace invoice 10");
  await expect(button).toHaveCSS("background-color","rgb(230, 237, 247)");
  await expect(page.locator("#open-export")).toHaveCSS("background-color","rgba(0, 0, 0, 0)");
  await expect(page.locator("#open-export")).toBeEnabled();
  await button.press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("10");
  await expect(page.locator("#studio-cue")).toHaveCount(0);
  for(let i=0;i<3;i++) await page.locator("#playback-next").press("Enter");
  await expect(page.locator("#playback-story")).toContainText("0 s charged here");
  await expect(page.locator("#playback-toll")).toContainText("Earlier modeled work");
});
test("read a route and arrange a card without dragging",async({page})=>{
  await board(page);
  await card(page).click();
  await expect(page.locator("#trace-selected")).toHaveAccessibleName("Read route and responsibilities");
  const arrange=page.locator("#arrange-card");
  await expect(page.locator("#nudge-right")).not.toBeVisible();
  await arrange.press("Enter");
  const nudge=page.locator("#nudge-right");
  await expect(nudge).toBeVisible();
  const initial=await card(page).boundingBox();
  await nudge.press("Enter");
  await expect(nudge).toBeFocused();
  await expect.poll(async()=> (await card(page).boundingBox())!.x).toBeGreaterThan(initial!.x);
  await nudge.press("Escape");
  await expect(card(page)).toBeFocused();
});
test("an IME candidate cannot commit a draft on composition Enter",async({page})=>{
  const id=await board(page);
  const n=page.locator("#inline-value-ap-standard");
  for(let i=0;i<8 && !(await n.isVisible());i++) await page.locator(".react-flow__controls-zoomin").click();
  await expect(n).toBeVisible();
  const state=async()=> (await (await page.request.get("/api/branches/"+id)).json()).graph.nodes.find((c:{id:string})=>c.id==="ap-standard").data.activeSeconds;
  expect(await state()).toBe(60);
  await n.dispatchEvent("compositionstart");
  await n.fill("29");
  await n.dispatchEvent("keydown",{key:"Enter",code:"Enter",bubbles:true,isComposing:true});
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await n.dispatchEvent("compositionend");
  await n.press("Escape");
  await expect(n).toHaveValue("60");
  expect(await state()).toBe(60);
});
test("explicit zoom changes use distinct bands and preserve a focused numerical field",async({page})=>{
  await board(page);
  const zoomIn=page.locator(".react-flow__controls-zoomin"), zoomOut=page.locator(".react-flow__controls-zoomout");
  const canvas=page.locator("#board");
  for(let i=0;i<10 && (await canvas.getAttribute("data-zoom"))!=="overview";i++) await zoomOut.click();
  await expect(canvas).toHaveAttribute("data-zoom","overview");
  let middle=false;
  for(let i=0;i<9;i++){
    if(!await zoomIn.isEnabled()) break;
    await zoomIn.click();
    if(await canvas.getAttribute("data-zoom")==="middle"){middle=true;break;}
  }
  expect(middle).toBe(true);
  for(let i=0;i<9 && (await canvas.getAttribute("data-zoom"))!=="detail";i++) await zoomIn.click();
  await expect(canvas).toHaveAttribute("data-zoom","detail");
  const field=page.locator("#inline-value-ap-standard");
  await field.fill("59");
  for(let i=0;i<10;i++) { await zoomOut.evaluate(el=>(el as HTMLElement).click()); await page.waitForTimeout(20); }
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("59");
  await field.press("Escape");
  const elsewhere=page.locator("#studio-target");
  await elsewhere.focus();
  await expect(canvas).toHaveAttribute("data-zoom","overview");
});

test("opening a proposal frames it once; closing preserves a same-zoom manual pan",async({page})=>{
  await board(page);
  const viewport=page.locator("#board .react-flow__viewport");
  const transform=()=>viewport.evaluate(el=>getComputedStyle(el).transform);
  const base=await transform();
  await page.locator("#synthesize-ap-exception").click();
  await expect(page.locator("#board-refit")).toBeVisible();
  await expect.poll(transform).not.toBe(base);
  const box=(await page.locator("#board .react-flow__pane").boundingBox())!;
  const start={x:box.x+20,y:box.y+45};
  await page.mouse.move(start.x,start.y);
  await page.mouse.down({button:"middle"});
  await page.mouse.move(start.x+80,start.y+35);
  await page.mouse.up({button:"middle"});
  const pan=await transform();
  await page.locator("#synthesis-close").click();
  await expect(page.locator("#board-refit")).toHaveCount(0);
  await expect.poll(transform).toBe(pan);
});

test("fallback owner remains a local assumption and gets keyboard focus on request",async({page})=>{
  const id=await board(page);
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="assist"]').click();
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-fallback_owner").fill("");
  await page.locator('[aria-label="Close assumptions"]').click();
  const check=page.getByRole("button",{name:"Fallback owner missing"});
  await check.press("Enter");
  await expect(page.locator("#ghost-fallback_owner")).toBeFocused();
  await expect(page.locator("#branch-select")).toHaveValue(id);
});

test("tour capacity highlights validated shared dependents, not visited steps",async({page})=>{
  await board(page);
  await page.locator("#studio-tools").click();
  const tour=page.locator("#studio-tour");
  await tour.click();
  await expect(card(page,"ap-standard")).toHaveAttribute("data-trace","dependent");
  await expect(card(page,"ap-exception")).toHaveAttribute("data-trace","dependent");
  await expect(page.locator("#playback-story")).toContainText("Both routes");
  await expect(page.locator('[data-trace="past"]')).toHaveCount(0);
});

for(const [width,height] of [[320,400],[390,720]]) test.describe(width+"x"+height+" touch and contrast",()=>{
  test.use({viewport:{width,height},hasTouch:true,deviceScaleFactor:2,forcedColors:"active"});
  test("the selectable action and return control reflow without page scrolling sideways",async({page})=>{
    await board(page);
    const cue=page.locator("#studio-cue");
    await expect(cue).toHaveAccessibleName("Trace invoice 10");
    await expect(cue).toBeInViewport();
    await cue.tap();
    await expect(page.locator("#playback-order")).toHaveValue("10");
    await page.locator("#playback-close").tap();
    await expect(cue).toBeFocused();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  });
});

test("a delayed Close cannot focus a sibling's same-id cue",async({page})=>{
  const parent=await board(page);
  const branch=await (await page.request.get("/api/branches/"+parent)).json();
  const res=await page.request.post("/api/branches/"+parent+"/fork",{data:{
    base_rev:branch.rev,child_id:"br_"+crypto.randomUUID().slice(0,12),name:"Equal fields",graph:branch.graph,
  }});
  expect(res.ok()).toBe(true);
  const sibling=(await res.json()).id;
  await page.reload();
  await expect(page.locator("#branch-select")).toBeEnabled();
  await page.locator("#branch-select").selectOption(parent);
  await page.locator("#studio-cue").click();
  await expect(page.locator("#playback-order")).toHaveValue("10");
  await page.evaluate(()=>{
    const w=window as typeof window & { delayedClose?:FrameRequestCallback[] };
    const saved=requestAnimationFrame;
    const callbacks:FrameRequestCallback[]=[];
    const current=document.getElementById("playback-close")!;
    window.requestAnimationFrame=cb=>{callbacks.push(cb);return -(callbacks.length+1);};
    try {current.click();} finally {window.requestAnimationFrame=saved;}
    w.delayedClose=callbacks;
  });
  await page.locator("#branch-select").selectOption(sibling);
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  await expect(page.locator("#studio-cue")).toBeVisible();
  const neutral=page.locator("#studio-target");
  await neutral.focus();
  await page.evaluate(()=>{
    const w=window as typeof window & { delayedClose?:FrameRequestCallback[] };
    if(!w.delayedClose?.length) throw Error("No deferred focus to stress");
    for(const cb of w.delayedClose) cb(performance.now());
  });
  await expect(neutral).toBeFocused();
  await expect(page.locator("#studio-playback")).toHaveCount(0);
});

test("a healthy route does not turn an unavailable primary choice into Trace",async({page})=>{
  const data=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  data.graph.nodes.find((n:{id:string})=>n.id==="ap-exception").data.activeSeconds=330;
  const loaded=await page.request.post("/api/studio/import",{data});
  expect(loaded.ok()).toBe(true);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue((await loaded.json()).branch_id);
  await expect(page.locator("#studio-hud")).toContainText("10 of 10 served");
  await expect(page.locator("#studio-cue")).toHaveCount(0);
  await expect(page.locator("#studio-cue-question")).toContainText("Which input should we verify?");
  await expect(page.locator(".hud-trace")).toBeEnabled();
  await page.locator(".hud-trace").click();
  await expect(page.locator("#playback-order")).toBeVisible();
});

test.describe("640 by 400 experiment",()=>{
  test.use({viewport:{width:640,height:400}});
  test("the proposed route can be read without inspecting tiny cards",async({page})=>{
    await board(page);
    await page.locator("#synthesize-ap-exception").click();
    const stop=page.locator("#synthesis-path");
    await expect(stop).toBeVisible();
    await stop.locator("summary").press("Enter");
    await expect(stop).toContainText("Upstream: PO match?");
    await expect(stop).toContainText("Changed step: Resolve invoice exceptions");
    await expect(stop).toContainText("Outcome: Release after review");
    await expect(stop).toContainText("10 served");
    await page.locator("#synthesis-close").press("Enter");
    await expect(stop).toHaveCount(0);
  });
});

test("a witnessed later hold outranks an earlier shortage without taking away manual order selection",async({page})=>{
  const data=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  const node=(id:string)=>data.graph.nodes.find((n:{id:string})=>n.id===id).data;
  node("ap-reviewer").availableSeconds=419;
  Object.assign(node("ap-split"),{order:"observed",standardCases:7,exceptionCases:2,missingCases:1});
  node("ap-split").observedCases=[...Array(7).fill("standard"),"exception","unknown","exception"]
    .map((route,i)=>({id:"synthetic-"+(i+1),route}));
  data.confidence["ap-split"].observedCases={
    kind:"quoted",source_label:"Synthetic intake order",source_excerpt:"7 ordinary, 1 exception, 1 unclassified, 1 exception.",
  };
  const created=await page.request.post("/api/studio/import",{data});
  expect(created.ok(),created.ok()?"":await created.text()).toBe(true);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue((await created.json()).branch_id);
  await expect(page.locator("#studio-hud")).toContainText("6 of 10 served");
  await expect(page.locator("#studio-hud")).toContainText("1 held");
  await expect(page.locator("#studio-cue")).toHaveAccessibleName("Inspect invoice 9");
  await page.locator("#studio-cue").press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("9");
  await page.locator("#playback-order").fill("7");
  await expect(page.locator("#playback-order")).toHaveValue("7");
  for(let i=0;i<3;i++) await page.locator("#playback-next").press("Enter");
  await expect(page.locator("#playback-story")).toContainText("Deferred");
});

test("returning from a trace's capacity test restores the still-current primary action",async({page})=>{
  await board(page);
  const primary=page.locator("#studio-cue");
  await primary.press("Enter");
  for(let i=0;i<3;i++) await page.locator("#playback-next").press("Enter");
  await page.locator("#playback-capacity").press("Enter");
  await expect(page.locator("#studio-probe")).toBeFocused();
  await page.locator("#probe-inject").press("Enter");
  await expect(page.locator("#studio-hud")).toContainText("8 of 10 served");
  await expect(primary).toHaveCount(0);
  await page.locator("#probe-close").press("Enter");
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  await expect(primary).toBeFocused();
});

test("advanced authority inspection stays usable after asynchronous local metadata settles",async({page})=>{
  const g=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  g.nodes.find((n:{id:string})=>n.id==="ap-approval").data.gates[0].state="unknown";
  let release!:()=>void,started!:()=>void;
  const pending=new Promise<void>(r=>{release=r;}), caught=new Promise<void>(r=>{started=r;});
  await page.route("**/api/branches/*/logs",async route=>{
    started(); await pending; await route.continue();
  });
  try {
    await openPlan(page,g);
    await caught;
    const inspect=page.locator("#plan-cue");
    await expect(inspect).toHaveAccessibleName("Inspect case #8");
    const logs=page.waitForResponse(r=>/\/api\/branches\/[^/]+\/logs$/.test(r.url()) && r.ok());
    release(); await logs;
    await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    await inspect.press("Enter");
    await expect(page.locator("#plan-case")).toBeFocused();
    await expect(page.locator("#plan-case")).toHaveValue("8");
    await expect(page.locator("#plan-inspection")).toContainText("AP reviewer");
  } finally {release();}
});
