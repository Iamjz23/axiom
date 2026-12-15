import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { Q47 } from "./q47";

// All records below are local synthetic fixtures. The same public UI that sees
// them must not publish their contents to browser persistence or a provider.
const intake="/api/case-intake";
const token="TEST_ONLY_TICKET_C3E";
const cmd=(text=Q47)=>({text, title:"Friday desk", command_id:randomUUID().replaceAll("-","")});
type Receipt={branch_id:string;source_id:string;blueprint:{id:string}};
const path=(r:Receipt)=>"/api/branches/"+r.branch_id+"/case-receipt";
const row=(page:Page,start:number)=>page.locator('.case-line[data-start="'+start+'"]');
const selected=(page:Page)=>page.locator(".case-line[data-marked]");
const openLine=(line:Locator)=>line.getByRole("button",{name:"Open original line",exact:true});
const saved=(page:Page,r:Receipt)=>page.waitForResponse(res=>res.url().endsWith(path(r))&&res.request().method()==="PUT");
async function read(page:Page,r:Receipt) {
  const res=await page.request.get(path(r)+"?base_rev=0");
  expect(res.status()).toBe(200);
  return res.json();
}
async function create(page:Page, text=Q47):Promise<Receipt> {
  const res=await page.request.post(intake,{data:cmd(text)});
  expect(res.ok()).toBe(true);
  const rec=await res.json();
  expect(rec.source_sha256).toBe(createHash("sha256").update(text).digest("hex"));
  return rec;
}
async function scope(page:Page) {
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  await page.locator("#case-clock").check();
}
async function load(page:Page,text=Q47) {
  const rec=await create(page,text);
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(rec.branch_id);
  await scope(page);
  return rec;
}
async function link(page:Page,start:number,role:string) {
  const line=row(page,start);
  await line.locator(".line-details").click();
  await line.getByRole("combobox").selectOption(role);
}
async function edit(page:Page) {
  await link(page,593,"terms");
  await page.locator("#case-pick-rule").click();
  await page.locator(".case-money summary").click();
  await page.locator(".case-money select").selectOption("CAD");
  await page.locator("#case-price").fill("25.");
  await page.locator("#case-net").fill("0");
}
async function verifyDraft(page:Page) {
  await expect(page.locator("#case-record")).toHaveValue("Q47");
  await expect(page.locator("#case-revision")).toHaveValue("R2");
  await expect(page.locator("#case-clock")).toBeChecked();
  await expect(selected(page)).toHaveCount(2);
  await expect(page.locator(".case-money")).toHaveAttribute("open","");
  await expect(page.locator("#case-price")).toHaveValue("25.");
  await expect(page.locator("#case-net")).toHaveValue("0");
  await expect(page.locator("#case-freight")).toHaveValue("");
  await expect(page.locator("#case-save-links")).toBeDisabled();
}

test("V2.1 Q47: read-only inspection restores raw draft and anchor; Blueprint is a guarded departure",async({page})=>{
  const rec=await load(page);
  await edit(page);
  const line=row(page,976);
  await line.locator(".line-details").click();
  const jump=openLine(line);
  await jump.scrollIntoViewIfNeeded();
  const top=await page.locator(".case-lines").evaluate(el=>el.scrollTop);
  await jump.press("Enter");
  const source=page.locator("#source-body");
  await expect(source).toHaveValue(Q47);
  await expect.poll(()=>source.evaluate((el:HTMLTextAreaElement)=>[el.selectionStart,el.selectionEnd])).toEqual([976,1040]);
  await page.keyboard.press("Escape");
  await expect(source).toHaveCount(0);
  await verifyDraft(page);
  await expect(jump).toBeFocused();
  await expect.poll(()=>page.locator(".case-lines").evaluate(el=>el.scrollTop)).toBeCloseTo(top,0);
  await page.locator("#case-board").click();
  await expect(page.locator("#case-leave-save")).toBeDisabled();
  await page.locator("#case-leave-stay").press("Enter");
  await expect(page.locator("#case-board")).toBeFocused();
  await verifyDraft(page);
  await page.locator("#case-board").press("Enter");
  await page.locator("#case-leave-discard").click();
  await expect(page.locator("#case-board")).toHaveAttribute("aria-pressed","true");
  await page.locator("#case-view").click();
  await expect(page.locator("#case-record")).toHaveValue("");
  await expect(selected(page)).toHaveCount(0);
  expect((await read(page,rec)).choices).toBeNull();
});

