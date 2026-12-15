import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { openSeed } from "./open";
import { data, openPlan } from "./advancedWalk";
import type { GraphPayload } from "../../web/src/domain/snapshot";

test.use({ reducedMotion: "reduce", viewport: { width: 1280, height: 799 } });

const marker = "PRIVATE-CONTROL-ROLE";
async function fork(page: Page, id: string, graph: GraphPayload, base_rev=0) {
  const response = await page.request.post("/api/branches/"+id+"/fork", {
    data: { child_id:'br_'+randomUUID().slice(0,12), name:"Changed version", base_rev, graph },
  });
  expect(response.status(), await response.text()).toBe(201);
  const child = (await response.json()).id;
  await page.reload();
  await expect(page.locator("#branch-select")).toBeEnabled();
  await page.locator("#branch-select").selectOption(child);
  await expect(page.locator("#branch-select")).toHaveValue(child);
}

test("Only the serial owner changes: standalone inputs stay, no winner or sweep preference", async ({page}) => {
  await openSeed(page);
  const id = await page.locator("#branch-select").inputValue();
  const { graph } = await (await page.request.get("/api/branches/"+id)).json() as {graph:GraphPayload};
  graph.nodes.find(n=>n.data.family==="demand")!.data.decisionOwner = marker;
  await fork(page,id,graph);
  await page.locator("#compare-button").press("Enter");
  const row = page.locator('[data-row="Served units"] td');
  await expect(row.nth(0)).toHaveText("6");
  await expect(row.nth(1)).toHaveText("6");
  await expect(row.nth(2)).toHaveText("—");
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","standalone");
  await expect(page.locator("#compare-scope")).toContainText(/decision owner/i);
  await expect(page.locator("#dominance")).toHaveAttribute("data-verdict","undetermined");
  await expect(page.locator("#sweep-block")).toHaveCount(0);
  await expect(page.locator("#compare-panel")).not.toContainText(marker);
});

for (const field of ["owner","reviewer"] as const) {
  test("Joint plan with unchanged counts and changed "+field+" gives separate numbers, no matched claim",async ({page})=>{
    const graph:GraphPayload = JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
    const parent = await openPlan(page,graph);
    if (field==="owner") data(graph,"ap-demand").decisionOwner = marker;
    else data(graph,"ap-approval").gates![0].reviewer = marker;
    await fork(page,parent.id,graph);
    await page.locator("#plan-compare").press("Enter");
    const diff = page.locator("#plan-difference");
    await expect(diff).toHaveAttribute("data-comparison","unpaired");
    await expect(diff).toHaveAttribute("data-level","standalone");
    await expect(diff).toContainText(field==="owner" ? /decision owner/i : /reviewer/i);
    await expect(diff.locator("[data-standalone]")).toHaveCount(2);
    for (const side of await diff.locator("[data-standalone]").all()) {
      await expect(side).toContainText("9 of 10 completed");
      await expect(side).toContainText("1 deferred");
    }
    await expect(diff).not.toContainText(marker);
    await expect(diff.locator("[data-changed-case], .diff-totals")).toHaveCount(0);
    if(process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
      path:join(process.env.AXIOM_STUDIO_SCREENS,"scope-"+field+".png"),animations:"disabled"
    });
  });
}

test("Pinned former route is an explicit scenario, not a verdict on the selected baseline",async ({page})=>{
  await openSeed(page);
  await page.locator("#fork-name").fill("With split");
  await page.locator("#fork-button").click();
  await expect(page.locator(".branchbar")).toContainText("child of baseline");
  await page.getByRole("article",{name:/Process: Print labels/}).click();
  await page.locator("#add-decision").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#compare-button").press("Enter");
  await expect(page.locator('[data-row="Released cases"]')).toBeVisible();
  await expect(page.locator("#compare-panel .compare-table").first().locator("thead")).toContainText(/pinned/i);
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","scenario");
  await expect(page.locator("#dominance")).toHaveAttribute("data-verdict","undetermined");
  await expect(page.locator("#routed-pinned-note")).toContainText(/pinned/i);
  await expect(page.locator("#sweep-table thead")).not.toContainText("Verdict");
  await expect(page.locator("#sweep-table thead")).toContainText("seconds, pinned");
  await expect(page.locator("#sweep-table tbody td").first()).toHaveText("4320");

  // The gate cloned by the editor must stay identical on the exception arm.
  const id=await page.locator("#branch-select").inputValue();
  const path="/api/branches/"+id;
  const {graph,rev}=await (await page.request.get(path)).json() as {graph: GraphPayload; rev:number};
  const other=graph.nodes.find(node=>node.data.title==="Exception path")!;
  other.data.gates![0].reviewer=marker;
  const saved=await page.request.put(path,{data:{base_rev:rev,graph}});
  expect(saved.ok(),await saved.text()).toBeTruthy();
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(id);
  await page.locator("#compare-button").press("Enter");
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","standalone");
  await expect(page.locator("#compare-panel")).not.toContainText(marker);
  await expect(page.locator("#freeze-comparison")).toBeDisabled();
  await expect(page.locator("#routed-pinned-note,#sweep-block")).toHaveCount(0);
});

