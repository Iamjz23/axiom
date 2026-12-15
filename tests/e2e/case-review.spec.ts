import {test, expect, type Page} from "@playwright/test";
import {randomUUID} from "node:crypto";

const source = ["15:56 | Lead | Q47/R2 approved HOLD-BACK", "16:02 | Buyer | Q47/R2 receipt FUTURE",
  "Q47/R2 due by 16:00 inclusive", "15:58 | Desk | Q47/R2 uploaded SENT",
  "Q47/R2 requirements REQ", "Q47/R2 contents SENT", "6 controllers", "4 controllers"];
async function start(page:Page,attach=false) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#lens-role_mastery").click();
  await page.locator("#studio-prompt").fill(source.join("\n"));
  const created=page.waitForResponse(r=>r.url().endsWith("/api/case-intake"));
  await page.locator("#case-save").click();
  const record=await (await created).json();
  if(attach){
    await page.locator("#studio-sources").click();
    await page.locator("#source-list button").first().click();
    const body=page.locator("#source-body");
    await expect(body).toHaveValue(source.join("\n"));
    await body.evaluate((el:HTMLTextAreaElement)=>{
      const start=el.value.indexOf("16:02");
      el.focus(); el.setSelectionRange(start,el.value.indexOf("\n",start));
    });
    await page.locator("#use-selection").click();
    await page.locator("#attach-claim").click();
    await expect.poll(async()=> (await (await page.request.get("/api/branches/"+record.branch_id)).json()).rev).toBe(1);
    await page.keyboard.press("Escape");
  }
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  await page.locator("#case-clock").check();
  const roles=["approval","receipt","deadline","submitted","requirements","contents"];
  for(const [i,role] of roles.entries()){
    const line=page.locator(".case-line").nth(i);
    await line.locator(".line-details").click();
    await line.locator("select").selectOption(role);
  }
  await page.locator("#case-save-links").click();
  await page.locator("#case-review-open").click();
  await expect(page.locator("#review-first")).toHaveValue("");
  await page.locator("#review-first").selectOption("entry");
  await page.locator("#review-save-first").click();
  await expect(page.locator("#review-contrary")).toHaveValue("");
  await page.locator("#review-as-of").fill("16:00");
  for (const [i,role] of roles.entries()) {
    await page.locator("#review-known-"+role).fill(["16:05","16:02","09:00","15:58","09:00","15:58"][i]);
  }
  await page.locator("#review-save-window").click();
  await expect(page.locator("#case-review")).toContainText("16:00");
  return record;
}
test("as-known suppresses late observations; retrospective keeps both choices; moved head clears",async({page})=>{
  const record=await start(page);
  const path="/api/branches/"+record.branch_id;
  const review=page.locator("#case-review");
  await expect(review).not.toContainText(/HOLD-BACK|FUTURE|15:56|16:02|16:05/);
  await expect(page.locator(".case-lines")).toHaveCount(0);
  await page.locator("#review-retrospective").click();
  await expect(review).toContainText("16:02");
  await expect(review).toContainText(/2 min/);
  await page.locator("#review-edit").click();
  await page.locator("#review-contrary").selectOption("receipt");
  await page.locator("#review-revised").selectOption("dependency");
  await page.locator("#review-save-revision").click();
  await expect(review).toContainText(/dependency/i);
  await page.reload();
  await page.locator("#case-review-open").click();
  await page.locator("#review-retrospective").click();
  await expect(review).toContainText(/dependency/i);
  const p=await (await page.request.get(path+"/case-receipt?base_rev=0")).json();
  const route=path+"/case-reviews";
  const state=await (await page.request.get(route+"?base_rev=0&mapping_receipt="+p.receipt)).json();
  const res=await page.request.post(route,{data:{version:1,command_id:randomUUID().replaceAll("-",""),
    base_rev:0,mapping_receipt:p.receipt,expected_parent:state.review_head,kind:"withdraw_review",body:{}}});
  expect(res.status()).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.locator("#review-blocked")).toBeVisible();
  await expect(page.locator("#case-receipt")).not.toContainText(/HOLD-BACK|FUTURE|15:56|16:02|dependency/i);
});

