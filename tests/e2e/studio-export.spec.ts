import { test, expect, type Page, type Download } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { PDFDocument } from "pdf-lib";

test.use({ viewport: { width: 1280, height: 799 } });

async function fixture(page: Page) {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  const result = await page.request.post("/api/studio/import", { data });
  expect(result.ok()).toBe(true);
  const { branch_id, rev } = await result.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  return { branch_id, rev };
}

async function readDownload(file: Download, name: string) {
  expect(file.suggestedFilename()).toBe(name);
  expect(await file.failure()).toBeNull();
  return readFile(await file.path());
}

async function download(page: Page, action: string, name: string) {
  const received = page.waitForEvent("download");
  await page.locator("#walk-" + action).click();
  return readDownload(await received, name);
}

// Read the central directory independently. Check every local header, payload
// length and checksum, not just an extension or a pair of embedded signatures.
function entries(buf: Buffer) {
  const end = buf.length - 22;
  expect(buf.readUInt32LE(end)).toBe(0x06054b50);
  expect(buf.readUInt16LE(end + 10)).toBe(2);
  const files = new Map<string, Buffer>();
  let pos = buf.readUInt32LE(end + 16);
  expect(pos + buf.readUInt32LE(end + 12)).toBe(end);
  for (let i = 0; i < 2; i++) {
    expect(buf.readUInt32LE(pos)).toBe(0x02014b50);
    expect(buf.readUInt16LE(pos + 10)).toBe(0);
    const size = buf.readUInt32LE(pos + 20);
    expect(buf.readUInt32LE(pos + 24)).toBe(size);
    const nameSize = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 46, pos + 46 + nameSize).toString("utf8");
    const local = buf.readUInt32LE(pos + 42);
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    expect(buf.readUInt32LE(local + 18)).toBe(size);
    expect(buf.readUInt16LE(local + 26)).toBe(nameSize);
    expect(buf.subarray(local + 30, local + 30 + nameSize).toString("utf8")).toBe(name);
    const start = local + 30 + nameSize + buf.readUInt16LE(local + 28);
    const content = buf.subarray(start, start + size);
    expect(content.length).toBe(size);
    expect(crc32(content)).toBe(buf.readUInt32LE(pos + 16));
    expect(crc32(content)).toBe(buf.readUInt32LE(local + 14));
    files.set(name, content);
    pos += 46 + nameSize + buf.readUInt16LE(pos + 30) + buf.readUInt16LE(pos + 32);
  }
  expect(pos).toBe(end);
  return files;
}

test("Walk-in: one release gates a real synchronized ZIP and the individual files match its bytes", async ({ page }) => {
  const { branch_id } = await fixture(page);
  const requests: string[] = [];
  const files: Download[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/studio-export/")) requests.push(r.url().split("/").at(-1) + ":" + r.postDataJSON().format);
  });
  page.on("download", (d) => files.push(d));
  const opener = page.locator("#open-export");
  await opener.press("Enter");
  await expect(page.locator("#walk-bundle")).toBeFocused();
  await expect(page.locator("#walk-export")).not.toContainText(branch_id);
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path: join(process.env.AXIOM_STUDIO_SCREENS, "walk-in-export.png"), animations: "disabled",
  });
  const zip = await download(page, "bundle", "axiom-walk-in.zip");
  expect(requests).toEqual(["prepare:bundle", "release:bundle"]);
  expect(files).toHaveLength(1);
  const archive = entries(zip);
  expect(Array.from(archive.keys()).sort()).toEqual(["axiom-battle-card.pdf", "axiom-sim-routed.html"]);
  const pdf = await PDFDocument.load(archive.get("axiom-battle-card.pdf")!);
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getTitle()).toBe("AXIOM | Executive Battle Card");
  const html = archive.get("axiom-sim-routed.html")!;
  expect(html.toString("utf8")).toMatch(/<!doctype html>/i);
  expect(zip.includes(Buffer.from(branch_id))).toBe(false);
  for (const [action, name] of [["battle-card", "axiom-battle-card.pdf"], ["simulator", "axiom-sim-routed.html"]]) {
    if (!(await page.locator("#walk-export").isVisible())) await opener.click();
    const individual = await download(page, action, name);
    expect(individual.equals(archive.get(name)!)).toBe(true);
  }
  expect(requests).toEqual(["prepare:bundle", "release:bundle", "prepare:battle_card", "release:battle_card", "prepare:simulator", "release:simulator"]);
  expect(files).toHaveLength(3);
});

