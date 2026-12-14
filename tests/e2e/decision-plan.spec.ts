import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });

type Snapshot = {
  id: string; rev: number; parent_id: string | null;
  graph: { schema_version: number; nodes: { id: string; data: Record<string,unknown> }[] };
};
const data = (branch: Snapshot, id: string) => branch.graph.nodes.find(n => n.id === id)!.data;
async function read(page: Page, id: string): Promise<Snapshot> {
  const res = await page.request.get("/api/branches/" + encodeURIComponent(id));
  expect(res.ok()).toBeTruthy();
  return res.json();
}

async function apply(page: Page, id: string) {
  const saved = page.waitForResponse(r =>
    r.request().method() === "PUT" && new URL(r.url()).pathname === "/api/branches/" + id);
  await page.locator("#plan-apply").click();
  expect((await saved).ok()).toBeTruthy();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  return read(page,id);
}
async function inspect(page: Page, ordinal: number, state: RegExp) {
  await page.locator("#plan-case").fill(String(ordinal));
  await expect(page.locator("#plan-inspection")).toContainText(state);
}

test("a two-decision AP fork keeps the original, displaces a case, and persists only a valid explicit edit", async ({page}) => {
  const forbidden: string[] = [], failures: string[] = [];
  page.on("pageerror", e => failures.push(e.message));
  page.on("request", req => {
    const path = new URL(req.url()).pathname;
    if (req.method() !== "GET" && /\/(actions|export|studio-export|synthesis|probe)(\/|$)/.test(path)) forbidden.push(path);
  });
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await page.locator("#studio-plan-example").click();
  const preview = page.locator("#plan-preview"), summary = page.locator("#plan-summary");
  await expect(preview).toBeVisible();
  await expect(page.locator("#plan-export")).toHaveCount(0);
  await expect(preview).toContainText(/360/);
  const branch = page.locator("#branch-select");
  const parentId = await branch.inputValue(), original = await read(page,parentId);
  expect(original.graph.schema_version).toBe(2);
  expect(data(original,"ap-exception").activeSeconds).toBe(360);
  expect(data(original,"ap-reviewer").availableSeconds).toBe(1140);
  expect(original.graph.nodes.some(n=>n.id==="ap-approval")).toBe(false);
  for (const [cell,value] of Object.entries({ss:"7",se:"1",es:"1",ee:"1"})) {
    await expect(page.locator("#plan-"+cell)).toHaveValue(value);
  }
  const fork = page.waitForResponse(r => r.url().endsWith("/api/branches/"+parentId+"/fork"));
  await page.locator("#plan-fork").click();
  const response = await fork;
  expect(response.ok()).toBeTruthy();
  expect(response.request().postDataJSON().upgrade).toBe("routed-week/2");
  const childId = (await response.json()).id;
  expect(childId).not.toBe(parentId);
  await expect(branch).toHaveValue(childId);
  const child = await read(page,childId);
  expect(child.parent_id).toBe(parentId);
  expect(child.graph.schema_version).toBe(3);
  expect(data(child,"ap-exception").activeSeconds).toBe(330);
  expect(data(child,"ap-reviewer").availableSeconds).toBe(1140);
  expect(data(child,"ap-approval").jointCounts).toEqual({ss:7,se:1,es:1,ee:1});

  await expect(summary).toContainText("8 of 10 completed");
  await expect(page.locator("#plan-export")).toBeEnabled();
  await expect(summary).toContainText("2 held");
  await inspect(page,8,/held/i);
  await expect(page.locator("#plan-inspection")).toContainText("AP reviewer");
  for (const id of ["open-export","open-ai","open-field-records","synthesize-ap-intake","probe-ap-intake","mode-proof"]) {
    const action = page.locator("#"+id);
    if (await action.isVisible()) await expect(action).toBeDisabled();
  }
  await page.locator("#plan-gate-state").selectOption("pass");
  await apply(page,childId);
  await expect(summary).toContainText("9 of 10 completed");
  await inspect(page,10,/deferred/i);
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path:join(process.env.AXIOM_STUDIO_SCREENS,"plan-child.png"), animations:"disabled",
  });
  const committed = await read(page,childId);
  await page.locator("#plan-ss").fill("");
  await expect(page.locator("#plan-export")).toBeDisabled();
  await expect(page.locator("#plan-apply")).toBeDisabled();
  await expect(summary).not.toContainText("9 of 10 completed");
  await page.locator("#plan-revert").click();
  await expect(summary).toContainText("9 of 10 completed");
  expect((await read(page,childId)).rev).toBe(committed.rev);

  // Identical margins with zero overlap. Nine still release, but the deferred
  // position moves from the last exceptional review to a routine review.
  await page.locator("#plan-overlap").selectOption("0");
  const displaced = await apply(page,childId);
  expect(data(displaced,"ap-approval").jointCounts).toEqual({ss:6,se:2,es:2,ee:0});
  await expect(summary).toContainText("9 of 10 completed");
  await inspect(page,8,/deferred/i);
  await inspect(page,10,/completed/i);

  await page.locator("#plan-overlap").selectOption("1");
  await page.locator("#plan-capacity").fill("119");
  await apply(page,childId);
  await expect(summary).toContainText("9 of 10 completed");
  await inspect(page,10,/deferred/i);
  await page.locator("#plan-capacity").fill("120");
  const cleared = await apply(page,childId);
  expect(data(cleared,"ap-signer").availableSeconds).toBe(120);
  await expect(summary).toContainText("10 of 10 completed");
  await page.reload();
  await expect(branch).toHaveValue(childId);
  await expect(summary).toContainText("10 of 10 completed");
  await expect(page.locator("#plan-capacity")).toHaveValue("120");
  await page.locator("#plan-gate-state").selectOption("fail");
  await apply(page,childId);
  await expect(summary).toContainText("2 rejected");
  await inspect(page,10,/rejected/i);
  await page.locator("#plan-return").click();
  await expect(branch).toHaveValue(parentId);
  await expect(preview).not.toBeVisible();
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  const parent = await read(page,parentId);
  expect(parent.rev).toBe(original.rev);
  expect(parent.graph).toEqual(original.graph);
  expect(failures).toEqual([]);
  expect(forbidden).toEqual([]);
});
