import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 } });

async function capture(page: Page, name: string) {
  if (!process.env.AXIOM_STUDIO_SCREENS) return;
  await page.screenshot({ path: join(process.env.AXIOM_STUDIO_SCREENS, name + ".png"), animations: "disabled" });
}

async function loadModel(page: Page, observed = false) {
  const raw = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  if (observed) {
    const split = raw.graph.nodes[2].data;
    split.order = "observed";
    split.observedCases = Array.from({ length: 10 }, (_, i) => ({
      id: "invoice-" + i, route: i < 8 ? "standard" : "exception",
    }));
    raw.confidence["ap-split"].observedCases = {
      kind: "quoted", source_label: "Training queue", source_excerpt: "Eight matches, then two exceptions.",
    };
  }
  const created = await page.request.post("/api/studio/import", { data: raw });
  expect(created.ok()).toBeTruthy();
  const { branch_id } = await created.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  return branch_id as string;
}

async function zoomToControls(page: Page, node = "ap-standard") {
  const input = page.locator("#inline-value-" + node);
  for (let i = 0; i < 3 && !(await input.isVisible()); i++) {
    await page.locator(".react-flow__controls-zoomin").click();
  }
  await expect(input).toBeVisible();
  return input;
}

test("Studio live face: overload, precise keyboard edit, one undo and zoomed-out titles", async ({ page }) => {
  await loadModel(page);
  const seconds = await zoomToControls(page);
  await expect(seconds).toHaveValue("60");
  await expect(page.locator("#health-ap-standard")).toContainText("105.26%");
  await seconds.fill("30");
  await seconds.press("Enter");
  await expect(seconds).toBeFocused();
  await expect(page.locator("#studio-hud")).toContainText("84.21%");
  await expect(page.locator("#health-ap-standard")).toContainText("84.21%");
  await expect(page.locator("#inspector")).not.toBeVisible();
  await page.locator("#undo-edit").click();
  await expect(seconds).toHaveValue("60");
  await expect(page.locator("#health-ap-standard")).toContainText("105.26%");
  await page.locator(".react-flow__controls-zoomout").click({ clickCount: 3, delay: 250 });
  await expect(page.locator('[data-id="ap-standard"] .card__title')).toBeVisible();
  await expect(seconds).not.toBeVisible();
});

test("Ground Truth: edit is hypothetical until Save, Revert and Save both preserve the original bytes", async ({ page }) => {
  const baseline = await loadModel(page, true);
  const original = async () => (await page.request.get("/api/branches/" + baseline)).text();
  const before = await original();
  const seconds = await zoomToControls(page);
  await expect(page.locator("#inline-value-ap-split")).not.toBeEditable();
  await seconds.fill("30");
  await seconds.press("Enter");
  await expect(page.locator("#what-if")).toContainText("Simulating What-If");
  await expect(page.locator('[data-id="ap-standard"] [data-modified="true"]')).toBeVisible();
  await expect(page.locator("#open-export")).toBeDisabled();
  await expect(page.locator("#mode-proof")).toBeDisabled();
  expect(await original()).toEqual(before);
  await page.locator("#what-if-revert").click();
  await expect(page.locator("#what-if")).toHaveCount(0);
  await expect(seconds).toHaveValue("60");
  await page.locator("#quick-team").fill("2");
  await page.locator("#quick-team").press("Enter");
  await expect(page.locator("#what-if")).toBeVisible();
  await expect(page.locator("#studio-hud")).toContainText("52.63%");
  await capture(page, "what-if");
  await page.locator("#what-if-save").click();
  await expect(page.locator("#branch-select")).not.toHaveValue(baseline);
  await expect(page.locator("#what-if")).toHaveCount(0);
  expect(await original()).toEqual(before);
  await page.reload();
  await expect(page.locator("#quick-team")).toHaveValue("2");
});

test("Three-stop tour starts with the jam; skip, replay and finish via the keyboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await page.locator("#studio-prompt").fill("Repair booking capacity");
  await page.locator("#template-service").click();
  const player = page.locator("#studio-playback");
  await expect(player).toHaveAttribute("data-mode", "tour");
  await expect(player).toContainText(/Top jam/i);
  await expect(page.locator('[data-trace="current"]')).toContainText("Service coordinator");
  await expect.poll(() => page.locator("#board").evaluate((board) => {
    const area = board.getBoundingClientRect();
    return Array.from(board.querySelectorAll(".card")).every((card) => {
      const box = card.getBoundingClientRect();
      return box.width > 0 && box.top > area.top && box.bottom < area.bottom &&
        box.left > area.left && box.right < area.right;
    });
  })).toBe(true);
  await capture(page, "studio-tour");
  await page.locator("#playback-close").click();
  await expect(player).not.toBeVisible();
  await page.locator("#studio-tour").press("Enter");
  await expect(player).toBeFocused();
  await player.press("ArrowRight");
  await expect(player).toHaveAttribute("data-step", "2");
  await player.press("ArrowRight");
  await expect(player).toHaveAttribute("data-step", "3");
  await expect(page.locator("#playback-next")).toBeDisabled();
  await player.press("Escape");
  await expect(page.locator("#studio-tour")).toBeFocused();
  const hint = page.getByRole("button", { name: /Why keep Service coordinator/ });
  await hint.focus();
  await expect(page.getByRole("tooltip")).toContainText("Hidden tax");
  await hint.press("Escape");
  await expect(page.getByRole("tooltip")).not.toBeVisible();
});

