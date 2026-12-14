import { join } from "node:path";
import { expect, test, type Download, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 }, reducedMotion: "reduce" });

async function route(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").press("Enter");
  await expect(page.locator("#plan-export,#plan-compare,#plan-fork-variant")).toHaveCount(0);
  await page.locator("#plan-gate-state").selectOption("pass");
  await page.locator("#plan-fork").press("Enter");
  await expect(page.locator("#plan-workspace")).toBeVisible();
  return page.locator("#branch-select").inputValue();
}

async function saveAsVariant(page: Page, parent: string) {
  const save = page.waitForResponse(r => r.url().endsWith("/branches/" + parent + "/fork"));
  await page.locator("#plan-fork-variant").press("Enter");
  const response = await save;
  expect(response.ok()).toBeTruthy();
  const saved = await response.json();
  await expect(page.locator("#branch-select")).toHaveValue(saved.id);
  expect(saved.parent_id).toBe(parent);
  expect(saved.graph.schema_version).toBe(3);
  expect(response.request().postDataJSON()).not.toHaveProperty("upgrade");
  return saved.id as string;
}

async function changeParent(page: Page, id: string) {
  const url = "/api/branches/" + id;
  const { graph, rev } = await (await page.request.get(url)).json();
  graph.nodes.find((n: { id: string }) => n.id === "ap-signer").data.availableSeconds = 90;
  const write = await page.request.put(url, { data: { base_rev: rev, graph } });
  expect(write.ok()).toBeTruthy();
}

test("Compare only like-for-like: one changed case is inspectable, a stale parent never shows its earlier result", async ({page}) => {
  const parent = await route(page);
  const writes: string[] = [];
  page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
  const compare = page.locator("#plan-compare");
  const panel = page.locator("#plan-difference");
  await compare.press("Enter");
  await expect(panel).toHaveAttribute("data-comparison","unpaired");
  await expect(panel).not.toContainText("completed");
  await page.locator("#plan-diff-close").press("Escape");
  await expect(compare).toBeFocused();
  await page.locator("#plan-capacity").fill("120");
  await expect(page.locator("#plan-export")).toBeDisabled();
  await compare.press("Enter");
  await expect(panel).toHaveAttribute("data-comparison","matched");
  await expect(panel).toContainText("Saved → Preview");
  await expect(panel).toContainText("9 → 10 completed");
  await expect(panel).toContainText("deferred → completed");
  await expect(page.locator("#plan-budget-changes")).toHaveText("Signer capacity: 60 s → 120 s per week");
  await expect(page.locator("#plan-case")).toHaveValue("10");
  await page.locator("#plan-diff-inspect-10").press("Enter");
  await expect(page.locator("#plan-case")).toHaveValue("10");
  await expect(page.locator("#plan-inspection")).toContainText("#10 completed");
  await expect(page.locator("#plan-inspection")).toContainText("450 s");
  await page.locator("#plan-capacity").fill("");
  await expect(panel).toHaveCount(0);
  await expect(page.locator("#plan-fork-variant")).toBeDisabled();
  await expect(compare).toBeDisabled();
  await page.locator("#plan-capacity").fill("120");
  expect(writes).toEqual([]);
  const child = await saveAsVariant(page,parent);
  await compare.press("Enter");
  await expect(panel).toHaveAttribute("data-comparison","matched");
  await expect(panel).toContainText("Parent → Variant");
  await expect(panel).toContainText("9 → 10 completed");
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path: join(process.env.AXIOM_STUDIO_SCREENS, "route-difference.png"), animations:"disabled",
  });
  await page.locator("#studio-hud .hud-trace").press("Enter");
  await expect(page.locator("#playback-order")).toHaveValue("10");
  await page.locator("#studio-playback").press("Escape");
  await page.locator("#plan-diff-close").press("Enter");
  await changeParent(page,parent);
  await compare.press("Enter");
  await expect(panel).toHaveAttribute("data-comparison","stale");
  await expect(panel).not.toContainText("9 → 10");
  await expect(page.locator("#branch-select")).toHaveValue(child);
  expect(writes).toEqual(["/api/branches/"+parent+"/fork"]);
});