// Three readers share one projection. The item attestations are entered by
// hand, not seeded by the application or derived from the timing report.
test("package quantities, focus refresh, and the current selected and textual target",async({page})=>{
  const record=await start(page);
  await page.locator("#review-edit").click();
  await page.getByRole("radio",{name:"Upload"}).check();
  for (const [side,ref,line,quantity] of [["required","REQ","7","6"],["submitted","SENT","8","4"]]) {
    const group=page.getByTestId("manifest-"+side);
    await group.getByLabel("Package reference").fill(ref);
    await group.getByRole("button",{name:"Add "+side+" line"}).click();
    for(const [name,value] of [["Source line",line],["Item key","controller"],["Variant","C2"],["Unit","ea"],["Quantity",quantity]]){
      await group.getByLabel(name,{exact:true}).fill(value);
    }
    await group.getByLabel("Complete list").check();
  }
  const otherSave=page.locator("#review-save-window");
  await expect(otherSave).toBeDisabled();
  expect((await otherSave.boundingBox())!.height).toBeLessThan(60);
  await expect(page.locator("#review-unsaved")).toContainText(/package/i);
  const checked=page.waitForResponse(r=>r.url().includes("case-reviews?"));
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await checked;
  await expect(page.getByTestId("manifest-required").getByLabel("Quantity")).toHaveValue("6");
  await page.getByRole("button",{name:"Save package review"}).click();
  const summary=page.locator("[data-review=readout]");
  await expect(summary).toContainText("short 2 ea");
  const result=(await summary.textContent())!;
  await page.locator("#case-board").click();
  const board=page.locator("[data-review=board]");
  await expect(board).toHaveText(result);
  await page.locator("#studio-tools").click();
  await expect(page.locator("[data-review=text]")).toHaveText(result);
  await page.locator("#outline-case-handoff").click();
  await expect(page.locator("[data-review=selected]")).toHaveText(result);
  const path="/api/branches/"+record.branch_id+"/case-receipt";
  const packet=await (await page.request.get(path+"?base_rev=0")).json();
  const {base_rev,source_id,source_sha256,choices}=packet;
  expect((await page.request.put(path,{data:{version:1,base_rev,source_id,source_sha256,choices,
    expected_receipt:packet.receipt}})).status()).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event("focus")));
  await expect(page.locator("[data-review]")).toHaveCount(0);
  await expect(page.getByText("Review unavailable.",{exact:false})).toBeVisible();
});

test("lost save replay uses the original command once; revoked delayed ACK cannot return the source",async({page})=>{
  const attempts:string[]=[];
  let first=true,block=false;
  let release!:()=>void,started!:()=>void;
  const wait=new Promise<void>(resolve=>release=resolve);
  const captured=new Promise<void>(resolve=>started=resolve);
  await page.route("**/case-reviews",async route=>{
    if(route.request().method()!=="POST")return route.continue();
    const result=await route.fetch();
    if (route.request().postDataJSON().kind==="prediction") {
      attempts.push(route.request().postData()!);
      if(first){first=false;return route.abort();}
    }
    if(block){started();await wait;}
    return route.fulfill({response:result});
  });
  const record=await start(page);
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toBe(attempts[1]);
  await page.locator("#review-edit").click();
  block=true;
  await page.locator("#review-as-of").fill("16:10");
  await page.locator("#review-save-window").click();
  await captured;
  const changed=await page.request.post("/api/blueprints/"+record.blueprint.id+"/withdrawals",{data:{
    subject_kind:"source",subject_id:record.source_id,actor:"Fixture",reason:"Withheld"}});
  expect(changed.status()).toBe(201);
  release();
  await expect(page.locator("#review-blocked")).toBeVisible();
  await expect(page.locator("#case-receipt")).not.toContainText(/FUTURE|HOLD-BACK|16:02/);
  await expect(page.locator("[data-review]")).toHaveCount(0);
});

// A successful read can become stale in transit, even with the same mapping.
test("a delayed layer response cannot restore a superseded review",async({page})=>{
  const record=await start(page);
  let release!:()=>void,started!:(state:Record<string,string>)=>void;
  const wait=new Promise<void>(resolve=>release=resolve);
  const captured=new Promise<Record<string,string>>(resolve=>started=resolve);
  await page.route("**/case-reviews?*",async route=>{
    const result=await route.fetch();
    started(await result.json());
    await wait;
    return route.fulfill({response:result});
  },{times:1});
  await page.locator("#review-retrospective").click();
  const prior=await captured;
  const response=await page.request.post("/api/branches/"+record.branch_id+"/case-reviews",{data:{
    version:1,command_id:randomUUID().replaceAll("-",""),base_rev:0,mapping_receipt:prior.mapping_receipt,
    expected_parent:prior.review_head,kind:"withdraw_review",body:{}}});
  expect(response.status()).toBe(200);
  release();
  await expect(page.locator("#review-blocked")).toBeVisible();
  await expect(page.locator("#case-receipt")).not.toContainText(/16:02|FUTURE|HOLD-BACK/);
});

// A separate attached quotation has no reviewed known-at clock of its own.
test("a saved graph quotation cannot bypass historical disclosure through the board",async({page})=>{
  await start(page,true);
  await expect(page.locator("#case-board")).toBeDisabled();
  await expect(page.locator("#review-board-limit")).toContainText("unreviewed");
  await expect(page.locator("#inspector,#tab-evidence,.react-flow__node")).toHaveCount(0);
  await expect(page.locator("#case-receipt")).not.toContainText(/16:02|FUTURE|HOLD-BACK/);
});