test("Reduced motion: trace the deferred tenth invoice without counting uncharged time or later steps", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await loadModel(page, true);
  await expect(page.locator(".edge-private").first()).toBeAttached();
  await expect(page.locator('[data-id="ap-split"] .live-private')).toBeVisible();
  await page.locator(".hud-trace").press("Enter");
  const player = page.locator("#studio-playback");
  await expect(player).toHaveAttribute("data-mode", "trace");
  await expect(page.locator("#playback-toggle")).toContainText("Play");
  await page.locator("#playback-order").fill("10");
  for (const step of ["ap-intake", "ap-split", "ap-exception"]) {
    await page.locator("#playback-next").press("Enter");
    await expect(page.locator('[data-id="' + step + '"] [data-trace="current"]')).toBeVisible();
    await expect(page.locator(".trace-token")).toHaveCount(0);
  }
  await expect(player).toHaveAttribute("data-disposition", "deferred");
  await expect(page.locator("#playback-story")).toContainText(/deferred/i);
  await expect(page.locator("#playback-story")).toContainText("6 min needed · 5 min left");
  await expect(page.locator("#playback-capacity")).toBeVisible();
  await expect(page.locator("#playback-fix")).toBeVisible();
  await expect(page.locator("#playback-toll")).toContainText("60 s");
  await expect(page.locator("#playback-toll")).toContainText("CAD 0.37");
  await expect(page.locator("#playback-next")).toBeDisabled();
  await expect(page.locator('.edge-current')).toHaveCount(1);
  await expect(page.locator('[data-id="ap-reviewer"] [data-trace="resource"]')).toBeVisible();
  await capture(page, "tenth-invoice");
  await player.press("Escape");
  await expect(page.locator(".hud-trace")).toBeFocused();
});

test("A deferred invoice teaches the shortfall, tests the actual reviewer and targets only its exception step", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const baseline = await loadModel(page);
  const read = async () => (await page.request.get("/api/branches/" + baseline)).text();
  const before = await read();
  const trace = page.locator(".hud-trace");
  await expect(trace).toHaveText("Trace invoice 10");
  await page.locator('[data-id="ap-reviewer"] .card__title').click();
  await expect(page.locator("#case-shortfall")).toContainText("6 min needed · 5 min left");
  await page.locator("#case-shortfall button").press("Enter");
  for (let i = 0; i < 3; i++) await page.locator("#playback-next").press("Enter");
  await expect(page.locator("#playback-story")).toContainText("6 min needed · 5 min left");
  await page.locator("#playback-capacity").press("Enter");
  await expect(page.locator("#studio-playback")).toHaveCount(0);
  await expect(page.locator("#studio-probe")).toContainText("Reviewer time");
  await expect(page.locator("#probe-inject")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#probe-close").click();
  await trace.press("Enter");
  for (let i = 0; i < 3; i++) await page.locator("#playback-next").press("Enter");
  await page.locator("#playback-fix").press("Enter");
  await expect(page.locator("#studio-playback")).toHaveCount(0);
  await expect(page.locator('[data-id="ap-exception"] [data-ghost-old]')).toBeVisible();
  await expect(page.locator("#studio-synthesis")).toBeFocused();
  await page.keyboard.press("Escape");
  expect(await read()).toBe(before);
});

test("Trace animates the actual incoming path, then is withdrawn on an edit", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await loadModel(page);
  await page.locator(".hud-trace").click();
  await expect(page.locator("#playback-toggle")).toContainText("Pause");
  await expect(page.locator(".edge-current .trace-token animateMotion")).toBeAttached();
  await expect(page.locator('[data-id="ap-intake"] [data-trace="current"]')).toBeVisible();
  await page.locator("#playback-toggle").click();
  await expect(page.locator("#playback-toggle")).toContainText("Play");
  await page.locator("#quick-team").fill("2");
  await page.locator("#quick-team").press("Enter");
  await expect(page.locator("#studio-playback")).not.toBeVisible();
  await expect(page.locator(".trace-token, [data-trace]")).toHaveCount(0);
});

