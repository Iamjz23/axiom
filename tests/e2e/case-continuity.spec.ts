import { expect, test, type Page } from "@playwright/test";
import { Q47 } from "./q47";

test.use({viewport:{width:1280,height:799},reducedMotion:"reduce"});
const route="**/api/branches/*/case-receipt*";
async function start(page:Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(!await page.locator("#studio-injector").count()) await page.locator("#studio-target").press("Enter");
  await page.locator("#studio-prompt").fill(Q47);
  await page.locator("#case-save").press("Enter");
  await page.locator("#case-record").fill("Q47");
  await page.locator("#case-revision").fill("R2");
  const id=await page.locator("#branch-select").inputValue();
  return "/api/branches/"+id+"/case-receipt";
}
async function partial(page:Page) {
  const path=await start(page);
  const row=page.locator('.case-line[data-start="593"]');
  await row.locator(".line-details").press("Enter");
  await row.getByRole("combobox").selectOption("terms");
  await page.locator("#case-pick-rule").press("Enter");
  await page.locator(".case-money summary").press("Enter");
  await page.locator("#case-price").fill("25.");
  await page.locator("#case-net").fill("0");
  return path;
}
async function inspect(page:Page) {
  const row=page.locator('.case-line[data-start="976"]');
  await row.locator(".line-details").press("Enter");
  const original=row.getByRole("button",{name:"Open original line"});
  await original.focus();
  const scroll=await page.locator(".case-lines").evaluate(el=>el.scrollTop);
  await original.press("Enter");
  await expect(page.locator("#source-body")).toHaveValue(Q47);
  return {scroll,original};
}
async function expectPartial(page:Page) {
  await expect(page.locator("#case-record")).toHaveValue("Q47");
  await expect(page.locator("#case-revision")).toHaveValue("R2");
  await expect(page.locator(".case-line[data-marked]")).toHaveCount(2);
  await expect(page.locator("#case-price")).toBeVisible();
  await expect(page.locator("#case-price")).toHaveValue("25.");
  await expect(page.locator("#case-net")).toHaveValue("0");
  await expect(page.locator("#case-freight")).toHaveValue("");
  await expect(page.locator("#case-margin")).toHaveCount(0);
  await expect(page.locator("#case-save-links")).toBeDisabled();
}
test("inspect_preserves_current_draft: close returns exact focus, line, amount lexemes and scroll",async({page})=>{
  await partial(page);
  const {scroll,original}=await inspect(page);
  await page.keyboard.press("Escape");
  await expectPartial(page);
  await expect(original).toBeFocused();
  await expect.poll(()=>page.locator(".case-lines").evaluate(el=>el.scrollTop)).toBe(scroll);
});
test("leave_dirty_mapping: invalid save, stay, then deliberate discard only",async({page})=>{
  await partial(page);
  const writes:string[]=[];
  page.on("request",r=>{if(r.method()==="PUT") writes.push(new URL(r.url()).pathname);});
  await page.locator("#case-board").press("Enter");
  if(!await page.locator("#case-leave").count()) {
    await page.locator("#case-view").press("Enter");
    await expectPartial(page);
  }
  await expect(page.locator("#case-leave-save")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expectPartial(page);
  await page.locator("#case-price").fill("not-a-cost");
  await expect(page.locator("#case-save-links")).toBeDisabled();
  await page.locator("#mode-proof").click();
  await page.locator("#case-leave-stay").click();
  await expect(page.locator("#case-price")).toHaveValue("not-a-cost");
  await page.locator("#case-board").press("Enter");
  await page.locator("#case-leave-discard").press("Enter");
  await page.locator("#case-view").press("Enter");
  await expect(page.locator("#case-record")).toHaveValue("");
  expect(writes).toEqual([]);
});
test("clear_is_explicit: removing the last role never overwrites the stored mapping",async({page})=>{
  const path=await start(page);
  await page.locator("#case-pick-receipt").click();
  await page.locator("#case-save-links").click();
  await expect(page.locator(".case-links")).toContainText("Links saved");
  const get=async()=>await (await page.request.get(path+"?base_rev=0")).json();
  const original=await get();
  const writes:unknown[]=[];
  page.on("request",r=>{if(r.method()==="PUT")writes.push(r.postDataJSON());});
  await page.locator("#case-pick-receipt").click();
  await expect(page.locator("#case-save-links")).toBeDisabled();
  await page.locator("#case-clear-links").click();
  await page.locator("#case-cancel-clear").click();
  expect(await get()).toEqual(original);
  expect(writes).toEqual([]);
  await page.locator("#case-clear-links").click();
  await page.locator("#case-confirm-clear").click();
  await expect(page.locator("#case-record")).toHaveValue("");
  expect(writes).toEqual([expect.objectContaining({expected_receipt:original.receipt,choices:null})]);
  await page.reload();
  await expect(page.locator("#case-record")).toHaveValue("");
  expect((await get()).source).toEqual(original.source);
});
test("stale_return_purges: competing link save cannot revive old draft",async({page})=>{
  const path=await partial(page);
  await inspect(page);
  const p=await (await page.request.get(path+"?base_rev=0")).json();
  const res=await page.request.put(path,{data:{version:1,base_rev:0,source_id:p.source_id,
    source_sha256:p.source_sha256,expected_receipt:p.receipt,choices:{record:"NEW",revision:"R3",clock:"unknown",
    cutoff:null,inclusive:null,terms:null,picks:{receipt:{start:976,end:1040,revision:"R3"}}}}});
  expect(res.ok()).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("#case-refresh")).toBeVisible();
  await expect(page.locator("#case-record,#source-body,#case-price")).toHaveCount(0);
  await page.locator("#case-refresh").click();
  await expect(page.locator("#case-record")).toHaveValue("NEW");
});
test("save_lost_ack: only exact authorized command retry can complete the pending exit",async({page})=>{
  const path=await start(page);
  await page.locator("#case-pick-receipt").click();
  const writes:unknown[]=[];
  await page.route(route,async r=>{
    if(r.request().method()!=="PUT") return r.continue();
    writes.push(r.request().postDataJSON());
    if(writes.length!==1) return r.continue();
    const response=await r.fetch();
    expect(response.ok()).toBe(true);
    return r.abort("failed");
  });
  await page.locator("#case-board").click();
  await page.locator("#case-leave-save").click();
  await expect(page.locator("#case-retry-save")).toBeVisible();
  await expect(page.locator("#case-board")).toHaveAttribute("aria-pressed","false");
  await page.locator("#case-retry-save").click();
  await expect(page.locator("#case-board")).toHaveAttribute("aria-pressed","true");
  expect(writes).toHaveLength(2);
  expect(writes[0]).toEqual(writes[1]);
  const current=await (await page.request.get(path+"?base_rev=0")).json();
  expect(current.choices.record).toBe("Q47");
  await page.locator("#case-view").click();
  await expect(page.locator("#case-record")).toHaveValue("Q47");
});

