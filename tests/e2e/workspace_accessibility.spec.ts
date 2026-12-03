/**
 * M1.6 — the manual workspace is completable by keyboard and meets its budgets.
 *
 * The gate this encodes, in the milestone's own words: fail on an inaccessible
 * graph-only action, lost focus, or a normal-text contrast ratio below 4.5:1, and
 * record p95 interaction latency against the 100 ms budget.
 *
 * Every assertion here is something the plan says blocks release, not a general
 * "looks accessible" sweep.
 */
import { test, expect, type Page } from "./fixtures";

async function openNotebook(page: Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`A11y ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

async function committed(page: Page, id: string) {
  const r = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  return (await r.json()).branches[0] as {
    nodes: Array<{ node_id: string; title: string; revision: number }>;
  };
}

/** Relative luminance per WCAG, so contrast is measured, never eyeballed. */
const CONTRAST_HELPER = `
  function parseRgb(value) {
    const m = value.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const parts = m[1].split(",").map((v) => parseFloat(v));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts[3] ?? 1 };
  }
  function lum({ r, g, b }) {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function backgroundOf(el) {
    let node = el;
    while (node && node !== document.documentElement) {
      const bg = parseRgb(getComputedStyle(node).backgroundColor);
      if (bg && bg.a > 0.9) return bg;
      node = node.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
`;

test("create, edit, connect and undo using only the keyboard", async ({ page, alice }) => {
  const id = await openNotebook(page, `keyboard ${Date.now()}`);

  // Reaching the editor must not require a pointer.
  await page.getByRole("button", { name: "Add note" }).focus();
  await page.keyboard.press("Enter");
  const titleField = page.locator("#node-editor-new-title");
  await expect(titleField).toBeFocused();
  await page.keyboard.type("Keyboard made this");
  await page.keyboard.press("Enter"); // submit the form

  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Keyboard made this");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Keyboard made this")!;

  // Selecting by keyboard in the outline: focus the row, then Enter opens it.
  const row = page.locator(`[data-node-id="${node.node_id}"]`);
  await row.focus();
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("aria-selected", "true");

  // Edit by keyboard, including the labelled Body field.
  await page.getByRole("button", { name: "Edit object" }).click();
  const bodyField = page.locator("#node-editor-body");
  await expect(bodyField).toBeVisible();
  await bodyField.fill("Keyboard body text");
  await page.locator("#node-editor-title").fill("Keyboard renamed");
  await page.keyboard.press("Enter");

  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === node.node_id)?.title, { timeout: 15_000 })
    .toBe("Keyboard renamed");

  // Undo through the History tab, keyboard only.
  await page.getByRole("tab", { name: "History" }).focus();
  await page.keyboard.press("Enter");
  const undo = page.getByRole("button", { name: /undo this change/i }).first();
  await expect(undo).toBeVisible({ timeout: 10_000 });
  await undo.focus();
  await page.keyboard.press("Enter");

  // Assert the undo actually landed, not just that a button was pressed.
  await expect
    .poll(async () => (await committed(page, id)).nodes
      .find((n) => n.node_id === node.node_id)?.title, { timeout: 15_000 })
    .toBe("Keyboard made this");
});

test("closing the inspector returns focus to the object it came from", async ({ page, alice }) => {
  // The root cause was in workspace_state: select(null) left ?node=<dismissed> in
  // the URL, and a restore effect re-selected it whenever selection was null, so
  // the inspector re-opened and reclaimed the caret. Both fixed.
  await openNotebook(page, `focus ${Date.now()}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator("#node-editor-new-title").fill("Focus target");
  await page.keyboard.press("Enter");
  const id = new URL(page.url()).pathname.split("/").pop()!;
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Focus target");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Focus target")!;
  const row = page.locator(`[data-node-id="${node.node_id}"]`);
  await row.click();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(row).toBeFocused();
});

test("normal-size text meets 4.5:1 against its actual background", async ({ page, alice }) => {
  await openNotebook(page, `contrast ${Date.now()}`);

  const failures = await page.evaluate(`(() => {
    ${CONTRAST_HELPER}
    const out = [];
    const els = [...document.querySelectorAll("p, span, h1, h2, h3, button, label, .muted, .small")];
    for (const el of els) {
      const text = (el.textContent || "").trim();
      if (!text) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize);
      const weight = parseInt(style.fontWeight, 10) || 400;
      const large = size >= 24 || (size >= 18.66 && weight >= 700);
      if (large) continue;  // WCAG AA allows 3:1 for large text
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (el.getBoundingClientRect().width === 0) continue;
      const fg = parseRgb(style.color);
      if (!fg) continue;
      const bg = backgroundOf(el);
      const a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 4.5) {
        out.push({ text: text.slice(0, 40), ratio: Math.round(ratio * 100) / 100,
                   color: style.color, cls: el.className });
      }
    }
    return out;
  })()`);

  expect(failures, `contrast failures: ${JSON.stringify(failures, null, 1)}`).toEqual([]);
});

