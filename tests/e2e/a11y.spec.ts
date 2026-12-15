import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W4c (UX-07): assistive navigation. The outline reads on its own and can move
 * through the route; every pin is named by its relation and the card at the far
 * end; Enter on a card announces the selection once; the inspector nudges a card
 * without a pointer; and the narrow layout, forced colours and reduced motion
 * keep all of that usable.
 *
 * The accessible names come from `toHaveAccessibleName` (a pin is a plain div,
 * so the ARIA snapshot does not print it) and the outline and card structure from
 * `ariaSnapshot`.
 */

const VIEWPORTS = [
  { name: "1366x768", width: 1366, height: 768, columns: true },
  { name: "900 px", width: 900, height: 800, columns: false },
  { name: "360 px", width: 360, height: 640, columns: false },
];

/** Tab until a control with this DOM id has focus. Returns the presses used. */
async function tabToId(page: Page, id: string, limit = 200): Promise<number> {
  for (let press = 1; press <= limit; press += 1) {
    await page.keyboard.press("Tab");
    if (await page.evaluate((wanted) => document.activeElement?.id === wanted, id)) return press;
  }
  return 0;
}

/** Tab until the focused control carries this accessible name. */
async function tabToName(page: Page, name: string, limit = 200): Promise<number> {
  for (let press = 1; press <= limit; press += 1) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(
      () => document.activeElement?.getAttribute("aria-label") ?? "",
    );
    if (label === name) return press;
  }
  return 0;
}

/** No sideways scroll: the document may not be wider than its window. */
async function expectNoHorizontalOverflow(page: Page) {
  const size = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(size.scrollWidth, JSON.stringify(size)).toBeLessThanOrEqual(size.clientWidth + 1);
}

/** The rules a media query actually ships, for the two preferences below. */
async function rulesInside(page: Page, media: string): Promise<string[]> {
  return page.evaluate((needle) => {
    const found: string[] = [];
    const walk = (rules: CSSRuleList, inside: string) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) walk(rule.cssRules, `${inside} ${rule.conditionText}`);
        else if (inside.includes(needle)) found.push(rule.cssText);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules, "");
      } catch {
        // A cross-origin sheet cannot be read; the app's own bundle is same-origin.
      }
    }
    return found;
  }, media);
}

for (const viewport of VIEWPORTS) {
  test(`${viewport.name}: one column order, no sideways scroll, and the selection stays`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await openSeed(page);
    await expectNoHorizontalOverflow(page);

    // Visual order equals DOM order: rail → canvas → inspector. Side by side the
    // columns read left to right; stacked they read top to bottom. The canvas is
    // never lifted above the rail (that was F-13).
    const boxes = await page.evaluate(() => {
      const box = (selector: string) => {
        const rect = document.querySelector(selector)?.getBoundingClientRect();
        return rect
          ? { top: Math.round(rect.top + window.scrollY), left: Math.round(rect.left) }
          : null;
      };
      return { rail: box(".rail"), canvas: box(".canvas-column"), inspector: box(".inspector") };
    });
    expect(boxes.rail, "the rail is laid out").not.toBeNull();
    expect(boxes.canvas, "the canvas is laid out").not.toBeNull();
    expect(boxes.inspector, "the inspector is laid out").not.toBeNull();
    if (viewport.columns) {
      expect(boxes.rail!.left).toBeLessThan(boxes.canvas!.left);
      expect(boxes.canvas!.left).toBeLessThan(boxes.inspector!.left);
    } else {
      expect(boxes.rail!.top).toBeLessThan(boxes.canvas!.top);
      expect(boxes.canvas!.top).toBeLessThan(boxes.inspector!.top);
    }

    // Exactly one outline row is in the tab order at every width.
    await expect(page.locator("#graph-outline [data-outline-id][tabindex='0']")).toHaveCount(1);
    await page.locator("#outline-print").click();
    await expect(page.locator("#outline-print")).toHaveAttribute("aria-current", "true");
    await expect(page.locator("#inspector h3")).toHaveText("Print labels");
    await expect(page.locator("article.card[aria-current='true']")).toHaveCount(1);
    // The inspector is one column at narrow widths and keeps the selection.
    const columns = await page.evaluate(() => {
      const twoUp = document.querySelector(".inspector .two-up");
      return twoUp ? getComputedStyle(twoUp).gridTemplateColumns.trim().split(/\s+/).length : 0;
    });
    if (viewport.columns) expect(columns).toBeGreaterThan(1);
    else expect(columns).toBe(1);
    // The nudge pad and the action bar fit the narrowest column.
    await page.locator("#arrange-card").click();
    const width = await page.evaluate(() => document.documentElement.clientWidth);
    for (const id of [
      "nudge-left",
      "nudge-right",
      "nudge-up",
      "nudge-down",
      "outline-go-up",
      "outline-go-down",
      "outline-go-source",
      "outline-go-return",
    ]) {
      const box = await page.locator("#" + id).boundingBox();
      expect(box, id).not.toBeNull();
      expect(box!.x, id).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, id).toBeLessThanOrEqual(width + 1);
    }
    await expectNoHorizontalOverflow(page);
  });
}

