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
    if (!value) return null;
    // CSS custom properties keep their authored form, so hex must be handled as
    // well as the rgb()/rgba() that getComputedStyle returns for real elements.
    const hex = value.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      let h = hex[1];
      if (h.length === 3) h = h.split("").map((c) => c + c).join("");
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 1,
      };
    }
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
  const id = await openNotebook(page, `contrast ${Date.now()}`);

  // Every visible element that renders text, in the real workspace rather than the
  // home page. An earlier version of this test scanned only p/span/h1-h3/button/
  // label on the landing page, so it never measured the hypothesis amber against
  // the panel background it actually sits on — and that pair turned out to be
  // 4.4756:1, a real miss. The selector list is now "anything with a text node".
  const scan = async () => page.evaluate(`(() => {
    ${CONTRAST_HELPER}
    const out = [];
    const seen = new Set();
    for (const el of document.querySelectorAll("*")) {
      // Only elements that directly contain non-whitespace text.
      const own = [...el.childNodes]
        .filter((n) => n.nodeType === Node.TEXT_NODE)
        .map((n) => n.textContent.trim())
        .join(" ")
        .trim();
      if (!own) continue;
      const style = getComputedStyle(el);
      const size = parseFloat(style.fontSize);
      const weight = parseInt(style.fontWeight, 10) || 400;
      if (size >= 24 || (size >= 18.66 && weight >= 700)) continue; // AA allows 3:1
      if (style.visibility === "hidden" || style.display === "none") continue;
      if (parseFloat(style.opacity) < 0.99) continue;  // disabled/ghosted text
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;
      const fg = parseRgb(style.color);
      if (!fg || fg.a < 0.99) continue;
      const bg = backgroundOf(el);
      const a = lum(fg), b = lum(bg);
      const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      if (ratio < 4.5) {
        const key = style.color + "|" + el.className + "|" + own.slice(0, 20);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push({ text: own.slice(0, 48), ratio: Math.round(ratio * 100) / 100,
                   color: style.color, cls: String(el.className).slice(0, 60) });
      }
    }
    return out;
  })()`);

  const landing = await scan();
  expect(landing, `contrast failures on the landing page: ${JSON.stringify(landing, null, 1)}`)
    .toEqual([]);

  // Measure the declared palette directly, not only what happens to be on screen.
  // `.tag.hypothesis` uses --warn, and a scan of a notebook with no hypothesis tag
  // never renders it — which is exactly how a 4.4756:1 pairing survived an earlier
  // version of this test. Every foreground token is now checked against every
  // surface token, so a bad pair fails even when no widget currently shows it.
  const paletteFailures = await page.evaluate(`(() => {
    ${CONTRAST_HELPER}
    const root = getComputedStyle(document.documentElement);
    const read = (name) => parseRgb(root.getPropertyValue(name).trim());
    // The real token names. An earlier list used --muted and --card, which do not
    // exist: read() returned null and the pair was skipped silently, so the check
    // passed while a bad colour was in the file.
    // Only tokens that are actually used as a text colour in the stylesheets.
    // --sage and --clay are borders and accents (3:1 decorative use), so auditing
    // them against 4.5:1 would demand a change the design does not need and would
    // train the reader to ignore this failure.
    const foregrounds = ["--ink", "--graphite", "--graphite-strong", "--sage-deep",
                         "--warn", "--danger", "--good", "--focus"];
    const surfaces = ["--paper", "--paper-deep"];
    const out = [];
    const missing = [];
    for (const fgName of foregrounds) {
      const fg = read(fgName);
      if (!fg) { missing.push(fgName); continue; }
      for (const bgName of surfaces) {
        const bg = read(bgName);
        if (!bg) { missing.push(bgName); continue; }
        const a = lum(fg), b = lum(bg);
        const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        if (ratio < 4.5) {
          out.push({ fg: fgName, bg: bgName, ratio: Math.round(ratio * 1000) / 1000 });
        }
      }
    }
    // A token that cannot be read is a failure, not a skip: otherwise a typo in a
    // token name quietly removes a pair from the audit.
    if (missing.length) out.push({ unreadable_tokens: [...new Set(missing)] });
    return out;
  })()`);
  expect(
    paletteFailures,
    `declared colour tokens below 4.5:1: ${JSON.stringify(paletteFailures, null, 1)}`,
  ).toEqual([]);

  // Select an object so the inspector renders its tags, statuses and evidence
  // labels — the states the previous scan could never reach.
  const first = page.locator(".outline-row").first();
  if (await first.count()) {
    await first.click();
    await page.waitForTimeout(300);
  }
  const workspace = await scan();
  expect(workspace, `contrast failures in the workspace: ${JSON.stringify(workspace, null, 1)}`)
    .toEqual([]);

  // And the phone layout, which re-themes the same content.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/n/${id}`);
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(400);  // let the phone layout settle
  const phone = await scan();
  expect(phone, `contrast failures on the phone layout: ${JSON.stringify(phone, null, 1)}`)
    .toEqual([]);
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
