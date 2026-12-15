import { chromium, expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { openPlan } from "./advancedWalk";

test.use({ viewport:{width:1440,height:900},reducedMotion:"reduce" });

const fixture=async()=>JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
const node=(g:{nodes:Array<{id:string;data:any}>},id:string)=>g.nodes.find(n=>n.id===id)!;
const card=(p:Page,id:string)=>p.locator('.react-flow__node[data-id="'+id+'"] article');
const mainCue=(p:Page)=>p.locator("#studio-cue");
const playback=(p:Page)=>p.locator("#studio-playback");
const saved=async(p:Page,id:string)=>await (await p.request.get("/api/branches/"+id)).json();
const graphOnly=(b:any)=>({rev:b.rev,graph:b.graph});

async function seed(p:Page,data?:any){
  const res=await p.request.post("/api/studio/import",{data:data??await fixture()});
  expect(res.status(),res.ok()?"":await res.text()).toBe(201);
  return await res.json() as {branch_id:string;rev:number};
}
async function load(p:Page,id:string){
  await p.goto("/");
  const branches=p.locator("#branch-select");
  await expect(branches).toBeEnabled();
  if(await branches.inputValue()!==id) await branches.selectOption(id);
  await expect(branches).toHaveValue(id);
  await expect(p.locator("#studio-hud")).toBeVisible();
}
function writes(p:Page){
  const list:string[]=[];
  p.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if(path.startsWith("/api/") && !["GET","HEAD"].includes(r.method()))list.push(r.method()+" "+path);
  });
  return list;
}
async function advance(p:Page,n:number){
  for(let i=0;i<n;i++) await p.locator("#playback-next").press("Enter");
}
async function capture(p:Page,name:string){
  if(process.env.AXIOM_STUDIO_SCREENS) await p.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,"v6-"+name+".png"),animations:"disabled"});
}

test("the cue takes the actual ordered failure, charging the earlier work only, then returns",async({page})=>{
  const d=await fixture();
  // The two cards look alike, but the visited edge and resource use differ.
  node(d.graph,"ap-standard").data.title=node(d.graph,"ap-exception").data.title;
  const {branch_id:id}=await seed(page,d);
  await load(page,id);
  const before=graphOnly(await saved(page,id)), outgoing=writes(page);
  await expect(page.locator(".hud-flow strong")).toHaveText("9 of 10 served");
  await expect(mainCue(page)).toHaveAccessibleName("Trace invoice 10");
  await expect(mainCue(page)).toHaveCount(1);
  await expect(page.locator("#open-export")).toBeEnabled();
  const emphasis=await page.evaluate(()=>{
    const light=(id:string)=>{
      const channels=getComputedStyle(document.getElementById(id)!).backgroundColor.match(/[\d.]+/g)?.map(Number)??[];
      return (channels[3]??1)*((channels[0]??0)*.2126+(channels[1]??0)*.7152+(channels[2]??0)*.0722);
    };
    return {cue:light("studio-cue"),export:light("open-export")};
  });
  expect(emphasis.cue,"the guided action outranks the discoverable Export on desktop").toBeGreaterThan(emphasis.export);
  if(process.env.AXIOM_STUDIO_SCREENS)await capture(page,"rest-desktop");
  await mainCue(page).press("Enter");
  await expect(playback(page)).toBeFocused();
  await expect(page.locator("#playback-order")).toHaveValue("10");
  await expect(mainCue(page)).toHaveCount(0);
  await expect(page.locator("#playback-toggle")).toHaveAccessibleName("Play");
  await advance(page,3);
  await expect(playback(page)).toHaveAttribute("data-disposition","deferred");
  await expect(card(page,"ap-exception")).toHaveAttribute("data-trace","current");
  await expect(card(page,"ap-reviewer")).toHaveAttribute("data-trace","resource");
  await expect(card(page,"ap-standard")).not.toHaveAttribute("data-trace",/./);
  await expect(card(page,"ap-outcome")).not.toHaveAttribute("data-trace",/./);
  await expect(page.locator("#playback-story")).toContainText(/6 min needed.*5 min left.*(?:0 s charged here|no charge here)/i);
  await expect(page.locator("#playback-toll")).toContainText(/60 s|1 min/);
  await expect(page.locator("#playback-toll")).toContainText(/0\.37/);
  await expect(page.locator(".trace-token")).toHaveCount(0);
  await capture(page,"actual-stop-desktop");
  await page.locator("#playback-order").fill("8");
  await expect(page.locator("#playback-order")).toHaveValue("8");
  await advance(page,4);
  await expect(playback(page)).toHaveAttribute("data-disposition","completed");
  await expect(card(page,"ap-exception")).not.toHaveAttribute("data-trace",/./);
  await expect(card(page,"ap-standard")).toHaveAttribute("data-trace","past");
  await page.locator("#playback-close").press("Enter");
  await expect(mainCue(page)).toBeFocused();
  await expect(graphOnly(await saved(page,id))).toEqual(before);
  expect(outgoing).toEqual([]);
});

