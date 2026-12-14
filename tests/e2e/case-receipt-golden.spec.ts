import { expect, test, type Locator, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import type { GraphPayload } from "../../web/src/domain/snapshot";
import { Q47 } from "./q47";

test.use({ viewport: { width: 1440, height: 906 } });
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const intake = "/api/case-intake";
const digest = "e5530a77ed8134d0ab16152df80c9f5a946b5b4a4fa73f9cf14df94f9dc20dda";
const command = () => ({ command_id: randomUUID().replaceAll("-", ""), title: "Synthetic bid desk", text: Q47 });

async function enter(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  // A previous gate journey may have opened a different project. The measured
  // task starts at the injector, like B1, never in an existing user's case.
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await expect(page.locator("#studio-prompt")).toBeVisible();
}

async function original(page: Page, id: string, text = Q47) {
  const res=await page.request.get("/api/sources/" + id);
  expect(res.ok()).toBe(true);
  expect(await res.json()).toMatchObject({ id, text, sha256: sha(text), version: 1, share_scope: "private" });
}

// This is a scripted task, not a measurement of human learning or human time.
// Log each deliberate click, whole text insertion and necessary scroll.
// Count clipping inside the receipt pane, not just at the viewport edge.
function actions(page: Page) {
  const log: string[] = [];
  const start=Date.now();
  async function visible(control: Locator) {
    await expect(control).toBeVisible();
    if(!await control.evaluate(el=>new Promise<boolean>(resolve=>{
      const observer=new IntersectionObserver(entries=>{
        observer.disconnect();
        resolve(entries[0].intersectionRatio >= .999);
      });
      observer.observe(el);
    }))) {
      log.push("scroll");
      await control.scrollIntoViewIfNeeded();
    }
  }
  return {
    async click(id: string) {
      const control=page.locator(id);
      await visible(control);
      log.push("click "+id);
      await control.click();
    },
    async insert(text: string) {
      log.push("insert");
      // The same single text insertion as B1; do not overwrite the OS clipboard.
      await page.keyboard.insertText(text);
    },
    async finish() {
      const report={activations:log.length,automationMs:Date.now()-start,log};
      await test.info().attach("case-actions", {body:JSON.stringify(report),contentType:"application/json"});
      console.log("Q47 scripted proxy", JSON.stringify(report));
      expect(log.length).toBeLessThanOrEqual(20);
    },
  };
}

test("B1 packet: one private paste to conditional receipt, without wire drags or a provider",async({page,baseURL})=>{
  expect(Q47.length).toBe(1534);
  expect(Buffer.byteLength(Q47)).toBe(1543);
  expect(sha(Q47)).toBe(digest);
  const before=await (await page.request.get("/api/usage")).json();
  expect(before.provider).toBe("fixture");
  const writes: string[]=[], denied: string[]=[];
  await page.route("**/*",async route=>{
    const request=route.request();
    const {origin,pathname}=new URL(request.url());
    if(origin!==new URL(baseURL!).origin || /\/api\/(deconstruct|stress|probe|synthesi[sz]e|actions)(\/|$)/.test(pathname)){
      denied.push(pathname);
      return route.abort();
    }
    if(!["GET","HEAD"].includes(request.method())) writes.push(pathname);
    return route.continue();
  });
  await enter(page);
  const action=actions(page);
  await action.click("#lens-role_mastery");
  await action.click("#studio-prompt");
  await action.insert(Q47);
  await expect(page.locator("#studio-prompt")).toHaveValue(Q47);
  await expect(page.locator("#case-size")).toContainText(/1,?534/);
  await expect(page.locator("#case-size")).toContainText(/1,?543/);
  expect(writes).toEqual([]);
  const save=page.waitForResponse(r=>r.url().endsWith(intake) && r.request().method()==="POST");
  await action.click("#case-save");
  const result=await save;
  expect(result.ok()).toBe(true);
  const record=await result.json();
  expect(record).toMatchObject({source_sha256:digest,rev:0});
  expect(result.request().postDataJSON().text).toBe(Q47);
  const report=page.locator("#case-receipt");
  await expect(report).toBeVisible();
  for(const [control,value] of [["#case-record","Q47"],["#case-revision","R2"]]) {
    await expect(page.locator(control)).toHaveValue("");
    await action.click(control);
    await action.insert(value);
  }
  await action.click("#case-clock");
  const picks={
    requirements:[395,566], requested:[794,856], assigned:[857,901], approval:[902,937],
    submitted:[938,975], receipt:[976,1040], deadline:[1041,1203]
  };
  for(const slot of Object.keys(picks)) await action.click("#case-pick-"+slot);
  const outcome=page.locator("#case-outcome");
  await expect(outcome).toHaveAttribute("data-outcome","late");
  await expect(outcome).toContainText(/16:02/);
  await expect(outcome).toContainText(/2 min/);
  await expect(page.locator("#case-approval")).toContainText("15:56");
  await expect(page.locator("#case-approval")).toContainText("Pricing lead");
  await expect(page.locator("#case-approval")).toContainText(/not permission/i);
  await expect(page.locator("#case-gap")).toContainText(/82 min|1 h(?:our)? 22/);
  await expect(page.locator("#case-gap")).toContainText(/not measured labor or queue/i);
  await expect(page.locator("#case-coverage")).toContainText(/unverified|unknown|not (?:confirmed|verified|observed|proven)/i);
  await expect(page.locator("#case-coverage")).toContainText(/manifest/i);
  await expect(page.locator("#case-margin")).toHaveCount(0);
  const route="/api/branches/"+record.branch_id+"/case-receipt";
  const linked=page.waitForResponse(r=>r.url().endsWith(route) && r.request().method()==="PUT");
  await action.click("#case-save-links");
  const received=await linked;
  expect(received.status()).toBe(200);
  const saved=await received.json();
  expect(saved.choices).toMatchObject({
    record:"Q47",revision:"R2",clock:"same_day",cutoff:"16:00",inclusive:true,
    picks:Object.fromEntries(Object.entries(picks).map(([slot,[start,end]])=>[slot,{start,end,revision:"R2"}])),
  });
  expect(saved.choices.picks.contents).toBeUndefined();
  expect(saved.choices.terms).toBeNull();
  await expect(report).toContainText("Links saved for this version");
  // The hypothetical tests a clock boundary; it does not authorize a release.
  await action.click("#case-shift");
  await action.insert("2");
  const conditional=page.locator("#case-shift-result");
  await expect(conditional).toContainText(/15:54.+15:56.+16:00/);
  await expect(conditional).toContainText(/meets timing only/i);
  await expect(conditional).toContainText(/not a forecast/i);
  await expect(report).toContainText("2 + 4 min");
  await expect(outcome).toHaveAttribute("data-outcome","late");
  await action.finish();
  if(process.env.AXIOM_STUDIO_SCREENS) {
    await page.screenshot({path:join(process.env.AXIOM_STUDIO_SCREENS,"q47-scripted.png"),animations:"disabled"});
  }
  // Further regression checks are outside the measured workflow above.
  await page.locator("#case-shift").fill("1");
  await expect(conditional).toContainText(/15:55.+15:57.+16:01/);
  await expect(conditional).toContainText("Still late");
  await page.locator("#case-pick-edited").click();
  await page.locator("#case-shift-event").selectOption("entry");
  await page.locator("#case-shift").fill("10");
  await expect(conditional).toContainText(/15:56.+15:58.+16:02/);
  await expect(report).toContainText("Assignment stays fixed");
  await expect(outcome).toHaveAttribute("data-outcome","late");
  await page.locator("#case-clock").uncheck();
  await expect(outcome).toHaveAttribute("data-outcome","unknown");
  await expect(page.locator("#case-gap")).toHaveText("Unknown");
  await expect(conditional).toHaveCount(0);
  expect(writes.filter(p=>p===intake)).toHaveLength(1);
  expect(denied).toEqual([]);
  await original(page,record.source_id);
  const latest=await page.request.get(route+"?base_rev=0&expected_receipt="+saved.receipt);
  expect(await latest.json()).toEqual(saved);
  const graph=(await (await page.request.get("/api/branches/"+record.branch_id)).json()).graph;
  expect(graph.nodes).toHaveLength(1);
  expect(graph.nodes[0].data.activeSeconds ?? null).toBeNull();
  expect(graph.edges).toEqual([]);
  await page.reload();
  await expect(outcome).toHaveAttribute("data-outcome","late");
  await expect(page.locator("#case-shift")).toHaveValue("");
  await expect(page.locator("#case-record")).toHaveValue("Q47");
  await expect(page.locator("#case-revision")).toHaveValue("R2");
  await page.locator("#case-revision").fill("R1");
  await expect(outcome).toHaveAttribute("data-outcome","unknown");
  await expect(page.locator("#case-approval")).not.toContainText("15:56");
  await expect(page.locator("#case-save-links")).toBeDisabled();
  expect(denied).toEqual([]);
  const after=await (await page.request.get("/api/usage")).json();
  expect(after.by_status).toEqual(before.by_status);
  expect(after.spent_or_held_microusd).toBe(before.spent_or_held_microusd);
});

test("a lost intake reply can be retried exactly, but not re-used for different evidence",async({page})=>{
  const data=command();
  const send=(text:string)=>page.request.post(intake,{data:{...data,text}});
  const first=await send(data.text);
  expect(first.ok()).toBe(true);
  expect(first.headers()["cache-control"]).toBe("no-store");
  const record=await first.json();
  const second=await send(data.text);
  expect(second.ok()).toBe(true);
  expect(await second.json()).toEqual(record);
  const changed=await send(data.text.replace("16:02 | Portal","15:59 | Portal"));
  expect(changed.status()).toBe(409);
  expect(await changed.text()).not.toContain("#8732");
  const sources=await (await page.request.get("/api/blueprints/"+record.blueprint.id+"/sources")).json();
  expect(sources.items).toHaveLength(1);
  expect(sources.items[0].id).toBe(record.source_id);
  await original(page,record.source_id);
});

test("same sentence twice: retain the exact selected occurrence and repeat target, including astral text", async({page})=>{
  // Selection is set directly for this offset oracle; not part of the measured journey.
  const receipt=Q47.slice(976,1040);
  const text="👩‍🎓 Imported note: "+receipt+"\n"+Q47;
  await enter(page);
  await page.locator("#studio-prompt").fill(text);
  await page.locator("#case-title").fill("Synthetic exact span");
  const req=page.waitForResponse(r=>r.url().endsWith(intake));
  await page.locator("#case-save").click();
  const saved=await (await req).json();
  expect(saved.target_id).toEqual(expect.any(String));
  await expect(page.locator("#case-receipt")).toBeVisible();
  await page.locator("#studio-sources").click();
  await page.locator("#source-list button").first().click();
  const body=page.locator("#source-body");
  await expect(body).toHaveValue(text);
  const target=page.locator("#claim-target");
  await target.selectOption(saved.target_id);
  const offsets = [text.lastIndexOf(receipt),text.indexOf(receipt)];
  const expected=[];
  for(const index of offsets) {
    const start=Array.from(text.slice(0,index)).length;
    expect(start).toBeLessThan(index); // UTF-16 positions cannot act as Python offsets.
    const end=start+receipt.length;
    await body.evaluate((e:HTMLTextAreaElement,[i,length])=>{
      e.focus(); e.setSelectionRange(i,i+length);
      e.dispatchEvent(new Event("select",{bubbles:true}));
    },[index,receipt.length]);
    const verified=page.waitForResponse(r=>r.url().endsWith("/locate"));
    await page.locator("#use-selection").click();
    const located=await verified;
    expect(located.request().postDataJSON()).toEqual({start,end,quote:receipt});
    expect(await located.json()).toMatchObject({status:"matched",span:{start,end},source_sha256:sha(text)});
    await expect(page.locator("#locate-result mark")).toHaveText(receipt);
    await expect(target).toHaveValue(saved.target_id);
    const write=page.waitForResponse(r=>r.url().endsWith("/api/branches/"+saved.branch_id) && r.request().method()==="PUT");
    await page.locator("#attach-claim").click();
    expect((await write).ok()).toBe(true);
    await expect(page.locator("#save-state")).toHaveText("Saved");
    expected.push({start,end,quote:receipt,hash:sha(text),targets:[saved.target_id]});
    const {graph}:{graph:GraphPayload}=await (await page.request.get("/api/branches/"+saved.branch_id)).json();
    const observed=graph.nodes.filter(n=>n.data.sourceId===saved.source_id).map(n=>({
      start:n.data.sourceStart,end:n.data.sourceEnd,quote:n.data.quote,hash:n.data.sourceSha256,
      targets:graph.edges.filter(e=>e.source===n.id && e.relation==="attaches_evidence").map(e=>e.target),
    }));
    expect(observed).toHaveLength(expected.length);
    expect(observed).toEqual(expect.arrayContaining(expected));
  }
  await original(page,saved.source_id,text);
});

test("source withdrawal invalidates private receipt reads and a replay of the original intake",async({page})=>{
  const data=command();
  const saved=await page.request.post(intake,{data});
  expect(saved.status()).toBe(201);
  const row=await saved.json();
  const path="/api/branches/"+row.branch_id+"/case-receipt?base_rev=0";
  const receipt=await page.request.get(path);
  expect(receipt.status()).toBe(200);
  expect(receipt.headers()["cache-control"]).toBe("no-store");
  const withdraw=await page.request.post("/api/blueprints/"+row.blueprint.id+"/withdrawals",{
    data:{subject_kind:"source",subject_id:row.source_id,reason:"End of synthetic rehearsal",actor:"Fixture steward"},
  });
  expect(withdraw.status()).toBe(201);
  for (const res of [await page.request.get(path), await page.request.post(intake,{data}),
    await page.request.get("/api/sources/"+row.source_id)]) {
    expect(res.status()).toBe(409);
    expect(res.headers()["cache-control"]).toBe("no-store");
    const text=await res.text();
    for(const denied of [digest,row.source_id,row.branch_id,"#8732","Q47",data.title]) expect(text).not.toContain(denied);
  }
});

test("identical text is not identical permission: mapping belongs to this project and source only",async({page})=>{
  async function issue() {
    const save=await page.request.post(intake,{data:command()});
    expect(save.status()).toBe(201);
    const record=await save.json();
    const url="/api/branches/"+record.branch_id+"/case-receipt";
    const read=await page.request.get(url+"?base_rev=0");
    expect(read.status()).toBe(200);
    const value=await read.json();
    expect(value).toMatchObject({
      version:1,branch_id:record.branch_id,base_rev:0,target_id:record.target_id,
      source_id:record.source_id,source_sha256:digest,choices:null,
      source:{id:record.source_id,text:Q47,share_scope:"private"},
      receipt:expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    return {url,value};
  }
  const a=await issue(), b=await issue();
  expect(a.value.source_id).not.toBe(b.value.source_id);
  expect(a.value.receipt).not.toBe(b.value.receipt);
  const data={version:1,base_rev:0,source_id:a.value.source_id,source_sha256:digest,expected_receipt:a.value.receipt,choices:null};
  for(const bad of [
    {source_id:b.value.source_id}, {expected_receipt:b.value.receipt}, {base_rev:1}, {source_sha256:"0".repeat(64)},
    {earned_cents:270000}, {winner:"earlier drafts"}, {choices:{on_time:true}},
  ]) {
    const failed=await page.request.put(a.url,{data:{...data,...bad}});
    expect([404,409,422]).toContain(failed.status());
    const error=await failed.text();
    for(const literal of [Q47.slice(0,30),"#8732",digest,a.value.receipt,b.value.receipt]) expect(error).not.toContain(literal);
  }
  for (const saved of [a,b]) {
    const check=await page.request.get(saved.url+"?base_rev=0&expected_receipt="+saved.value.receipt);
    expect(await check.json()).toEqual(saved.value);
  }
});

test("the receipt binds whole source lines, not a visually equal UTF-16 range or a previous save",async({page})=>{
  const prefix="📋 Operator copy:\r\n";
  const text=prefix+Q47.replaceAll("\n","\r\n");
  const save=await page.request.post(intake,{data:{...command(),text}});
  expect(save.status()).toBe(201);
  const rec=await save.json();
  const path="/api/branches/"+rec.branch_id+"/case-receipt";
  const initial=await (await page.request.get(path+"?base_rev=0")).json();
  const anchor={start:976+Array.from(prefix).length+12,end:1040+Array.from(prefix).length+12,revision:"R2"};
  expect(Array.from(text).slice(anchor.start,anchor.end).join("")).toBe(Q47.slice(976,1040));
  const choices={record:"Q47",revision:"R2",clock:"same_day",picks:{receipt:anchor},cutoff:"16:00",inclusive:true,terms:null};
  const payload={version:1,base_rev:0,source_id:rec.source_id,source_sha256:sha(text),expected_receipt:initial.receipt,choices};
  const partials=[
    {...anchor,start:anchor.start+1,end:anchor.end+1}, // JS code units, not Unicode code points
    {...anchor,end:anchor.end+1}, // CR is not part of the selected row
    {...anchor,start:anchor.start-1}, // LF belongs to the previous break
    {...anchor,start:anchor.start+8}, // cannot cut off the timestamp
  ];
  for (const receipt of partials) {
    const bad=await page.request.put(path,{data:{...payload,choices:{...choices,picks:{receipt}}}});
    expect(bad.status()).toBe(422);
    expect(await bad.text()).not.toContain("Q47");
  }
  const ok=await page.request.put(path,{data:payload});
  expect(ok.status()).toBe(200);
  const confirmed=await ok.json();
  expect(confirmed).toMatchObject({choices,source:{text,share_scope:"private"},base_rev:0});
  expect(confirmed.receipt).not.toBe(initial.receipt);
  expect(await (await page.request.put(path,{data:payload})).json()).toEqual(confirmed);
  const stale=await page.request.put(path,{data:{...payload,choices:{...choices,cutoff:"16:03"}}});
  expect(stale.status()).toBe(409);
  expect(await (await page.request.get(path+"?base_rev=0")).json()).toEqual(confirmed);
  await original(page,rec.source_id,text);
});

for(const [refresh,status] of [["10:00:00","withheld"],["10:06:00","matched"]]) {
  test("same status and rule at "+refresh+": "+status+" for the decision, never authorization",async({page})=>{
    const text=[
      "Status handoff | 1",
      "Scope | A | J3 | 2026-12-01T10:00:00Z | 2026-12-01T10:06:00Z",
      "Status | A | J3 | 2026-12-01T"+refresh+"Z | Pending Sync Approval",
      "Rule | Pending Sync Approval | Finance approver | Inspect the matching hold | Confirm linked decision | No live change | Discard draft",
    ].join("\n");
    await enter(page);
    await page.locator("#studio-prompt").fill(text);
    await page.locator("#case-save").click();
    const handoff=page.locator("#status-handoff");
    await expect(handoff).toHaveAttribute("data-status",status);
    await expect(page.locator("#case-outcome,#case-shift-result")).toHaveCount(0);
    if(status==="matched") {
      for(const part of ["Pending Sync Approval","Finance approver","Inspect the matching hold",
        "Expected, not observed","No live change","Discard draft","does not authorize an action"]) {
        await expect(handoff).toContainText(part);
      }
      await handoff.getByRole("button",{name:"View status on line 3",exact:true}).click();
      const source=page.locator("#source-body");
      await expect(source).toHaveValue(text);
      await expect.poll(()=>source.evaluate((el:HTMLTextAreaElement)=>
        el.value.slice(el.selectionStart,el.selectionEnd)
      )).toBe(text.split("\n")[2]);
    } else {
      await expect(handoff).toContainText("Check the status first");
      await expect(handoff).toContainText(/not refreshed|wasn.t refreshed/);
      await expect(handoff).not.toContainText(/Finance approver|Pending Sync Approval/);
      await expect(handoff.getByRole("button",{name:/View status/})).toHaveCount(0);
    }
  });
}

test("a legacy CRM tick cannot establish current authority; commercial math needs explicit inputs and links",async({page})=>{
  await enter(page);
  await page.locator("#studio-prompt").fill(Q47);
  const created=page.waitForResponse(r=>r.url().endsWith(intake));
  await page.locator("#case-save").click();
  const {branch_id,blueprint,source_id}=await (await created).json();
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  await page.locator("#case-clock").check();
  await page.locator("#case-pick-submitted").click();
  const manual=async (start:number,role:string)=>{
    const line=page.locator('.case-line[data-start="'+start+'"]');
    await line.locator(".line-details").click();
    await line.getByRole("combobox").selectOption(role);
  };
  await manual(734,"approval");
  await expect(page.locator("#case-approval")).toHaveText(/unverified|conflict/i);
  await page.locator("#case-pick-approval").click();
  await expect(page.locator("#case-approval")).toContainText("Pricing lead");
  await manual(593,"terms");
  await page.locator("#case-pick-rule").click();
  await page.locator(".case-money summary").click();
  await page.locator(".case-money select").selectOption("CAD");
  for(const [field,value] of [["price","1900000"],["net","1600000"],["floor_bps","1500"]]) {
    await page.locator("#case-"+field).fill(value);
  }
  const margin=page.locator("#case-margin");
  await expect(margin).toHaveCount(0); // blank freight is not zero
  await page.locator("#case-freight").fill("30000");
  await expect(margin).toContainText("14.21%");
  await expect(margin).toContainText(/lead review required/i);
  await expect(page.locator("#case-coverage")).toContainText(/unverified/i);
  const path="/api/branches/"+branch_id+"/case-receipt";
  const saved=page.waitForResponse(r=>r.url().endsWith(path) && r.request().method()==="PUT");
  await page.locator("#case-save-links").click();
  const packet=await (await saved).json();
  expect(packet.choices.terms).toEqual({currency:"CAD",price:1900000,net:1600000,freight:30000,floor_bps:1500});
  await expect(page.locator("#case-receipt")).toContainText("Links saved for this version");
  const revoke=await page.request.post("/api/blueprints/"+blueprint.id+"/withdrawals",{data:{
    subject_kind:"source",subject_id:source_id,reason:"End of fictional exercise",actor:"Test steward",
  }});
  expect(revoke.status()).toBe(201);
  // Simulate the browser's return-to-tab notification, not a response.
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#case-refresh")).toBeVisible();
  await expect(page.locator("#case-receipt")).not.toContainText(/8732|14\.21%|Pricing lead/);
  await expect(page.locator("#case-save-links")).toHaveCount(0);
});
