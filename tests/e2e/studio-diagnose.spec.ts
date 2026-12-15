import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test, expect, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 } });

async function capture(page: Page, name: string) {
  if (!process.env.AXIOM_STUDIO_SCREENS) return;
  await page.screenshot({ path: join(process.env.AXIOM_STUDIO_SCREENS, name + ".png"), animations: "disabled" });
}

async function openInvoices(page: Page, observed = false) {
  const packet = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  if (observed) {
    const split = packet.graph.nodes.find((node: { id: string }) => node.id === "ap-split");
    split.data.order = "observed";
    split.data.observedCases = Array.from({ length: 10 }, (_, n) => ({
      id: "invoice-" + n, route: n < 8 ? "standard" : "exception",
    }));
    packet.confidence["ap-split"].observedCases = {
      kind: "quoted", source_label: "Training queue", source_excerpt: "Eight matches, then two exceptions.",
    };
  }
  const created = await page.request.post("/api/studio/import", { data: packet });
  expect(created.ok()).toBeTruthy();
  const { branch_id, rev } = await created.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  const original = async () => (await page.request.get("/api/branches/" + branch_id)).text();
  return { branch_id, rev, original };
}

test("X-Ray: six checks distinguish flags from unknowns, and assumptions open specific questions", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openInvoices(page);
  const wireFlags = page.locator(".edge-xray");
  await expect(wireFlags.first()).toBeAttached();
  const reviewer = page.locator("#xray-node-ap-reviewer");
  await expect(reviewer).toBeVisible();
  await reviewer.press("Enter");
  const drawer = page.locator("#xray-ledger");
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText("Who can cover an absent approver?");
  await expect(drawer).toContainText(/context.switch/i);
  await page.locator("#xray-all").click();
  await expect(drawer.locator("[data-check]")).toHaveCount(6);
  await expect(drawer.locator('[data-check="wait"]')).toHaveAttribute("data-state", "unknown");
  await expect(drawer.locator('[data-check="switch"]')).toHaveAttribute("data-state", "flag");
  await expect(drawer.locator('[data-check="shadow"]')).toHaveAttribute("data-state", "flag");
  await capture(page, "studio-xray");
  await drawer.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(reviewer).toBeFocused();
  await page.locator("#studio-xray").press("Enter");
  await expect(drawer).toBeVisible();
  await page.locator("#xray-close").click();
  await expect(page.locator("#studio-xray")).toBeFocused();
  await page.locator("#discover-ap-demand").press("Enter");
  await expect(drawer.locator("#discovery-question")).not.toBeEmpty();
  await page.locator("#mode-proof").click();
  await expect(drawer).toHaveCount(0);
  await expect(page.locator("[data-probe-node]")).toHaveCount(0);
});

test("Probe: target, jam and loss stay hypothetical; no editing, export or baseline writes", async ({ page }) => {
  const { original } = await openInvoices(page);
  const before = await original();
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!["GET", "HEAD"].includes(request.method()) && request.url().includes("/api/")) writes.push(request.url());
  });
  const probe = page.locator("#probe-node-ap-reviewer");
  await probe.press("Enter");
  const rail = page.locator("#studio-probe");
  await expect(rail).toBeVisible();
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await expect(page.locator("#probe-inject")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#probe-inject").press("Enter");
  await expect(page.locator("#probe-inject")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#studio-hud")).toContainText("210.53%");
  await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText("8 of 10 served");
  await expect(page.locator("#studio-hud .hud-flow .hud-caption")).toHaveText("0 held · 2 deferred");
  await expect(page.locator('[data-id="ap-reviewer"] [data-probe-root]')).toBeAttached();
  await expect(page.locator('[data-id="ap-exception"] [data-probe-jam]')).toBeAttached();
  await expect(page.locator('[data-id="ap-outcome"] [data-probe-loss]')).toBeAttached();
  await expect(page.locator('[data-id="ap-outcome"] [data-probe-path]')).toHaveCount(0);
  await expect(page.locator(".edge-fault").first()).toBeAttached();
  await expect(page.locator("#inline-value-ap-reviewer")).toHaveValue("570");
  await expect(page.locator("#inline-value-ap-reviewer")).not.toBeEditable();
  await expect(page.locator("#quick-team")).not.toBeEditable();
  for (const id of ["open-export", "mode-proof", "undo-edit", "studio-target", "branch-select", "fork-button"]) {
    await expect(page.locator("#" + id)).toBeDisabled();
  }
  await expect(page.locator(".hud-trace")).toBeDisabled();
  await expect(page.locator(".hud-trust")).toBeDisabled();
  await page.keyboard.press("Control+z");
  await expect(page.locator("#studio-hud")).toContainText("210.53%");
  const bounds = await page.locator("#studio-hud").boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(799);
  await capture(page, "studio-probe");
  await page.locator("#probe-close").click();
  await expect(rail).toHaveCount(0);
  await expect(page.locator("#inline-value-ap-reviewer")).toHaveValue("1140");
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await expect(page.locator("#open-export")).toBeEnabled();
  expect(writes).toEqual([]);
  expect(await original()).toBe(before);
});