test("Walk-in: closing an in-flight export never downloads a late response", async ({ page }) => {
  await fixture(page);
  const files: Download[] = [];
  page.on("download", (d) => files.push(d));
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  let ready!: () => void;
  const response = new Promise<void>((resolve) => { ready = resolve; });
  await page.route("**/studio-export/release", async (route) => {
    const release = await route.fetch();
    expect(release.ok()).toBe(true);
    ready();
    await paused;
    await route.fulfill({ response: release });
  });
  await page.locator("#open-export").click();
  await page.locator("#walk-bundle").click();
  await response;
  await page.keyboard.press("Escape");
  await expect(page.locator("#walk-export")).toHaveCount(0);
  await expect(page.locator("#open-export")).toBeFocused();
  const settled = page.waitForResponse((r) => r.url().endsWith("/studio-export/release"));
  resume();
  await settled;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(files).toHaveLength(0);
  await page.reload();
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await expect(page.locator("#walk-export")).toHaveCount(0);
});

test("Walk-in: an independently edited parent fails the final check with no partial download", async ({ page }) => {
  const { branch_id, rev } = await fixture(page);
  const files: Download[] = [];
  page.on("download", (d) => files.push(d));
  await page.route("**/studio-export/release", async (route) => {
    const parent = await (await page.request.get("/api/branches/" + branch_id)).json();
    parent.graph.nodes.find((n: { id: string }) => n.id === "ap-exception").data.activeSeconds = 390;
    const write = await page.request.put("/api/branches/" + branch_id, { data: { base_rev: rev, graph: parent.graph } });
    expect(write.ok()).toBe(true);
    await route.continue();
  });
  await page.locator("#open-export").click();
  const response = page.waitForResponse((r) => r.url().endsWith("/studio-export/release"));
  await page.locator("#walk-bundle").click();
  expect((await response).status()).toBe(409);
  await expect(page.locator("#walk-error")).toContainText(/changed|reload/i);
  expect(files).toHaveLength(0);
});

test("Walk-in: expired ticket is discarded before release, even with a valid snapshot", async ({ page }) => {
  await fixture(page);
  let releases = 0;
  const files: Download[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/studio-export/release")) releases++; });
  page.on("download", (d) => files.push(d));
  await page.route("**/studio-export/prepare", async (route) => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.fulfill({ response, json: { ...await response.json(), expires_at: "2001-01-01T00:00:00Z" } });
  });
  await page.locator("#open-export").click();
  await page.locator("#walk-bundle").click();
  await expect(page.locator("#walk-error")).toBeVisible();
  expect(files).toHaveLength(0);
  expect(releases).toBe(0);
});

test("Walk-in: keyboard, narrow reflow, blocked sharing links and no untrusted server text", async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 683, height: 384 });
  await page.emulateMedia({ forcedColors: "active", reducedMotion: "reduce" });
  const files: Download[] = [];
  page.on("download", (d) => files.push(d));
  await page.route("**/studio-export/prepare", async (route) => route.fulfill({
    status: 409, json: { code: "export_blocked", message: "private recipient data", details: {
      targets: ["sources", "field", "claims", "review", "raw source #13", "__proto__"],
    } },
  }));
  await page.locator("#open-export").press("Enter");
  await page.locator("#walk-bundle").press("Enter");
  await expect(page.locator("#walk-error")).toBeVisible();
  await expect(page.locator("#walk-export")).not.toContainText(/private recipient data|raw source|__proto__/);
  await expect(page.locator("[data-walk-target]")).toHaveCount(4);
  expect(await page.locator("#walk-export").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth;
  })).toBeTruthy();
  await page.locator('[data-walk-target="claims"]').press("Enter");
  await expect(page.locator("#review-drawer")).toBeVisible();
  await expect(page.locator("#walk-export")).toHaveCount(0);
  expect(files).toHaveLength(0);
});

