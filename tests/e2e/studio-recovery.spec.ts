import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 }, reducedMotion: "reduce" });

async function capture(page: Page, name: string) {
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path: join(process.env.AXIOM_STUDIO_SCREENS, "recovery-" + name + ".png"), animations: "disabled",
  });
}

async function openModel(page: Page, quote = false) {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  if (quote) data.confidence["ap-exception"].activeSeconds = {
    kind:"quoted", source_label:"PRIVATE LABEL", source_excerpt:"PRIVATE EXCERPT: six minutes.",
  };
  const response = await page.request.post("/api/studio/import", { data });
  expect(response.ok(), await response.text()).toBeTruthy();
  const { branch_id, rev } = await response.json();
  const path = "/api/branches/" + branch_id;
  const read = async () => {
    const server = await (await page.request.get(path)).json();
    return {rev:server.rev, price:server.graph.nodes.find((n:{id:string}) => n.id === "ap-demand").data.unitPriceCents};
  };
  const writes: string[] = [];
  const commands: {command_id:string;base_rev:number}[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && req.url().includes("/api/")) {
      writes.push(new URL(req.url()).pathname);
      if (req.method() === "PUT" && req.url().endsWith(path)) commands.push(req.postDataJSON());
    }
  });
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  return { rev, path, read, writes, commands, branch_id };
}

async function price(page: Page, value: number) {
  await page.locator("#quick-price").fill(String(value));
  await page.locator("#quick-price").press("Enter");
  await expect(page.locator("#quick-price")).toHaveValue(value.toFixed(2));
}

async function held(page: Page, revision: number) {
  await expect(page.locator("#save-recovery")).toContainText("revision " + revision);
  for (const id of ["studio-target","branch-select","fork-button","compare-button","open-export","mode-proof"]) {
    await expect(page.locator("#" + id)).toBeDisabled();
  }
  await expect(page.locator(".hud-trust")).toBeDisabled();
  await expect(page.locator("#quick-price")).not.toBeEditable();
  expect(await page.evaluate(() => {
    const warning = new Event("beforeunload", {cancelable:true});
    window.dispatchEvent(warning);
    return warning.defaultPrevented;
  })).toBe(true);
}

test("A lost acknowledgement retries the SAME save, even when the server already committed it", async ({page}) => {
  const {rev, path, read, writes, commands} = await openModel(page);
  let lost = false;
  await page.route("**" + path, async route => {
    if (route.request().method() !== "PUT" || lost) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    lost = true;
    await route.fulfill({status:500, json:{code:"unavailable", message:"SENSITIVE SERVER TEXT"}});
  });
  await price(page, 42);
  await expect(page.locator("#save-state")).toHaveText("Save unconfirmed");
  await held(page, rev);
  await expect(page.locator("#save-recovery")).not.toContainText("SENSITIVE");
  await expect(page.locator("#retry-save")).toHaveText("Retry same save");
  expect(await read()).toEqual({rev:rev + 1, price:4200});
  await capture(page,"unconfirmed");
  await page.locator("#retry-save").press("Enter");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#save-recovery")).toHaveCount(0);
  await expect(page.locator("#quick-price")).toHaveValue("42.00");
  await expect(page.locator("#studio-header")).toContainText("rev " + (rev + 1));
  expect(commands).toHaveLength(2);
  expect(commands[0]).toMatchObject({base_rev:rev, command_id:expect.stringMatching(/^[a-f0-9]{32}$/)});
  expect(commands[1]).toEqual(commands[0]);
  expect(writes).toEqual([path,path]);
  expect(await read()).toEqual({rev:rev + 1, price:4200});
});