test("missing classification has priority over an earlier capacity-short modeled invoice",async({page})=>{
  const d=await fixture();
  Object.assign(node(d.graph,"ap-split").data,{order:"observed",standardCases:7,exceptionCases:2,missingCases:1,
    observedCases:Array.from({length:10},(_,i)=>({id:"fixture-case-"+(i+1),route:i<7?"standard":i===8?"unknown":"exception"}))});
  d.confidence["ap-split"].observedCases={kind:"quoted",source_label:"Synthetic order",source_excerpt:"Seven standard, exception, missing, exception."};
  node(d.graph,"ap-reviewer").data.availableSeconds=419;
  const {branch_id:id}=await seed(page,d);
  await load(page,id);
  const outgoing=writes(page);
  await expect(page.locator(".hud-flow strong")).toHaveText("6 of 10 served");
  await expect(page.locator(".hud-flow")).toContainText("1 held");
  await expect(mainCue(page)).toHaveAccessibleName("Inspect invoice 9");
  await mainCue(page).press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("9");
  await advance(page,2);
  await expect(playback(page)).toHaveAttribute("data-disposition","held");
  await expect(page.locator("#playback-story")).toContainText("Missing classification");
  await page.locator("#playback-order").fill("7");
  await advance(page,3);
  await expect(playback(page)).toHaveAttribute("data-disposition","deferred");
  expect(outgoing).toEqual([]);
});

test("confirmed advanced hold explains the named case; missing capacity cannot promote to a new action",async({page})=>{
  const g=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  node(g,"ap-approval").data.gates[0].state="unknown";
  const branch=await openPlan(page,g);
  await expect(page.locator("#plan-summary")).toContainText("2 held");
  await expect(page.locator("#plan-cue")).toHaveAccessibleName("Inspect case #8");
  await page.locator("#plan-cue").press("Enter");
  await expect(page.locator("#plan-case")).toBeFocused();
  await expect(page.locator("#plan-case")).toHaveValue("8");
  await expect(page.locator("#plan-inspection")).toContainText(/AP reviewer/);
  const outgoing=writes(page);
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#joint-capacity").fill("");
  await expect(page.locator("#plan-cue,#studio-cue,#open-ai")).toHaveCount(0);
  await expect(page.locator("#plan-summary")).toHaveText("Waiting for a complete route.");
  await expect(page.locator("#plan-revert")).toBeEnabled();
  await page.locator("#plan-revert").press("Enter");
  await expect(page.locator("#plan-gate-state")).toHaveValue("unknown");
  await expect(page.locator("#plan-cue")).toHaveAccessibleName("Inspect case #8");
  expect(outgoing).toEqual([]);
  expect(graphOnly(await saved(page,branch.id))).toEqual(graphOnly(branch));
  node(g,"ap-approval").data.gates[0].state="pass";
  node(g,"ap-translator").data.availableSeconds=null;
  await openPlan(page,g);
  await expect(page.locator("#plan-summary")).toContainText(/capacity unknown/i);
  await expect(page.locator("#plan-cue,#studio-cue,#open-ai")).toHaveCount(0);
});