test("outline rows read on their own and the empty state is a live status", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);

  const outline = page.locator("#graph-outline");
  await expect(outline).toHaveAttribute("aria-label", "Graph outline");
  // The row's name is the step; its unit, wires, issue and summary are content
  // and the row's accessible description.
  await expect(page.locator("#outline-demand")).toHaveAccessibleName("1. Shelf-label orders");
  await expect(page.locator("#outline-demand")).toContainText("Unit: order");
  await expect(page.locator("#outline-demand")).toContainText("no volume in");
  await expect(page.locator("#outline-demand")).toContainText("Volume out to Print labels");
  await expect(page.locator("#outline-demand")).toContainText("No open issue");
  await expect(page.locator("#outline-demand")).toContainText(
    "Demand Shelf-label orders, unit order. 0 volume in, 1 volume out. No open issue.",
  );
  await expect(page.locator("#outline-print")).toContainText(
    "Volume in from Shelf-label orders · Volume out to Shop contribution",
  );
  await expect(page.locator("#outline-proof-evidence")).toContainText(
    "Note: The claim is assumed, not supported by a reviewer.",
  );
  await expect(page.locator("#outline-challenge")).toContainText("Unit: not stated");

  const snapshot = await outline.ariaSnapshot();
  expect(snapshot).toContain('- list "Graph outline"');
  expect(snapshot).toContain('button "1. Shelf-label orders"');
  expect(snapshot).toContain('button "2. Print labels"');
  expect(snapshot).toContain('button "6. Proof approval"');

  // A filtered list announces its count; a filter that hides the selection says so.
  await expect(page.locator("#outline-empty")).toHaveAttribute("role", "status");
  await expect(page.locator("#outline-empty")).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("#outline-empty")).toHaveText("6 of 6 steps shown.");
  await page.locator("#outline-print").click();
  await page.locator("#outline-search").fill("Shop");
  await expect(page.locator("#graph-outline [data-outline-id]")).toHaveCount(1);
  await expect(page.locator("#outline-empty")).toHaveText(
    "1 of 6 steps shown. The selected step is hidden by the search.",
  );
  await expect(page.locator("#graph-outline [data-outline-id][tabindex='0']")).toHaveCount(1);
  await page.locator("#outline-search").fill("zzz-no-match");
  await expect(page.locator("#outline-empty")).toBeVisible();
  await expect(page.locator("#outline-empty")).toContainText("No steps match “zzz-no-match”.");
  await expect(page.locator("#outline-empty")).toContainText("0 of 6 steps shown.");
  // Nothing to move from, and the bar says why instead of disappearing.
  for (const id of ["outline-go-up", "outline-go-down", "outline-go-source", "outline-go-return"]) {
    await expect(page.locator("#" + id)).toBeDisabled();
  }
  await expect(page.locator("#outline-actions-note")).toHaveText(
    "No step is showing, so there is nothing to move from.",
  );
});