test("Two tabs: retry cannot silently overwrite an intervening save, nor can a stale confirmation", async ({ page }) => {
  const {rev, path, read, writes, commands, branch_id} = await openModel(page);
  const other = await page.context().newPage();
  try {
    await other.goto("/");
    await expect(other.locator("#branch-select")).toHaveValue(branch_id);
    await page.route("**" + path, route => route.abort("timedout"), {times:1});
    await price(page, 25);
    await expect(page.locator("#save-state")).toHaveText("Save unconfirmed");
    await held(page, rev);
    await price(other, 38);
    await expect(other.locator("#save-state")).toHaveText("Saved");
    await page.bringToFront();
    await page.locator("#retry-save").press("Enter");
    const banner = page.locator("#save-recovery");
    await expect(page.locator("#save-state")).toHaveText("Conflict");
    await held(page, rev);
    await expect(banner).toContainText("revision " + (rev + 1));
    await expect(page.locator("#quick-price")).toHaveValue("25.00");
    expect(commands[1]).toEqual(commands[0]);
    expect(await read()).toEqual({rev:rev + 1, price:3800});
    const keep = page.locator("#retry-save");
    await expect(keep).toHaveText("Keep my draft");
    await keep.press("Enter");
    const confirm = page.locator("#replace-revision");
    await expect(confirm).toHaveText("Replace revision " + (rev + 1));
    await expect(page.locator("#cancel-replace")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(keep).toBeFocused();
    await expect(confirm).toHaveCount(0);
    expect(commands).toHaveLength(2);
    await capture(page,"conflict");
    await keep.press("Enter");
    await price(other, 49);
    await expect(other.locator("#save-state")).toHaveText("Saved");
    await page.bringToFront();
    await confirm.press("Enter");
    await expect(banner).toContainText("revision " + (rev + 2));
    expect(await read()).toEqual({rev:rev + 2, price:4900});
    await expect(page.locator("#quick-price")).toHaveValue("25.00");
    await expect(confirm).toHaveCount(0);
    await page.setViewportSize({width:683, height:384});
    await page.emulateMedia({forcedColors:"active"});
    await keep.press("Enter");
    await expect(confirm).toHaveText("Replace revision " + (rev + 2));
    expect(await banner.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await confirm.press("Enter");
    await expect(page.locator("#save-state")).toHaveText("Saved");
    expect(commands.map(c=>c.base_rev)).toEqual([rev,rev,rev + 1,rev + 2]);
    expect(new Set(commands.map(c=>c.command_id)).size).toBe(3);
    expect(writes).toEqual(Array(4).fill(path));
    expect(await read()).toEqual({rev:rev + 3, price:2500});
  } finally { await other.close(); }
});

test("A stalled save parks the draft on this branch, and a failed discard cannot discard it", async ({page}) => {
  const {rev,path,read,writes,branch_id} = await openModel(page);
  let release!: () => void;
  const delayed = new Promise<void>(r => { release = r; });
  await page.route("**" + path, async route => {
    await delayed;
    await route.abort().catch(() => {});
  }, {times:1});
  try {
    await price(page, 17);
    await expect(page.locator("#save-state")).toHaveText("Saving…");
    await expect(page.locator("#studio-target")).toBeDisabled();
    await expect(page.locator("#open-export")).toBeDisabled();
    await expect(page.locator("#fork-button")).toBeDisabled();
    await expect(page.locator("#save-state")).toHaveText("Save unconfirmed", {timeout:20000});
    await held(page, rev);
  } finally { release(); }
  await page.route("**" + path, route => route.abort(), {times:1});
  const discard = page.locator("#reload-saved");
  await expect(discard).toHaveText("Discard draft and reload");
  await discard.click();
  await expect(page.locator("#save-recovery")).toContainText("Could not reload");
  await expect(page.locator("#quick-price")).toHaveValue("17.00");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#retry-save")).toHaveText("Retry same save");
  await discard.click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect(page.locator("#quick-price")).toHaveValue("");
  expect(writes).toEqual([path]);
  expect(await read()).toEqual({rev, price:null});
});

test("A CSV is staged only in the announced project; cancel leaves the actual branch unchanged", async ({page}) => {
  const {path, writes} = await openModel(page);
  const read = async () => (await page.request.get(path)).text();
  const before = await read();
  const prefix = "/api/blueprints/" + JSON.parse(before).blueprint_id + "/imports/";
  await page.locator("#studio-target").click();
  const file = page.waitForEvent("filechooser");
  await page.locator("#studio-review-csv").press("Enter");
  await (await file).setFiles({name:"case.csv",mimeType:"text/csv",buffer:Buffer.from("case_id,activity\nT1,Check\n")});
  await expect(page.locator("#import-staged")).toBeVisible();
  await expect(page.locator("#import-accept")).toHaveCount(0);
  expect(writes).toEqual([prefix + "stage"]);
  await page.locator("#import-cancel").press("Enter");
  await expect(page.locator("#import-staged")).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1].startsWith(prefix + "staged/")).toBe(true);
  expect(await read()).toEqual(before);
});

test("The selected number identifies a quote, then an edited assumption, without revealing source text", async ({page}) => {
  await openModel(page, true);
  await page.locator('[data-id="ap-exception"] article').press("Enter");
  const origin = page.locator("#input-origin");
  await expect(origin).toContainText("6 min");
  await expect(origin).toContainText("Quoted");
  await expect(origin).not.toContainText("PRIVATE");
  expect(await origin.evaluate(el => el.getBoundingClientRect().top < document.querySelector(".nudge")!.getBoundingClientRect().top)).toBe(true);
  await capture(page,"origin");
  await origin.press("Enter");
  await expect(page.locator("#field-active-minutes")).toBeFocused();
  await page.locator("#field-active-minutes").fill("5");
  await page.locator("#field-active-minutes").press("Tab");
  await expect(origin).toContainText("5 min");
  await expect(origin).toContainText("Edited assumption");
  await expect(origin).not.toContainText("Quoted");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.reload();
  await page.locator('[data-id="ap-exception"] article').press("Enter");
  await expect(origin).toContainText("Edited assumption");
  await page.locator('[data-id="ap-reviewer"] article').press("Enter");
  await expect(origin).toContainText("19 min");
  await expect(origin).toContainText("Assumed");
});

test("Entry routes identify the CSV destination; a local example never borrows or sends a typed target", async ({ page }) => {
  const { writes } = await openModel(page);
  await page.locator("#studio-target").click();
  await expect(page.locator("#studio-review-csv")).toContainText("This project");
  await expect(page.locator("#studio-open-file")).toContainText("New project");
  await capture(page,"entry");
  await page.locator("#studio-prompt").fill("Dental clinic intake");
  await expect(page.locator("#injector-privacy")).toContainText("provider");
  await page.locator("#template-service").press("Enter");
  await expect(page.locator("#studio-target")).toContainText("repair bookings");
  await expect(page.locator("#studio-target")).not.toContainText("Dental clinic intake");
  expect(writes).toEqual(["/api/studio/import"]);
});