test("Probe: stack on another node and replay a pin after reload, without changing the branch", async ({ page }) => {
  const { original, branch_id, rev } = await openInvoices(page);
  const before = await original();
  await page.locator("#studio-tour").click();
  await expect(page.locator("#studio-playback")).toBeVisible();
  await page.locator("#probe-node-ap-reviewer").click();
  await expect(page.locator("#studio-playback")).toHaveCount(0);
  await page.locator("#probe-inject").click();
  await page.locator("#probe-stack").click();
  await page.locator("#probe-node-ap-demand").click();
  await page.locator('[data-fault-kind="load_40"]').click();
  await expect(page.locator("#studio-probe")).toHaveAttribute("data-probe-size", "2");
  await expect(page.locator("#studio-hud")).toContainText("5 deferred");
  const saving = page.waitForResponse((r) =>
    r.url().includes("/api/branches/" + branch_id + "/probes") && r.request().method() === "POST");
  await page.locator("#probe-pin").click();
  expect((await saving).ok()).toBeTruthy();
  const pins = await page.request.get("/api/branches/" + branch_id + "/probes?base_rev=" + rev);
  const bundle = await pins.json();
  expect(bundle.pins).toHaveLength(1);
  expect(bundle.pins[0].faults).toHaveLength(2);
  expect(await original()).toBe(before);
  await page.reload();
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await page.locator("#probe-node-ap-reviewer").click();
  await page.locator("#probe-pins").selectOption("1");
  await expect(page.locator("#studio-hud")).toContainText("5 deferred");
  await page.locator("#probe-close").click();
  expect(await original()).toBe(before);
});

test("Probe on What-If: no pin, no outbound action and no loss of the unsaved edit", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { original } = await openInvoices(page, true);
  const before = await original();
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/probes")) reads.push(request.url());
  });
  const input=page.locator("#inline-value-ap-standard");
  for(let i=0;i<6 && !await input.isVisible();i++)
    await page.locator(".react-flow__controls-zoomin").click();
  await expect(page.locator("#board")).toHaveAttribute("data-zoom","detail");
  await expect(input).toBeVisible();
  await expect(input).toBeEditable();
  await page.locator("#inline-value-ap-standard").fill("30");
  await page.locator("#inline-value-ap-standard").press("Enter");
  await expect(page.locator("#what-if")).toBeVisible();
  await expect(page.locator("#studio-hud")).toContainText("84.21%");
  await page.locator("#probe-node-ap-reviewer").click();
  await page.locator("#probe-inject").click();
  await expect(page.locator("#probe-pin")).toBeDisabled();
  await expect(page.locator("#what-if-save")).toBeDisabled();
  await expect(page.locator("#what-if-revert")).toBeDisabled();
  await expect(page.locator("#open-export")).toBeDisabled();
  await page.locator("#probe-close").click();
  await expect(page.locator("#inline-value-ap-standard")).toHaveValue("30");
  await expect(page.locator("#studio-hud")).toContainText("84.21%");
  await page.locator("#what-if-revert").click();
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  expect(reads).toEqual([]);
  expect(await original()).toBe(before);
});