test("Walk-in: a new private source blocks an in-flight ZIP and links to its local drawer", async ({ page }) => {
  const { branch_id } = await fixture(page);
  const parent = await (await page.request.get("/api/branches/" + branch_id)).json();
  const files: Download[] = [];
  page.on("download", (d) => files.push(d));
  await page.route("**/studio-export/release", async (route) => {
    const source = await page.request.post("/api/blueprints/" + parent.blueprint_id + "/sources", {
      data: { title: "Private source", text: "CANARY-PRIVATE: reviewer note", share_scope: "private" },
    });
    expect(source.status()).toBe(201);
    await route.continue();
  });
  await page.locator("#open-export").click();
  const release = page.waitForResponse((r) => r.url().endsWith("/studio-export/release"));
  await page.locator("#walk-bundle").click();
  expect((await release).status()).toBe(409);
  await expect(page.locator("#walk-error")).toBeVisible();
  await expect(page.locator("#walk-export")).not.toContainText(/CANARY|reviewer note/);
  const refused = page.waitForResponse((r) => r.url().endsWith("/studio-export/prepare"));
  await page.locator("#walk-simulator").click();
  expect((await refused).status()).toBe(409);
  await page.locator('[data-walk-target="sources"]').click();
  await expect(page.getByRole("dialog", { name: "Sources" })).toBeVisible();
  expect(files).toHaveLength(0);
});

test("Walk-in: previews cannot issue tickets; an accepted variant exports its paired baseline", async ({ page }) => {
  const { branch_id } = await fixture(page);
  const output = page.locator("#open-export");
  const files: Download[] = [];
  const requests: string[] = [];
  page.on("download", (f) => files.push(f));
  page.on("request", (r) => { if (r.url().includes("/studio-export/")) requests.push(r.url()); });
  await page.locator("#probe-node-ap-reviewer").click();
  await page.locator("#probe-inject").click();
  await expect(output).toBeDisabled();
  await expect(page.locator("#walk-export")).toHaveCount(0);
  await page.locator("#probe-close").click();
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="prefill"]').click();
  await expect(output).toBeDisabled();
  await expect(page.locator("#walk-export")).toHaveCount(0);
  expect(files).toHaveLength(0);
  expect(requests).toHaveLength(0);
  await page.locator("#synthesis-apply").click();
  await expect(page.locator("#branch-select")).not.toHaveValue(branch_id);
  await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText("10 of 10 served");
  await expect(page.locator("#studio-hud .hud-flow .hud-caption")).toHaveText("0 held");
  await output.click();
  const prepared = page.waitForResponse((r) => r.url().endsWith("/studio-export/prepare"));
  const bytes = await download(page, "bundle", "axiom-walk-in.zip");
  const { snapshot } = await (await prepared).json();
  expect(snapshot.comparison).toBe("matched");
  expect(snapshot.before.graph.nodes).toHaveLength(8);
  expect(snapshot.current.graph.nodes).toHaveLength(9);
  expect(requests).toHaveLength(2);
  expect(files).toHaveLength(1);
  const archive = entries(bytes);
  expect(archive.get("axiom-sim-routed.html")!.length).toBeGreaterThan(1000);
  expect((await PDFDocument.load(archive.get("axiom-battle-card.pdf")!)).getPageCount()).toBe(1);
  if (process.env.AXIOM_STUDIO_SCREENS) {
    await files[0].saveAs(join(process.env.AXIOM_STUDIO_SCREENS, "AXIOM-Walk-In-Example.zip"));
  }
});