test("an activation captured for the old branch cannot open a same-ID, same-values sibling",async({page})=>{
  const {branch_id:parent}=await seed(page);
  const origin=await saved(page,parent);
  const sibling="br_"+randomUUID().slice(0,12);
  const res=await page.request.post("/api/branches/"+parent+"/fork",{data:{base_rev:origin.rev,child_id:sibling,name:"Synthetic equal sibling",graph:origin.graph}});
  expect(res.status(),res.ok()?"":await res.text()).toBe(201);
  await load(page,parent);
  const cue=mainCue(page), outgoing=writes(page);
  await expect(cue).toHaveAccessibleName("Trace invoice 10");
  // Capture the actual handler belonging to this render, not a CSS click on
  // a new button. Detached DOM dispatch alone cannot exercise stale closures.
  const queued=await cue.evaluateHandle(el=>{
    const props=Object.keys(el).find(k=>k.startsWith("__reactProps$"));
    const click=props && (el as unknown as Record<string,{onClick?:()=>void}>)[props]?.onClick;
    if(typeof click!=="function")throw Error("Expected actual rendered cue callback");
    return click;
  });
  await page.locator("#branch-select").selectOption(sibling);
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  await expect(mainCue(page)).toHaveAccessibleName("Trace invoice 10");
  await queued.evaluate(click=>click());
  await expect(playback(page)).toHaveCount(0);
  await expect(page.locator("#xray-ledger,#trace-panel")).toHaveCount(0);
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  expect(outgoing.filter(r=>!r.endsWith(" /api/state"))).toEqual([]);
  await mainCue(page).press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("10");
  expect(graphOnly(await saved(page,sibling))).toEqual(graphOnly(origin));
});

test("a captured advanced cue cannot override the user's newly selected ordinal",async({page})=>{
  const graph=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  const branch=await openPlan(page,graph);
  const cue=page.locator("#plan-cue");
  await expect(cue).toHaveAccessibleName("Trace #10");
  const original=await cue.evaluateHandle(el=>{
    const props=Object.keys(el).find(k=>k.startsWith("__reactProps$"));
    const click=props && (el as unknown as Record<string,{onClick?:()=>void}>)[props]?.onClick;
    if(typeof click!=="function")throw Error("Expected captured trace activation");
    return click;
  });
  const outgoing=writes(page);
  await page.locator("#plan-case").fill("8");
  await expect(page.locator("#joint-witness")).toHaveAttribute("data-disposition","completed");
  await original.evaluate(click=>click());
  await expect(playback(page)).toHaveCount(0);
  await expect(page.locator("#plan-case")).toHaveValue("8");
  expect(outgoing).toEqual([]);
  expect(graphOnly(await saved(page,branch.id))).toEqual(graphOnly(branch));
});

test("a lost save acknowledgment takes ownership of the screen until the exact save recovers",async({page})=>{
  const {branch_id:id}=await seed(page);
  await load(page,id);
  const path="/api/branches/"+id;
  const commands:unknown[]=[];
  let lost=false;
  await page.route("**"+path,async route=>{
    if(route.request().method()!=="PUT")return route.continue();
    commands.push(route.request().postDataJSON());
    const r=await route.fetch();
    expect(r.ok()).toBe(true);
    if(lost)return route.fulfill({response:r});
    lost=true;
    return route.fulfill({status:500,json:{code:"unavailable",message:"SYNTHETIC PRIVATE ERROR"}});
  });
  await page.locator("#quick-price").fill("45");
  await page.locator("#quick-price").press("Enter");
  await expect(page.locator("#save-state")).toHaveText("Save unconfirmed");
  await expect(page.locator("#retry-save")).toHaveAccessibleName("Retry same save");
  await expect(mainCue(page)).toHaveCount(0);
  await expect(page.locator("#open-export")).toBeDisabled();
  for(const name of ["studio-tour","studio-xray","studio-sources"]) await expect(page.locator("#"+name)).toBeDisabled();
  await expect(page.locator("body")).not.toContainText("SYNTHETIC PRIVATE ERROR");
  await page.locator("#retry-save").press("Enter");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(mainCue(page)).toHaveAccessibleName("Trace invoice 10");
  expect(commands).toHaveLength(2);
  expect(commands[0]).toEqual(commands[1]);
  expect((await saved(page,id)).rev).toBe(1);
});