test("V2.1 entering Blueprint before any inspection also guards the same unfinished amount",async({page})=>{
  await load(page);
  await edit(page);
  await page.locator("#case-board").press("Enter");
  await expect(page.locator("#case-leave")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#case-board")).toBeFocused();
  await verifyDraft(page);
});

test("C11 second occurrence past page one survives an original-line jump with CRLF and astral characters",async({page})=>{
  const duplicate="16:02 | Portal | Q47/R2 receipt #8732.";
  const lines=Array.from({length:72},(_,i)=>"09:00 | Desk | 🧾 "+i+" · copied record");
  lines[3]=lines[67]=duplicate;
  const text=lines.join("\r\n");
  const rec=await load(page,text);
  const start=Array.from(lines.slice(0,67).join("\r\n")+"\r\n").length;
  const displayStart=lines.slice(0,67).join("\n").length+1;
  expect(start).not.toBe(displayStart);
  await expect(page.locator("#case-pick-receipt")).toHaveCount(0);
  await page.getByRole("navigation",{name:"Record pages"}).getByRole("button",{name:"Next"}).click();
  await link(page,start,"receipt");
  const occurrence=row(page,start);
  await occurrence.locator(".line-details").press("Enter");
  const jump=openLine(occurrence);
  await jump.scrollIntoViewIfNeeded();
  const top=await page.locator(".case-lines").evaluate(el=>el.scrollTop);
  expect(top).toBeGreaterThan(0);
  await jump.press("Enter");
  const source=page.locator("#source-body");
  await expect.poll(()=>source.evaluate((el:HTMLTextAreaElement)=>
    [el.selectionStart,el.selectionEnd,el.value.slice(el.selectionStart,el.selectionEnd)])).toEqual([
      displayStart,displayStart+duplicate.length,duplicate]);
  await page.keyboard.press("Escape");
  await expect(jump).toBeFocused();
  await expect(occurrence).toHaveAttribute("data-marked","true");
  await expect.poll(()=>page.locator(".case-lines").evaluate(el=>el.scrollTop)).toBeCloseTo(top,0);
  const result=saved(page,rec);
  await page.locator("#case-save-links").press("Enter");
  const ack=await (await result).json();
  expect(ack.choices.picks.receipt).toEqual({start,end:start+duplicate.length,revision:"R2"});
  expect(ack.source.text).toBe(text);
  await page.reload();
  await expect(page.locator("#case-record")).toHaveValue("Q47");
  await expect(row(page,Array.from(lines.slice(0,3).join("\r\n")+"\r\n").length)).not.toHaveAttribute("data-marked","true");
  await page.getByRole("navigation",{name:"Record pages"}).getByRole("button",{name:"Next"}).click();
  await expect(row(page,start)).toHaveAttribute("data-marked","true");
  expect(await read(page,rec)).toEqual(ack);
});

async function saveReceipt(page:Page,rec:Receipt) {
  await page.locator("#case-pick-receipt").click();
  const result=saved(page,rec);
  await page.locator("#case-save-links").click();
  const res=await result;
  expect(res.status()).toBe(200);
  await expect(page.locator("#case-receipt")).toContainText("Links saved for this version");
  return {packet:await res.json(),body:res.request().postDataJSON()};
}
test("C12 clear has one null acknowledgement; a second writer recovers identical choices but invalidates the old clear",async({page,context})=>{
  const rec=await load(page);
  const {packet,body}=await saveReceipt(page,rec);
  const writes:unknown[]=[];
  page.on("request",r=>{if(r.method()==="PUT"&&r.url().endsWith(path(rec))) writes.push(r.postDataJSON());});
  await page.locator("#case-pick-receipt").click();
  await expect(selected(page)).toHaveCount(0);
  await expect(page.locator("#case-save-links")).toBeDisabled();
  await page.locator("#case-clear-links").click();
  await page.locator("#case-cancel-clear").click();
  expect(await read(page,rec)).toEqual(packet);
  expect(writes).toEqual([]);
  await page.locator("#case-clear-links").press("Enter");
  const done=saved(page,rec);
  await page.locator("#case-confirm-clear").press("Enter");
  const cleared=await (await done).json();
  const clear={...body,expected_receipt:packet.receipt,choices:null};
  expect(writes).toEqual([clear]);
  expect(cleared.choices).toBeNull();
  expect(cleared.receipt).not.toBe(packet.receipt);
  expect((await (await page.request.put(path(rec),{data:clear})).json())).toEqual(cleared);
  await page.reload();
  await expect(page.locator("#case-record")).toHaveValue("");
  await expect(page.locator("#case-clear-links")).toHaveCount(0);
  // A different tab writes the original links again. Content equality is not
  // authorization to replay the intervening removal (A → null → A).
  const peer=await context.newPage();
  try {
    await peer.goto("/");
    await expect(peer.locator("#branch-select")).toHaveValue(rec.branch_id);
    await scope(peer);
    const replacement=await saveReceipt(peer,rec);
    expect(replacement.packet.choices).toEqual(packet.choices);
    expect(replacement.packet.receipt).not.toBe(packet.receipt);
    const stale=await page.request.put(path(rec),{data:clear});
    expect(stale.status()).toBe(409);
    expect(await stale.text()).not.toContain("8732");
    expect(await read(page,rec)).toEqual(replacement.packet);
  } finally {await peer.close();}
});

for(const hide of [true,false]) test("V2.3 superseded pending acknowledgement cannot navigate: "+(hide?"hidden editor":"still visible"),async({page})=>{
  const rec=await load(page);
  await page.locator("#case-pick-receipt").click();
  let release!:()=>void, observed!:()=>void;
  const wait=new Promise<void>(r=>{release=r;});
  const onServer=new Promise<void>(r=>{observed=r;});
  const requests:string[]=[];
  await page.route("**/case-receipt",async route=>{
    if(route.request().method()!=="PUT") return route.continue();
    requests.push(route.request().method());
    const ack=await route.fetch();
    expect(ack.status()).toBe(200);
    observed();
    await wait;
    await route.fulfill({response:ack});
  });
  try {
    await page.locator("#case-board").click();
    await page.locator("#case-leave-save").click();
    await onServer;
    if(hide) {
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
      await expect(page.locator("#case-record,#case-lines,#case-save-links,.case-line")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText("#8732");
    }
    const held=await read(page,rec);
    expect(held.choices.picks.receipt).toMatchObject({start:976,end:1040});
    const peer={version:1,base_rev:0,source_id:held.source_id,source_sha256:held.source_sha256,
      expected_receipt:held.receipt,choices:null};
    const next=await page.request.put(path(rec),{data:peer});
    expect(next.status()).toBe(200);
    const current=await next.json();
    if(hide) {
      const restored=page.waitForResponse(r=>r.request().method()==="GET"&&r.url().includes(path(rec)+"?"));
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
      await restored;
      await expect(page.locator("#case-record")).toHaveValue("");
    }
    const finished=page.waitForEvent("requestfinished",r=>r.method()==="PUT"&&r.url().endsWith(path(rec)));
    release();
    await finished;
    await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    await expect(page.locator("#case-view")).toHaveAttribute("aria-pressed","true");
    if(!hide){
      await expect(page.locator("#case-refresh")).toBeVisible();
      await expect(page.locator("#case-record")).toHaveCount(0);
      await page.locator("#case-refresh").click();
    }
    await expect(page.locator("#case-record")).toHaveValue("");
    await expect(selected(page)).toHaveCount(0);
    expect(await read(page,rec)).toEqual(current);
    expect(requests).toEqual(["PUT"]);
  } finally {release();}
});

const sensitive=Q47+"\n16:06 | Local log | "+token;
async function privacy(page:Page) {
  const leaks:string[]=[];
  const origin=new URL(page.url()).origin;
  page.on("pageerror",e=>leaks.push("uncaught "+e.name));
  page.on("console",m=>{if(m.text().includes(token)) leaks.push("console");});
  page.on("download",()=>leaks.push("download"));
  page.on("websocket",()=>leaks.push("socket"));
  page.on("request",r=>{
    const u=new URL(r.url());
    if(u.origin!==origin || r.url().includes(token) || (r.postData()||"").includes(token)
       || /\/(deconstruct|stress|synthesi[sz]e|analytics|telemetry|studio-export)(\/|$)/.test(u.pathname))
      leaks.push("outbound "+r.method());
  });
  return async()=>{
    expect(leaks).toEqual([]);
    const capture=await page.evaluate(async()=>{
      const text=[...document.querySelectorAll('[title],[aria-live],[role="tooltip"],[role="status"],[role="alert"]')]
        .map(el=>el.getAttribute("title")+(el.matches("[title]")?"":el.textContent??""));
      return JSON.stringify([localStorage,sessionStorage,location.href,history.state,document.title,
        document.cookie,await caches.keys(),await indexedDB.databases(),text]);
    });
    expect(capture.includes(token)).toBe(false);
    expect(JSON.stringify(await page.context().storageState({indexedDB:true})).includes(token)).toBe(false);
  };
}

test("C31 local scope: no transfer to a different same-title, same-revision, identical-text project",async({page})=>{
  const a=await load(page,sensitive),safe=await privacy(page);
  const original=await saveReceipt(page,a);
  await safe();
  const b=await create(page,sensitive);
  const blank=await read(page,b);
  expect(blank.source_sha256).toBe(original.packet.source_sha256);
  expect(blank.base_rev).toBe(original.packet.base_rev);
  expect(blank.source_id).not.toBe(a.source_id);
  expect(blank.receipt).not.toBe(original.packet.receipt);
  const wrong=await page.request.put(path(b),{data:original.body});
  expect(wrong.status()).toBe(409);
  expect((await wrong.text()).includes(token)).toBe(false);
  // Deliberately corrupt the return path with the other real scope's response.
  // Both records have identical line text, SHA, title and base revision.
  // Fresh browser context: no previous synthetic project choice.
  const second=await page.context().browser()!.newPage();
  try {
    await second.route("**/case-receipt?*",route=>route.fulfill({json:original.packet}),{times:1});
    await second.goto(new URL("/",page.url()).href);
    await expect(second.locator("#branch-select")).toHaveValue(b.branch_id);
    await expect(second.locator("#case-refresh")).toBeVisible();
    await expect(second.locator("#case-record,.case-line,#source-body")).toHaveCount(0);
    await expect(second.locator("body")).not.toContainText(token);
    await second.locator("#case-refresh").press("Enter");
    await expect(second.locator("#case-record")).toHaveValue("");
    await expect(selected(second)).toHaveCount(0);
  } finally {await second.close();}
  expect(await read(page,b)).toEqual(blank);
  await safe();
});

test("V2.3 withdrawal and reinstatement invalidate even a previously acknowledged draft",async({page})=>{
  const rec=await load(page,sensitive),safe=await privacy(page);
  const before=await saveReceipt(page,rec);
  await page.locator("#case-pick-approval").click();
  const url="/api/blueprints/"+rec.blueprint.id+"/withdrawals";
  const reason={actor:"Synthetic custodian",reason:"Permissions check"};
  const revoke=await page.request.post(url,{data:{...reason,subject_kind:"source",subject_id:rec.source_id}});
  expect(revoke.status()).toBe(201);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#case-refresh")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(token);
  await expect(page.locator("#case-record,#source-body,.case-line")).toHaveCount(0);
  const reinstate=await page.request.post(url+"/"+(await revoke.json()).id+"/reinstate",{data:reason});
  expect(reinstate.status()).toBe(201);
  const renewed=await read(page,rec);
  expect(renewed.choices).toBeNull();
  expect(renewed.receipt).not.toBe(before.packet.receipt);
  const refused=await page.request.put(path(rec),{data:before.body});
  expect(refused.status()).toBe(409);
  await page.locator("#case-refresh").press("Enter");
  await expect(page.locator("#case-record")).toHaveValue("");
  await expect(selected(page)).toHaveCount(0);
  await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
  await safe();
});

for (const restored of [false,true]) test("C12 lost acknowledgement replay stops after a competing edit" + (restored?" and ABA":""),async({page,context})=>{
  const rec=await load(page);
  await page.locator("#case-pick-receipt").click();
  const sent:number[]=[];
  await page.route("**/case-receipt",async route=>{
    if(route.request().method()!=="PUT")return route.continue();
    sent.push(sent.length+1);
    if(sent.length>1) return route.continue();
    const actual=await route.fetch();
    expect(actual.status()).toBe(200);
    return route.abort("failed");
  });
  await page.locator("#case-save-links").press("Enter");
  await expect(page.locator("#case-retry-save")).toBeVisible();
  const lost=await read(page,rec);
  const peer=await context.newPage();
  try {
    await peer.goto("/");
    await expect(peer.locator("#case-record")).toHaveValue("Q47");
    await peer.locator("#case-pick-deadline").click();
    const updated=saved(peer,rec);
    await peer.locator("#case-save-links").click();
    let winner=await (await updated).json();
    expect(winner.choices).not.toEqual(lost.choices);
    if (restored) {
      // A → B → A. Identical display is not the original write generation.
      await peer.locator("#case-pick-deadline").click();
      const returned=saved(peer,rec);
      await peer.locator("#case-save-links").click();
      winner=await (await returned).json();
      expect(winner.choices).toEqual(lost.choices);
      expect(winner.receipt).not.toBe(lost.receipt);
    }
    await page.locator("#case-retry-save").press("Enter");
    await expect(page.locator("#case-refresh")).toBeVisible();
    expect(sent).toHaveLength(1); // revalidate before any retry against a different generation
    expect(await read(page,rec)).toEqual(winner);
  } finally {await peer.close();}
});

test("V2.3 hidden while Evidence first opens: a delayed valid GET cannot expose the private body",async({page})=>{
  const rec=await load(page,sensitive);
  await saveReceipt(page,rec);
  await page.locator("#studio-sources").click();
  await expect(page.locator("#source-list button").first()).toBeVisible();
  let release!:()=>void,viewed!:()=>void;
  const pending=new Promise<void>(r=>{release=r;});
  const authorized=new Promise<void>(r=>{viewed=r;});
  await page.route("**/case-receipt?*",async route=>{
    const res=await route.fetch();
    expect(res.status()).toBe(200);
    viewed();
    await pending;
    await route.fulfill({response:res});
  },{times:1});
  try {
    await page.locator("#source-list button").first().click();
    await authorized;
    // Simulate a document visibility change while the network is still paused;
    // no receipt, source, or application state is synthesized by this event.
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{configurable:true,value:true});
      Object.defineProperty(document,"visibilityState",{configurable:true,value:"hidden"});
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const got=page.waitForEvent("requestfinished",r=>r.method()==="GET"&&r.url().includes(path(rec)+"?"));
    release();
    await got;
    // Prove absence after the browser callback has actually had time to settle.
    await page.evaluate(()=>new Promise<void>(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
    await expect(page.locator("#source-body")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(token);
  } finally {release();}
});

for(const mode of ["keyboard","touch"] as const) test.describe("C09–10 "+mode,()=>{
  test.use(mode==="touch"?{hasTouch:true,viewport:{width:390,height:844}}:{viewport:{width:1280,height:799}});
  test("timing requires a receipt and a deadline; exact equality is not strictly before",async({page})=>{
    const source=Q47.replace("by 16:00 inclusive","before 16:00");
    expect(source).not.toEqual(Q47);
    const rec=await load(page,source);
    const activate=async(id:string)=>{const b=page.locator(id);if(mode==="touch")await b.tap();else await b.press("Enter");};
    await activate("#case-pick-submitted");
    await activate("#case-pick-receipt");
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
    await expect(page.locator("#case-shift")).toHaveCount(0);
    // A strict deadline without the extra “inclusive/exclusive” keyword is
    // deliberately mapped by the operator, not guessed from a text fragment.
    await link(page,1041,"deadline");
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
    await page.locator("#case-cutoff").fill("16:00");
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
    await page.locator("#case-boundary").selectOption("before");
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","late");
    await expect(page.locator("#case-outcome")).toContainText(/before 16:00/i);
    await link(page,734,"approval");
    await expect(page.locator("#case-approval")).not.toContainText("15:56");
    await expect(page.locator("#case-shift")).toHaveCount(0);
    await activate("#case-pick-approval");
    await expect(page.locator("#case-coverage")).toContainText(/unverified|unknown|not (?:confirmed|verified|observed|proven)/i);
    const save=saved(page,rec);
    await activate("#case-save-links");
    const ack=await (await save).json();
    expect(ack.choices.inclusive).toBe(false);
    expect(ack.choices.picks.approval).toMatchObject({revision:"R2",start:902,end:937});
    for(const [minutes,times] of [["1",/15:55.+15:57.+16:01/],["2",/15:54.+15:56.+16:00/]] as const) {
      const input=page.locator("#case-shift");
      if(mode==="touch") await input.tap();
      else await input.focus();
      await input.fill(minutes);
      await expect(page.locator("#case-shift-result")).toContainText(times);
      await expect(page.locator("#case-shift-result")).toContainText("Still late");
      await expect(page.locator("#case-outcome")).toContainText("16:02");
      await expect(page.locator("#case-approval")).toContainText("15:56");
    }
    expect(await read(page,rec)).toEqual(ack);
  });
});