// Measure native pointer input to the frame after the updated DOM could paint.
// Controller round trips and fixture creation are deliberately outside samples.
test("Studio pointer-to-paint: slider, shared pool telemetry and card drag stay under 100ms p95", async ({ page }) => {
  await loadModel(page);
  const title = page.locator('[data-id="ap-standard"] .card__title');
  const targetSelector='[data-id="ap-standard"] .card__title';
  const board=page.locator("#board");
  const unobscured = (fullStroke:number) => page.evaluate(({selector,fullStroke})=>{
    const node=document.querySelector(selector)!, board=document.getElementById("board")!;
    const t=node.getBoundingClientRect(), b=board.getBoundingClientRect();
    const x=t.x+t.width/2, y=t.y+t.height/2;
    return t.top>=b.top && t.bottom<=b.bottom && x>=b.left && x+fullStroke<=b.right &&
      [x,x+fullStroke/2,x+fullStroke].every(px=>node.contains(document.elementFromPoint(px,y)));
  },{selector:targetSelector,fullStroke});
  // First establish a usable ordinary pose. Only manual Zoom In can require
  // a compensating pan; neither preparation step is part of timing.
  await expect.poll(()=>unobscured(0)).toBe(true);
  const beforeZoom=await board.getAttribute("data-zoom");
  const seconds = await zoomToControls(page);
  const slider = page.locator("#inline-slider-ap-standard");
  await expect(board).toHaveAttribute("data-zoom","detail");
  if(!await unobscured(29)){
    expect(beforeZoom).not.toBe("detail");
    const pane=(await board.boundingBox())!, head=(await title.boundingBox())!;
    const x=pane.x+pane.width/2,y=pane.y+pane.height/2;
    const dx=Math.max(-pane.width/3,Math.min(pane.width/3,x-(head.x+head.width/2)));
    const dy=Math.max(-pane.height/3,Math.min(pane.height/3,y-(head.y+head.height/2)));
    await page.mouse.move(x,y);
    await page.mouse.down({button:"middle"});
    await page.mouse.move(x+dx,y+dy);
    await page.mouse.up({button:"middle"});
  }
  await expect.poll(()=>unobscured(29)).toBe(true);
  console.log("Studio untimed camera setup",await board.evaluate(el=>({
    band:el.dataset.zoom,transform:getComputedStyle(el.querySelector(".react-flow__viewport")!).transform,
  })));
  const observed = async (kind: "slider" | "drag", x: number, y: number) => {
    await page.evaluate((kind) => {
      const node = document.querySelector('[data-id="ap-standard"] .card__title')!;
      const gauge = document.querySelector("#health-ap-standard strong")!;
      const oldX = node.getBoundingClientRect().x;
      const owner=node.closest<HTMLElement>(".react-flow__node")!;
      const viewport=node.closest<HTMLElement>(".react-flow__viewport")!;
      const oldNodeTransform=owner.style.transform, oldViewportTransform=viewport.style.transform;
      const oldLoad = gauge.textContent;
      const root = document.documentElement as HTMLElement & { studioMark?: Promise<number> };
      root.studioMark = new Promise((resolve) => {
        window.addEventListener(kind === "slider" ? "input" : "pointermove", () => {
          const start = performance.now();
          const check = () => {
            if(kind==="drag" && viewport.style.transform!==oldViewportTransform){resolve(-1);return;}
            const fresh = kind === "slider"
              ? gauge.textContent !== oldLoad && document.querySelector("#studio-hud .hud-pool")!.textContent!.includes(gauge.textContent!)
              : owner.style.transform!==oldNodeTransform && Math.abs(node.getBoundingClientRect().x - oldX) > 0.5;
            if (fresh) requestAnimationFrame(() => resolve(performance.now() - start));
            else if (performance.now() - start > 500) resolve(-1);
            else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        }, { capture: true, once: true });
      });
    }, kind);
    await page.mouse.move(x, y);
    const elapsed = await page.evaluate(() => {
      const mark = (document.documentElement as HTMLElement & { studioMark?: Promise<number> }).studioMark!;
      return Promise.race([mark, new Promise<number>((resolve) => setTimeout(() => resolve(-1), 1000))]);
    });
    expect(elapsed, kind + " did not produce the expected visible update").toBeGreaterThan(0);
    return elapsed;
  };
  const edit: number[] = [];
  const drag: number[] = [];
  const rail = (await slider.boundingBox())!;
  await page.mouse.move(rail.x + rail.width / 2, rail.y + rail.height / 2);
  await page.mouse.down();
  for (let n = 0; n < 24; n++) {
    const fraction = n < 12 ? 0.48 - n * 0.024 : 0.24 + (n - 12) * 0.032;
    edit.push(await observed("slider", rail.x + rail.width * fraction, rail.y + rail.height / 2));
  }
  await page.mouse.up();
  await expect(seconds).not.toHaveValue("60");
  await page.locator("#undo-edit").click();
  await expect(seconds).toHaveValue("60");
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  await expect.poll(()=>unobscured(29)).toBe(true);
  const head = (await title.boundingBox())!;
  const x = head.x + head.width / 2, y = head.y + head.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 5, y);
  for (let n = 0; n < 24; n++) {
    drag.push(await observed("drag", x + 5 + (n < 12 ? n + 1 : 23 - n) * 2, y));
  }
  await page.mouse.up();
  const p95 = (samples: number[]) => samples.sort((a, b) => a - b)[Math.ceil(samples.length * .95) - 1];
  console.log("Studio 24 samples each, p95 ms: edit=" + p95(edit).toFixed(1) + " drag=" + p95(drag).toFixed(1));
  expect(p95(edit)).toBeLessThan(100);
  expect(p95(drag)).toBeLessThan(100);
});