test("from the stopped case, Probe previews and reverts the real reviewer without altering the fix baseline",async({page})=>{
  const {branch_id:id}=await seed(page);
  await load(page,id);
  const before=graphOnly(await saved(page,id)), outgoing=writes(page);
  await mainCue(page).press("Enter");
  await advance(page,3);
  await page.locator("#playback-capacity").press("Enter");
  const probe=page.locator("#studio-probe");
  await expect(probe).toBeFocused();
  await expect(probe).toHaveAttribute("data-injected","false");
  await expect(probe.locator(".probe-detail")).toContainText(/19 min.*9 min 30 s|1,?140.*570/i);
  await expect(page.locator("#probe-result")).toContainText(/8.*served/i);
  await expect(page.locator(".hud-flow strong")).toHaveText("9 of 10 served");
  await expect(mainCue(page)).toHaveCount(0);
  await page.locator("#probe-inject").press("Enter");
  await expect(page.locator(".hud-flow strong")).toHaveText("8 of 10 served");
  await expect(probe).toHaveAttribute("data-injected","true");
  await expect(page.locator("#studio-hud")).toHaveAccessibleName("Hypothetical Probe telemetry");
  await expect(page.locator("#open-export")).toBeDisabled();
  await page.locator("#probe-close").press("Enter");
  await expect(page.locator(".hud-flow strong")).toHaveText("9 of 10 served");
  await expect(mainCue(page)).toHaveAccessibleName("Trace invoice 10");
  await expect(mainCue(page),"Revert returns focus to the current primary action, not the unmounted playback button").toBeFocused();
  await mainCue(page).press("Enter");
  await advance(page,3);
  await page.locator("#playback-fix").press("Enter");
  await expect(page.locator("#board-refit")).toBeVisible();
  await expect(page.locator("#studio-probe")).toHaveCount(0);
  await expect(page.locator("#studio-hud [data-injected]")).toHaveCount(0);
  await page.locator("#synthesis-close").press("Enter");
  await expect(page.locator(".hud-flow strong")).toHaveText("9 of 10 served");
  expect(graphOnly(await saved(page,id))).toEqual(before);
  expect(outgoing).toEqual([]);
});


test("a deferred trace-exit focus callback cannot target the equivalent sibling",async({page})=>{
  const {branch_id:parent}=await seed(page);
  const origin=await saved(page,parent);
  const sibling="br_"+randomUUID().slice(0,12);
  const res=await page.request.post("/api/branches/"+parent+"/fork",{data:{base_rev:origin.rev,child_id:sibling,name:"Synthetic equal sibling",graph:origin.graph}});
  expect(res.status(),res.ok()?"":await res.text()).toBe(201);
  await load(page,parent);
  await mainCue(page).press("Enter");
  await expect(playback(page)).toBeFocused();
  const queued=await page.locator("#playback-close").evaluateHandle(node=>{
    const request=window.requestAnimationFrame,state:{taken:FrameRequestCallback[]}={taken:[]};
    try{
      window.requestAnimationFrame=(cb)=>state.taken.push(cb);
      (node as HTMLElement).click();
    }finally{window.requestAnimationFrame=request;}
    return state;
  });
  await expect(playback(page)).toHaveCount(0);
  expect(await queued.evaluate(state=>state.taken.length)).toBeGreaterThan(0);
  await page.locator("#branch-select").selectOption(sibling);
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  const kept=page.locator("#quick-price");
  await kept.focus();
  await queued.evaluate(state=>state.taken.forEach(cb=>cb(performance.now())));
  await expect(kept).toBeFocused();
  await expect(playback(page)).toHaveCount(0);
});