test("Local policy or pairing changes stay unpaired; pending reads cannot outlive a control edit",async ({page}) => {
  const parent = await route(page);
  const panel = page.locator("#plan-difference");
  const compare = page.locator("#plan-compare");
  await page.locator("#plan-overlap").selectOption("0");
  await compare.click();
  await expect(panel).toHaveAttribute("data-comparison","unpaired");
  await expect(page.locator("#plan-inspection")).toContainText("Deferral moved from #10 to #8");
  await expect(panel.locator("[data-changed-case]")).toHaveCount(0);
  await page.locator("#plan-revert").click();
  await page.locator("#plan-gate-state").selectOption("fail");
  await compare.click();
  await expect(panel).toHaveAttribute("data-comparison","unpaired");
  await page.locator("#plan-revert").click();
  await page.locator("#plan-capacity").fill("120");
  let release!: () => void;
  const paused = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/api/branches/"+parent, async route => {
    const data = await route.fetch();
    await paused;
    await route.fulfill({response:data}).catch(()=>{});
  }, { times:1 });
  const pending = page.waitForRequest(r=>r.url().endsWith("/api/branches/"+parent));
  await compare.press("Enter");
  await pending;
  await page.locator("#plan-capacity").fill("59");
  release();
  await expect(panel).toHaveCount(0);
  await compare.click();
  await expect(panel).toContainText("9 → 8 completed");
  await expect(panel).not.toContainText("9 → 10");
  await page.locator("#plan-revert").click();
});

test("Narrow paired variant: no legacy drawers and no download after cancel or refusal at final release", async ({page}) => {
  await route(page);
  await page.locator("#plan-joint-open").click();
  await page.locator("#joint-example").click();
  await page.locator("#joint-fork").click();
  await expect(page.locator("#joint-workspace")).toBeVisible();
  await page.emulateMedia({forcedColors:"active",reducedMotion:"reduce"});
  await page.setViewportSize({width:640,height:400});
  await page.locator("#joint-capacity").fill("40");
  await page.locator("#plan-compare").press("Enter");
  await expect(page.locator("#plan-difference")).toContainText("9 → 10 completed");
  await expect(page.locator("#plan-export")).toBeDisabled();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth+1)).toBe(true);
  await page.locator("#plan-revert").press("Enter");
  const files:Download[] = [];
  page.on("download",d=>files.push(d));
  const launch = page.locator("#plan-export"), bundle = page.locator("#walk-bundle");
  await launch.press("Enter");
  await expect(bundle).toBeFocused();
  await expect(page.locator("#walk-details,#open-export,#open-ai")).toHaveCount(0);
  let release!: () => void;
  const paused = new Promise<void>(resolve => {release=resolve;});
  const replies: number[] = [];
  page.on("response", r=>{ if (r.url().endsWith("/studio-export/release")) replies.push(r.status()); });
  await page.route("**/studio-export/release",async route=>{
    expect(route.request().postDataJSON().snapshot_version).toBe(2);
    const reply = await route.fetch();
    expect(reply.status()).toBe(200);
    await paused;
    await route.fulfill({response:reply});
  },{times:1});
  const pending = page.waitForRequest(r=>r.url().endsWith("/studio-export/release"));
  await bundle.press("Enter");
  await pending;
  await page.locator("#walk-close").press("Escape");
  await expect(launch).toBeFocused();
  release();
  await expect.poll(()=>replies).toEqual([200]);
  await launch.press("Enter");
  await page.route("**/studio-export/release", async route=>{
    const branch = await (await page.request.get("/api/branches/"+await page.locator("#branch-select").inputValue())).json();
    const write = await page.request.post("/api/blueprints/"+branch.blueprint_id+"/sources", {
      data:{ title:"Private source", text:"PRIVATE-D3-CANARY", share_scope:"private" },
    });
    expect(write.status()).toBe(201);
    await route.continue();
  });
  await bundle.press("Enter");
  await expect(page.locator("#walk-error")).toContainText(/blocked|changed/i);
  await expect(page.locator("#walk-export")).not.toContainText("PRIVATE-D3-CANARY");
  await expect(page.locator("[data-walk-target],#walk-details")).toHaveCount(0);
  expect(replies).toEqual([200,409]);
  expect(files).toHaveLength(0);
});