test("keyboard: the outline walks the route with one tab stop and its action bar", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);

  // From the top of the page, with Tab only.
  expect(await tabToId(page, "outline-search"), "the search is reachable").toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-demand");
  await page.keyboard.press("ArrowDown");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-print");
  expect(await page.locator("#graph-outline [data-outline-id][tabindex='0']").count()).toBe(1);

  // Tab reaches the one action bar, which names the row it acts on.
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-go-up");
  await expect(page.locator("#outline-go-up")).toBeEnabled();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-go-down");
  // Print labels can move in three directions; the step it was not reached from
  // is the one move it cannot make, and the bar says so.
  await expect(page.locator("#outline-actions-note")).toHaveText(
    "Print labels: Return to step unavailable — no step to return to.",
  );

  // Go down: one selection, one message, and focus stays on the bar.
  await page.keyboard.press("Enter");
  await expect(page.locator("#outline-score")).toHaveAttribute("aria-current", "true");
  await expect(page.locator("#result-announcement")).toHaveText("Moved down to Shop contribution.");
  await expect(page.locator("#outline-go-down")).toBeDisabled();
  await expect(page.locator("#outline-go-down")).toBeFocused();
  await expect(page.locator("#outline-actions-note")).toContainText(
    "Go down unavailable — no volume goes out",
  );
  await expect(page.locator("#outline-actions-note")).toContainText(
    "Go to source unavailable — no claim is attached",
  );
  // The step it landed on can return to the step it came from.
  await expect(page.locator("#outline-go-return")).toBeEnabled();
  await expect(page.locator("#inspector h3")).toHaveText("Shop contribution");

  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-go-source");
  await page.keyboard.press("Tab");
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("outline-go-return");
  await page.keyboard.press("Enter");
  await expect(page.locator("#outline-print")).toHaveAttribute("aria-current", "true");
  await expect(page.locator("#result-announcement")).toHaveText("Returned to Print labels.");
  // A return ends the journey, so there is no second step behind it.
  await expect(page.locator("#outline-go-return")).toBeDisabled();
  await expect(page.locator("#outline-go-down")).toBeEnabled();
});