test("a fully served queue does not invent a failing case or another primary action",async({page})=>{
  const d=await fixture();
  node(d.graph,"ap-exception").data.activeSeconds=330;
  const {branch_id:id}=await seed(page,d);
  await load(page,id);
  await expect(page.locator(".hud-flow strong")).toHaveText("10 of 10 served");
  await expect(mainCue(page)).toHaveCount(0);
  await expect(page.locator(".studio-short-guide")).toHaveCount(0);
  await expect(page.locator("#studio-cue-question")).toHaveText("Which input should we verify?");
  await expect(page.locator("#studio-hud")).not.toContainText(/[1-9]\d* deferred|trace invoice 10/i);
  await expect(playback(page)).toHaveCount(0);
});

test("the AP exercise alone owns prediction, reveal and immutable revision",async({page})=>{
  const blank=await page.request.post("/api/blueprints",{data:{title:"Blank synthetic review",mode:"workflow"}});
  expect(blank.ok()).toBe(true);
  const mutations=writes(page);
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(!await page.locator("#studio-injector").count())await page.locator("#studio-target").press("Enter");
  await page.locator("#ap-investigate").press("Enter");
  const unavailable="#studio-cue,#plan-cue,#studio-playback,#ap-policy,#ap-defense,#ap-practice-rail";
  await expect(page.locator("#ap-predict")).toBeVisible();
  await expect(page.locator(unavailable)).toHaveCount(0);
  const packet=/PO 4821|6 min needed|5 min left|payment requires sign-off|105\.26%/i;
  expect(await page.locator("body").innerHTML()).not.toMatch(packet);
  await expect(page.locator("#ap-prediction input:checked")).toHaveCount(0);
  expect(mutations.some(r=>r.includes("ap-practice"))).toBe(false);
  await page.locator('#ap-prediction [value="supplier"]').press("Space");
  const request=page.waitForResponse(r=>r.url().endsWith("/api/ap-practice")&&r.request().method()==="POST");
  await page.locator("#ap-begin").press("Enter");
  const first=await (await request).json();
  expect(first).toMatchObject({stage:"reveal",prediction:"supplier",revision:null,review:null});
  await expect(page.locator("#ap-reveal")).toContainText("PO 4821");
  await expect(page.locator("#ap-policy")).toContainText("Payment requires sign-off by an AP reviewer.");
  await expect(page.locator("#studio-cue,#plan-cue,#studio-playback,#ap-defense,#open-export")).toHaveCount(0);
  expect(await page.locator("body").innerHTML()).not.toMatch(/6 min needed|5 min left|105\.26%/i);
  const record=graphOnly(await saved(page,first.branchId));
  await capture(page,"ap-evidence-first");
  for(const [i,v] of ["extraction","compare_fields","reviewer","footer_absent"].entries()){
    await expect(page.locator("#ap-revise input:checked")).toHaveCount(0);
    await page.locator('#ap-revise input[value="'+v+'"]').press("Space");
    if(i<3)await page.locator("#ap-next").press("Enter");
  }
  await page.locator("#ap-submit").press("Enter");
  await expect(page.locator("#ap-practice-rail")).toHaveAttribute("data-verdict","supported");
  await page.locator("#ap-read").press("Enter");
  await expect(page.locator("#ap-defense")).toContainText(/does not grant approval/i);
  const transit=await (await page.request.get("/api/blueprints/"+first.blueprintId+"/ap-practice")).json();
  expect(transit).toMatchObject({stage:"review",prediction:"supplier",revision:{cause:"extraction"}});
  expect(graphOnly(await saved(page,first.branchId))).toEqual(record);
  expect(mutations.filter(r=>!/ \/api\/(?:ap-practice$|state$|blueprints\/[^/]+\/ap-practice$)/.test(r))).toEqual([]);
});

test("responsibilities opens the selected arm, not the last imported wire",async({page})=>{
  const d=await fixture();
  for(const reverse of [false,true]){
    if(reverse)d.graph.edges.reverse();
    const {branch_id:id}=await seed(page,d);
    await load(page,id);
    for(const [selected,other] of [["ap-standard","ap-exception"],["ap-exception","ap-standard"]]){
      await card(page,selected).press("Enter");
      const trigger=page.locator("#trace-selected");
      await trigger.press("Enter");
      await expect(page.locator("#trace-panel")).toBeVisible();
      await expect(page.locator('#trace-steps [aria-current="step"]')).toHaveAttribute("data-step",selected);
      await expect(page.locator("#trace-step-ap-intake")).toBeVisible();
      await expect(page.locator("#trace-step-"+other)).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
    }
  }
});