test("Same totals, changed owner in another tab: no stale freeze or sweep", async ({page})=>{
  await openSeed(page);
  const id=await page.locator("#branch-select").inputValue();
  const path="/api/branches/"+id;
  const {graph,rev}=await (await page.request.get(path)).json();
  await fork(page,id,graph);
  await page.locator("#compare-button").press("Enter");
  const freeze=page.locator("#freeze-comparison");
  await expect(freeze).toBeEnabled();
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","matched");
  data(graph,"demand").decisionOwner=marker;
  const save=await page.request.put(path,{data:{base_rev:rev,graph}});
  expect(save.ok()).toBeTruthy();
  const attempted:string[]=[];
  page.on("request",r=>{if (r.method()==="POST" && r.url().includes("/decision-runs")) attempted.push(r.url());});
  await freeze.press("Enter");
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","standalone");
  await expect(page.locator("#compare-warning")).toContainText(/decision owner/i);
  await expect(page.locator("#compare-panel")).not.toContainText(marker);
  await expect(freeze).toBeDisabled();
  await expect(page.locator("#sweep-block, #decision-run")).toHaveCount(0);
  expect(attempted).toEqual([]);
});

test("The saved, matched serial comparison keeps a one-cent difference above 2^53", async ({page})=>{
  await openSeed(page);
  const id=await page.locator("#branch-select").inputValue();
  const path="/api/branches/"+id;
  const {graph,rev}=await (await page.request.get(path)).json();
  Object.assign(data(graph,"demand"),{unitPriceCents:900719925475,requestedUnits:10000});
  Object.assign(data(graph,"print"),{unitCents:0,activeSeconds:1,rateCentsPerHour:0});
  data(graph,"operator-pool").availableSeconds=10000;
  Object.assign(data(graph,"score"),{fixedWeeklyCents:9007,variableBasis:"known",variableCentsPerUnit:0});
  const save=await page.request.put(path,{data:{base_rev:rev,graph}});
  expect(save.ok(),await save.text()).toBeTruthy();
  data(graph,"score").fixedWeeklyCents=9008;
  await fork(page,id,graph,rev+1);
  await page.locator("#compare-button").press("Enter");
  await expect(page.locator("#compare-scope")).toHaveAttribute("data-level","matched");
  await expect(page.locator('[data-row="Weekly contribution"] td')).toHaveText([
    "CAD 90,071,992,547,409.93","CAD 90,071,992,547,409.92","-CAD 0.01",
  ]);
  await expect(page.locator("#dominance")).toHaveAttribute("data-verdict","left");
});

test("A 1,141-second capacity is not the same stress recipe in the old and new studies",async({page,browser})=>{
  const packet=JSON.parse(await readFile("fixtures/studio/ap.axiom.json","utf8"));
  data(packet.graph,"ap-reviewer").availableSeconds=1141;
  const created=await page.request.post("/api/studio/import",{data:packet});
  expect(created.ok(),await created.text()).toBeTruthy();
  await page.goto("/");
  await page.locator("#synthesize-ap-exception").press("Enter");
  await page.locator("#test-breakpoints").press("Enter");
  const legacy=page.locator('#breakpoint-report [data-recipe="remove_floor_v1"]');
  await expect(legacy).toContainText("1141 s → 1084 s");
  await expect(legacy).toContainText("remove_floor_v1");

  const fresh=await browser.newPage({baseURL:process.env.AXIOM_E2E_BASE ?? new URL(page.url()).origin});
  const graph:GraphPayload=JSON.parse(await readFile("fixtures/studio/ap-joint.graph.json","utf8"));
  data(graph,"ap-translator").availableSeconds=1141;
  await openPlan(fresh,graph);
  await fresh.locator("#plan-limits > summary").press("Enter");
  await fresh.locator("#plan-limit-probe").press("Enter");
  const report=fresh.locator("#plan-limit-report");
  await expect(report).toContainText("1141 s → 1083 s");
  await expect(report.locator('[data-recipe="retained_floor_v1"]')).toContainText("retained_floor_v1");
  await fresh.close();
});