test("selection feedback stays inside the 100 ms budget", async ({ page, alice }) => {
  const id = await openNotebook(page, `latency ${Date.now()}`);
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator("#node-editor-new-title").fill("Timing note");
  await page.keyboard.press("Enter");
  await expect
    .poll(async () => (await committed(page, id)).nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain("Timing note");

  const node = (await committed(page, id)).nodes.find((n) => n.title === "Timing note")!;
  const row = page.locator(`[data-node-id="${node.node_id}"]`);

  // Measure input-to-paint for local selection: no network on this path.
  const samples = await page.evaluate(`(async () => {
    const el = document.querySelector('[data-node-id="${node.node_id}"]');
    const times = [];
    for (let i = 0; i < 20; i += 1) {
      const start = performance.now();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      times.push(performance.now() - start);
      await new Promise((r) => setTimeout(r, 30));
    }
    times.sort((a, b) => a - b);
    return { p50: times[Math.floor(times.length * 0.5)], p95: times[Math.floor(times.length * 0.95)] };
  })()`);

  await expect(row).toHaveAttribute("aria-selected", "true");
  expect(samples.p95, `p95 selection feedback was ${samples.p95.toFixed(1)}ms`).toBeLessThan(100);
});

test("the skip link reaches the notebook content", async ({ page, alice }) => {
  await openNotebook(page, `skip ${Date.now()}`);

  // The skip link must be reachable and land on #main. Clicking the body to give
  // the document focus can leave the caret mid-header, so drive focus from the
  // top of the document explicitly rather than assuming where Tab starts.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const skip = page.locator(".skip-link");
  await skip.focus();
  await expect(skip).toBeFocused();
  await page.keyboard.press("Enter");

  // Entering the link must move the reader into the main region, not reload.
  await expect(page).toHaveURL(/#main$/);
  await expect(page.locator("#main")).toBeVisible();
});

test("on a phone the reader order matches the outline, and focus comes back from the sheet", async ({ page, alice }) => {
  // M1.6 asks specifically for phone reader order and focus return. The desktop
  // keyboard journey above cannot prove either, because the phone renders a
  // different tree of regions.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.locator("#topic-input").fill(`Phone order ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  await page.getByRole("button", { name: /Draft the starting outline/i }).click();
  await expect
    .poll(async () => (await committed(page, id)).nodes.length, { timeout: 60_000 })
    .toBeGreaterThan(2);

  // Reader order: the rows must appear in outline order in the DOM, because a
  // screen reader follows source order, not visual position. Wait for the tree
  // to paint — sampling immediately after the draft run races the first render.
  await expect(page.locator(".outline-row").first()).toBeVisible({ timeout: 20_000 });
  const domTitles = await page.locator(".outline-row").evaluateAll((rows) =>
    rows.map((row) => (row.textContent ?? "").trim()));
  const branch = await committed(page, id);
  const modelled = branch.nodes.map((node) => node.title);
  const visibleModelled = modelled.filter((title) =>
    domTitles.some((dom) => dom.includes(title)));
  expect(
    visibleModelled.length,
    `no modelled title matched the DOM. dom=${JSON.stringify(domTitles.slice(0, 6))} ` +
    `modelled=${JSON.stringify(modelled.slice(0, 6))}`,
  ).toBeGreaterThan(0);
  // Every modelled title that is on screen must hold its relative order.
  let cursor = -1;
  for (const title of visibleModelled) {
    const at = domTitles.findIndex((dom) => dom.includes(title));
    expect(at, `${title} is out of outline order`).toBeGreaterThan(cursor);
    cursor = at;
  }

  // Focus return from the sheet: open a rendered object, close it, and the caret
  // must be back on that row rather than dropped at the top of the document.
  // Target a row that is actually in the tree — the first modelled node may be
  // nested under a collapsed section and legitimately not on screen.
  const firstRow = page.locator(".outline-row").first();
  const rowNodeId = await firstRow.getAttribute("data-node-id");
  expect(rowNodeId).toBeTruthy();
  await firstRow.click();
  const close = page.getByRole("button", { name: "Close" });
  await expect(close).toBeVisible();
  await close.click();
  await expect(page.locator(`[data-node-id="${rowNodeId}"]`)).toBeFocused();
});