test("a named decision owner by itself does not establish release authority",async({page})=>{
  const d=await fixture();
  expect(node(d.graph,"ap-demand").data.decisionOwner).toBe("AP lead");
  expect(d.graph.nodes.every((n:{data:{gates?:unknown[]}})=>!n.data.gates?.length)).toBe(true);
  const {branch_id:id}=await seed(page,d);
  await load(page,id);
  await card(page,"ap-exception").press("Enter");
  await page.locator("#trace-selected").press("Enter");
  const drawer=page.locator("#trace-panel");
  await expect(drawer).toBeVisible();
  await expect(drawer.locator("#trace-release")).toContainText("Release authority not recorded");
  await expect(drawer.locator("#trace-release")).not.toContainText("AP lead");
  await expect(drawer).toContainText(/decision owner.{0,12}AP lead/i);
});

test("keyboard Arrange commits exact position once; native slider cancellation plus lost capture does not save",async({page})=>{
  const {branch_id:id}=await seed(page);
  await load(page,id);
  const before=await saved(page,id), outgoing=writes(page);
  await card(page,"ap-exception").press("Enter");
  const trigger=page.locator("#trace-selected");
  await trigger.press("Enter");
  await expect(page.locator("#trace-panel")).toHaveAccessibleName("Read route and responsibilities");
  await expect(page.locator('#trace-steps [aria-current="step"]')).toHaveAttribute("data-step","ap-exception");
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const arrange=page.locator("#arrange-card");
  await expect(page.locator("#nudge-right")).not.toBeVisible();
  await arrange.press("Enter");
  await expect(page.locator("#nudge-right")).toHaveAccessibleName("Nudge right by 20 canvas units");
  expect(outgoing).toEqual([]);
  await page.locator("#nudge-right").press("Enter");
  await expect(page.locator("#nudge-right")).toBeFocused();
  await expect.poll(async()=> (await saved(page,id)).rev).toBe(before.rev+1);
  expect(node((await saved(page,id)).graph,"ap-exception")).toMatchObject({position:{
    x:(node(before.graph,"ap-exception") as any).position.x+20,y:(node(before.graph,"ap-exception") as any).position.y}});
  await page.locator("#nudge-right").press("Escape");
  await expect(card(page,"ap-exception")).toBeFocused();
  await page.locator("#undo-edit").press("Enter");
  await expect.poll(async()=> (await saved(page,id)).rev).toBe(before.rev+2);
  expect((await saved(page,id)).graph).toEqual(before.graph);
  const slider=page.locator("#inline-slider-ap-standard");
  for(let i=0;i<8 && !await slider.isVisible();i++) await page.locator(".react-flow__controls-zoomin").click();
  await expect(slider).toBeVisible();
  const start=await slider.inputValue();
  const bounds=(await slider.boundingBox())!;
  // Actual mouse gesture, with the OS-style cancellation events sequenced
  // explicitly so the second release cannot re-commit a cancelled group.
  await page.mouse.move(bounds.x+bounds.width*.75,bounds.y+bounds.height/2);
  await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width*.85,bounds.y+bounds.height/2,{steps:3});
  await expect(slider).not.toHaveValue(start);
  await slider.dispatchEvent("pointercancel",{pointerId:1,pointerType:"mouse"});
  await slider.dispatchEvent("lostpointercapture",{pointerId:1,pointerType:"mouse"});
  await page.mouse.up();
  await expect(slider).toHaveValue(start);
  await expect.poll(async()=> (await saved(page,id)).rev).toBe(before.rev+2);
  expect(outgoing.filter(x=>x.startsWith("PUT "))).toHaveLength(2);
  expect((await saved(page,id)).graph).toEqual(before.graph);
});