test("keyboard: Enter on a card announces once, and the inspector nudges with Escape back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);
  expect(await tabToId(page, "outline-search"), "the search is reachable").toBeGreaterThan(0);

  // A card is reachable with Tab alone, after the rail and the canvas toolbar.
  expect(await tabToName(page, "Process: Print labels"), "the card is a tab stop").toBeGreaterThan(0);

  // Exactly one live message, and it is the selection: no result sentence rides
  // along with it.
  await page.evaluate(() => {
    const region = document.getElementById("result-announcement")!;
    const spoken: string[] = [];
    (window as unknown as { __spoken: string[] }).__spoken = spoken;
    new MutationObserver(() => {
      const text = region.textContent?.trim() ?? "";
      if (text) spoken.push(text);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
  await page.keyboard.press("Enter");
  await expect(page.locator("#result-announcement")).toHaveText(
    "Selected Process: Print labels. Inspector shows its inputs.",
  );
  const spoken = await page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken);
  expect(spoken).toEqual(["Selected Process: Print labels. Inspector shows its inputs."]);
  // The selected marker is aria-current, not aria-selected.
  await expect(page.locator('article.card[aria-label="Process: Print labels"]')).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(
    page.locator('article.card[aria-label="Process: Print labels"]'),
  ).not.toHaveAttribute("aria-selected", /.*/);
  await expect(page.locator("#inspector h3")).toHaveText("Print labels");

  expect(await tabToId(page, "arrange-card"), "Arrange is reachable").toBeGreaterThan(0);
  await page.locator("#arrange-card").press("Enter");
  // Reach the nudge pad with Tab and move the card twice, 20 units a press.
  expect(await tabToId(page, "nudge-right"), "the nudge pad is reachable").toBeGreaterThan(0);
  const transform = () =>
    page.locator('.react-flow__node[data-id="print"]').evaluate((el) => el.getAttribute("style") ?? "").then((style) => {
      const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(style);
      return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
    });
  const before = await transform();
  expect(before).not.toBeNull();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  expect(await transform()).toEqual({ x: before!.x + 40, y: before!.y });
  expect(await page.evaluate(() => document.activeElement?.id)).toBe("nudge-right");

  // Escape returns focus to the card the nudge moved.
  await page.keyboard.press("Escape");
  await expect(page.locator('article.card[aria-label="Process: Print labels"]')).toBeFocused();

  // One record() per press: a single undo takes back a single nudge.
  await page.keyboard.press("Control+z");
  expect(await transform()).toEqual({ x: before!.x + 20, y: before!.y });
});

test("a nudge is saved: the moved position survives a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);
  await page.locator("#outline-print").click();
  const transform = () =>
    page
      .locator('.react-flow__node[data-id="print"]')
      .evaluate((el) => el.getAttribute("style") ?? "")
      .then((style) => {
        const match = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(style);
        return match ? { x: Number(match[1]), y: Number(match[2]) } : null;
      });
  const before = await transform();
  expect(before).not.toBeNull();

  // The pad is one button per direction, each named by what it does.
  await page.locator("#arrange-card").click();
  await expect(page.locator("#nudge-left")).toHaveAccessibleName("Nudge left by 20 canvas units");
  await expect(page.locator("#nudge-right")).toHaveAccessibleName(
    "Nudge right by 20 canvas units",
  );
  await expect(page.locator("#nudge-up")).toHaveAccessibleName("Nudge up by 20 canvas units");
  await expect(page.locator("#nudge-down")).toHaveAccessibleName("Nudge down by 20 canvas units");
  await expect(page.locator("#nudge-hint")).toContainText("20 canvas units");
  await expect(page.locator("#nudge-hint")).toContainText("Escape returns focus to the card");

  await page.locator("#nudge-right").click();
  await expect.poll(() => transform()).toEqual({ x: before!.x + 20, y: before!.y });
  // The move goes through touch(), so the draft is saved and the position is
  // part of the branch, not a local arrangement.
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect.poll(() => transform()).toEqual({ x: before!.x + 20, y: before!.y });
});

test("every pin is named by its relation and the other end", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);

  const pin = (node: string, handle: string) =>
    page.locator(
      `.react-flow__node[data-id="${node}"] .react-flow__handle[data-handleid="${handle}"]`,
    );

  await expect(pin("demand", "volume_out")).toHaveAccessibleName("Volume out, to Print labels");
  await expect(pin("print", "volume_in")).toHaveAccessibleName(
    "Volume in, from Shelf-label orders",
  );
  await expect(pin("print", "volume_out")).toHaveAccessibleName("Volume out, to Shop contribution");
  await expect(pin("print", "resource_in")).toHaveAccessibleName("Minutes in, from Operator time");
  await expect(pin("operator-pool", "resource_out")).toHaveAccessibleName(
    "Minutes out, to Print labels",
  );
  await expect(pin("print", "evidence_in")).toHaveAccessibleName("Claim in, from Proof approval");
  await expect(pin("proof-evidence", "evidence_out")).toHaveAccessibleName(
    "Claim out, to Print labels",
  );
  await expect(pin("print", "action_in")).toHaveAccessibleName(
    "Action in, from Challenge the bottleneck",
  );
  // A pin with no wire names its relation and direction, nothing invented.
  await expect(pin("score", "context_in")).toHaveAccessibleName("Context in");
  await expect(pin("demand", "context_out")).toHaveAccessibleName("Context out");

  // The card keeps its own name and its selected marker.
  const card = page.locator('.react-flow__node[data-id="print"]');
  await expect(card.locator("article.card")).toHaveAccessibleName("Process: Print labels");
  const snapshot = await card.ariaSnapshot();
  expect(snapshot).toContain('article "Process: Print labels"');
  expect(snapshot).toContain('heading "Print labels"');

  // Handle ids and behaviour are unchanged: the ids still drive the same wires.
  await expect(pin("print", "volume_in")).toHaveAttribute("data-handleid", "volume_in");
  await expect(page.locator(".wire-list")).toContainText("Print labels → Shop contribution");
});