test("Before changing the graph, keep the original links on the old revision or stay", async({page})=>{
  const path=await start(page);
  await page.locator("#case-pick-receipt").click();
  const {original}=await inspect(page);
  await page.locator("#use-selection").click();
  const attach=page.locator("#attach-claim");
  await attach.click();
  const guard=page.locator("#case-leave");
  await expect(guard).toContainText(/new revision/);
  await page.keyboard.press("Escape");
  await expect(attach).toBeVisible();
  await expect(guard).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(original).toBeFocused();
  await expect(page.locator("#case-save-state")).toContainText(/unsaved/i);
  const boardUrl=path.slice(0,-"/case-receipt".length);
  expect((await (await page.request.get(boardUrl)).json()).rev).toBe(0);
  await original.press("Enter");
  await page.locator("#use-selection").press("Enter");
  await attach.press("Enter");
  const write=page.waitForResponse(r=>r.request().method()==="PUT" && r.url().endsWith("/case-receipt"));
  await page.locator("#case-leave-save").press("Enter");
  expect((await (await write).json()).choices.picks.receipt.start).toBe(976);
  await expect(page.locator("#attach-note")).toContainText("Attached");
  await expect.poll(async()=>(await (await page.request.get(boardUrl)).json()).rev).toBe(1);
  const board=await (await page.request.get(boardUrl)).json();
  const evidence=board.graph.nodes.find((n:any)=>n.data.sourceStart===976);
  expect(evidence.data.sourceEnd).toBe(1040);
  expect(JSON.stringify(evidence)).not.toContain("upload initiated");
  await page.keyboard.press("Escape");
  await expect(page.locator("#case-record")).toHaveValue("");
  const current=await (await page.request.get(path+"?base_rev=1")).json();
  expect(current.choices).toBeNull();
});

test("A partial edit to saved amounts cannot erase the acknowledged values", async({page})=>{
  const path=await partial(page);
  await page.locator(".case-money select").selectOption("CAD");
  await page.locator("#case-price").fill("1900000");
  await page.locator("#case-freight").fill("0");
  await page.locator("#case-floor_bps").fill("1500");
  await page.locator("#case-save-links").click();
  await expect(page.locator("#case-save-state")).toContainText("Links saved");
  await page.locator(".case-money summary").click();
  await page.locator("#case-freight").fill("");
  await page.locator("#case-price").fill("25.");
  await page.locator("#case-net").fill("0");
  const {original}=await inspect(page);
  await page.keyboard.press("Escape");
  await expect(original).toBeFocused();
  await expectPartial(page);
  await page.locator("#studio-target").click();
  await expect(page.locator("#case-leave-save")).toBeDisabled();
  await page.locator("#case-leave-discard").click();
  await expect(page.locator("#studio-injector")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#case-save-state")).toContainText("Links saved");
  const stored=await (await page.request.get(path+"?base_rev=0")).json();
  expect(stored.choices.terms).toEqual({price:1900000,net:0,freight:0,floor_bps:1500,currency:"CAD"});
});

test("Stop with missing evidence or choose a contents line without treating timing as coverage",async({page})=>{
  await start(page);
  for (const role of ["receipt","deadline","approval","requested","assigned","submitted","requirements"])
    await page.locator("#case-pick-"+role).click();
  await page.locator("#case-clock").click();
  await expect(page.locator("#case-actual")).toContainText("15:56 → 15:58 → 16:02");
  await expect(page.locator("#case-gap")).toContainText("82 min elapsed");
  await page.locator("#case-shift").fill("1");
  await expect(page.locator("#case-shift-result")).toContainText("16:01");
  await expect(page.locator("#case-shift-result")).toContainText("Still late");
  await page.locator("#case-shift").fill("2");
  await expect(page.locator("#case-shift-result")).toContainText("15:54 → 15:56 → 16:00");
  await expect(page.locator("#case-actual")).toContainText("16:02");
  await page.locator("#case-missing-contents").press("Enter");
  await expect(page.locator("#case-coverage")).toContainText(/Unverified.*Evidence missing/);
  await page.locator("#case-find-contents").press("Enter");
  await expect(page.locator(".case-lines")).toBeFocused();
  await expect(page.locator("#case-save-state")).toContainText(/Unsaved/);
  await expect(page.locator("#case-approval")).toContainText("not permission");
});