for (const [width,height,touch,forced] of [[1280,799,false,false],[640,400,false,false],[390,720,true,true],[320,400,true,true]] as const){
  test("primary and return controls reflow at "+width+" by "+height+(touch?" touch + forced colors":""),async({browser,baseURL})=>{
    const c=await browser.newContext({baseURL,viewport:{width,height},hasTouch:touch,forcedColors:forced?"active":"none",reducedMotion:"reduce",deviceScaleFactor:touch?2:1});
    try{
      const page=await c.newPage(),{branch_id:id}=await seed(page);
      await load(page,id);
      const cue=mainCue(page);
      await expect(cue).toHaveCount(1);
      await expect(cue).toBeInViewport({ratio:.95});
      const box=await cue.boundingBox();expect(box!.height).toBeGreaterThanOrEqual(24);expect(box!.width).toBeGreaterThanOrEqual(24);
      await test.info().attach("actual-control-box",{body:JSON.stringify({width,height,touch,forced,box}),contentType:"application/json"});
      await capture(page,"rest-"+width);
      if(touch)await cue.tap();else await cue.press("Enter");
      const close=page.locator("#playback-close");
      await expect(close).toBeVisible();
      await close.scrollIntoViewIfNeeded();
      await expect(close).toBeInViewport({ratio:.9});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      if(touch)await close.tap();else await close.press("Enter");
      await expect(cue).toBeFocused();
    }finally{await c.close();}
  });
}

test("genuine Chromium 200% tab zoom: action and trace return remain readable",async({baseURL,browserName})=>{
  test.skip(process.env.AXIOM_NATIVE_ZOOM!=="1" || browserName!=="chromium","Requires a disposable bundled Chromium profile with exact tab zoom control");
  const extension=test.info().outputPath("isolated-zoom-helper");
  await mkdir(extension,{recursive:true});
  await writeFile(join(extension,"manifest.json"),JSON.stringify({
    name:"Isolated AXIOM viewport check",version:"1",manifest_version:3,
    permissions:["tabs"],background:{service_worker:"worker.js"},
  }));
  await writeFile(join(extension,"worker.js"),"chrome.runtime.onInstalled.addListener(()=>{});");
  const profile=await chromium.launchPersistentContext(test.info().outputPath("isolated-zoom-profile"),{
    baseURL,channel:"chromium",headless:true,viewport:null,deviceScaleFactor:undefined,isMobile:false,
    ignoreDefaultArgs:["--disable-extensions"],
    args:["--window-size=1440,960","--disable-extensions-except="+extension,"--load-extension="+extension],
  });
  try{
    const worker=profile.serviceWorkers()[0]??await profile.waitForEvent("serviceworker",{timeout:6000});
    const page=profile.pages()[0]??await profile.newPage();
    const {branch_id:id}=await seed(page);
    await load(page,id);
    const measure=()=>page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,scale:visualViewport?.scale,overflow:document.documentElement.scrollWidth>innerWidth}));
    const initial=await measure();
    const zoom=await worker.evaluate(async url=>{
      const tabs=(globalThis as any).chrome.tabs;
      const tab=(await tabs.query({})).find((t:{url:string})=>t.url===url);
      if(!tab) return 0;
      await tabs.setZoom(tab.id,2);
      return await tabs.getZoom(tab.id);
    },page.url());
    expect(zoom).toBe(2);
    await expect.poll(async()=>Math.round((await measure()).dpr/initial.dpr*100)).toBe(200);
    const reflow=await measure();
    expect(Math.abs(reflow.width*2-initial.width)).toBeLessThan(6);
    expect(reflow.scale).toBe(1);
    expect(reflow.overflow).toBe(false);
    await test.info().attach("actual-tab-zoom",{body:JSON.stringify({zoom,initial,reflow,userAgent:await page.evaluate(()=>navigator.userAgent)}),contentType:"application/json"});
    await capture(page,"native200");
    const cue=mainCue(page);
    await expect(cue).toBeInViewport({ratio:.9});
    await cue.press("Enter");
    await expect(page.locator("#playback-order")).toHaveValue("10");
    await page.locator("#playback-close").press("Enter");
    await expect(cue).toBeFocused();
  }finally{await profile.close();}
});