test.describe("200% zoom", () => {
  // 1366x768 at 200% is 683x384 CSS pixels at twice the device density.
  test.use({ viewport: { width: 683, height: 384 }, deviceScaleFactor: 2 });

  test("the workspace at 200% has no sideways scroll and one inspector column", async ({
    page,
  }) => {
    await openSeed(page);
    await expectNoHorizontalOverflow(page);
    await page.locator("#outline-print").click();
    await expect(page.locator("#inspector h3")).toHaveText("Print labels");
    await expectNoHorizontalOverflow(page);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const twoUp = document.querySelector(".inspector .two-up");
          return twoUp ? getComputedStyle(twoUp).gridTemplateColumns.trim().split(/\s+/).length : 1;
        }),
      )
      .toBe(1);
    // The action bar is still reachable at this size.
    await page.locator("#outline-go-up").scrollIntoViewIfNeeded();
    await expect(page.locator("#outline-go-up")).toBeVisible();
  });
});

test("forced colours keep the card, outline, inspector and score bar legible", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.emulateMedia({ forcedColors: "active" });
  await openSeed(page);
  expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);

  // The rules are shipped for the four surfaces, not merely emulated.
  const rules = await rulesInside(page, "forced-colors");
  for (const selector of [".card", ".outline__row", ".inspector", ".scorebar"]) {
    expect(
      rules.some((rule) => rule.includes(selector)),
      `a forced-colors rule names ${selector}`,
    ).toBe(true);
  }

  // Selection keeps a non-colour cue: an outline on the card and weight on the row.
  await page.locator("#outline-print").click();
  await expect(page.locator("#outline-print")).toHaveAttribute("aria-current", "true");
  const row = await page.locator("#outline-print").evaluate((el) => {
    const style = getComputedStyle(el);
    return { weight: Number(style.fontWeight), border: style.borderTopColor };
  });
  expect(row.weight).toBeGreaterThanOrEqual(600);
  expect(row.border).not.toBe("rgba(0, 0, 0, 0)");
  const card = await page.locator("article.card[aria-current='true']").evaluate((el) => {
    const style = getComputedStyle(el);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(card.style).not.toBe("none");
  expect(card.width).toBeGreaterThanOrEqual(2);
  // The score bar keeps a visible edge and readable labels.
  const bar = await page.locator(".scorebar").first().evaluate((el) => {
    const style = getComputedStyle(el);
    return { border: parseFloat(style.borderTopWidth), width: el.getBoundingClientRect().width };
  });
  expect(bar.border).toBeGreaterThanOrEqual(1);
  expect(bar.width).toBeGreaterThan(0);
  await expectNoHorizontalOverflow(page);
});

test("reduced motion stops the canvas transitions and the wire dash animation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openSeed(page);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(
    true,
  );

  const rules = await rulesInside(page, "prefers-reduced-motion");
  expect(rules.some((rule) => rule.includes(".react-flow__edge-path"))).toBe(true);
  expect(rules.some((rule) => rule.includes(".react-flow__node"))).toBe(true);

  const motion = await page.locator(".react-flow__edge-path").first().evaluate((el) => {
    const style = getComputedStyle(el);
    return { animation: style.animationName, transition: style.transitionDuration };
  });
  expect(motion.animation).toBe("none");
  expect(motion.transition).toBe("0s");
  await expectNoHorizontalOverflow(page);
});


test.describe("touch arrangement",()=>{
  test.use({hasTouch:true,viewport:{width:360,height:640}});
  test("Arrange opens with a real tap and exposes the non-drag moves",async({page})=>{
    await openSeed(page);
    await page.locator("#outline-print").tap();
    await expect(page.locator("#nudge-right")).not.toBeVisible();
    await page.locator("#arrange-card").tap();
    for(const direction of ["left","right","up","down"])
      await expect(page.locator("#nudge-"+direction)).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});
