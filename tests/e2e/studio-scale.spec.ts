import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

// Production browser, native events and real saves. Synthetic case order is
// the input to this independent oracle, never copied from the solver's output.
test.use({ viewport: { width: 1280, height: 799 } });

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (p: number) => sorted.length ? +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2) : null;
  return { n: sorted.length, p50: at(.5), p95: at(.95), max: at(1) };
}

async function scenario(page: Page, n: number) {
  const raw = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  const cards = Object.fromEntries(raw.graph.nodes.map((node: any) => [node.id, node.data]));
  cards["ap-demand"].requestedUnits = n;
  cards["ap-clerk"].availableSeconds = n * 120;
  cards["ap-reviewer"].availableSeconds = n * 114;
  Object.assign(cards["ap-split"], { standardCases: n * 4 / 5, exceptionCases: n / 5 });
  const created = await page.request.post("/api/studio/import", { data: raw });
  expect(created.ok(), await created.text()).toBeTruthy();
  const { branch_id } = await created.json();
  const path = "/api/branches/" + branch_id;
  // This is a synthetic, explicitly assumed ordered scenario, not an
  // observation or a private CSV. Exercise the full ordered-list path.
  Object.assign(cards["ap-split"], {
    order: "observed", provenance: { observedCases: "assumed" },
    observedCases: Array.from({ length: n }, (_, i) =>
      ({ id: "synthetic-" + i, route: i < n * 4 / 5 ? "standard" : "exception" })),
  });
  const put = await page.request.put(path, { data: { base_rev: 0, graph: raw.graph } });
  expect(put.ok(), await put.text()).toBeTruthy();
  expect((await put.json()).ground_truth_branch_id).toBeUndefined();
  return { branch_id, path };
}

type Mark = { duration: number; updates: number; stale: number; worst: number; load: string; served: string; value: number; viewport: string | null };
const dragStroke = 5 + 24 * 1.5;

async function titleView(title: Locator) {
  return title.evaluate((node, stroke) => {
    const rect = node.getBoundingClientRect();
    const board = node.closest("#board")!;
    const viewport = board.querySelector<HTMLElement>(".react-flow__viewport")!;
    const bounds = board.getBoundingClientRect();
    const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
    return { x, y, hit: node.contains(document.elementFromPoint(x, y)),
      strokeFits: y > bounds.top && y < Math.min(bounds.bottom, innerHeight) &&
        x > bounds.left && x + stroke < Math.min(bounds.right, innerWidth),
      viewport: viewport.style.transform, scale: new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a,
      node: node.closest<HTMLElement>(".react-flow__node")!.style.transform };
  }, dragStroke);
}

async function revealZoomedTitle(page: Page) {
  const pan = await page.locator("#board").evaluate(board => {
    const rect = board.getBoundingClientRect();
    const dy = 64;
    const isPane = (x: number, y: number) =>
      document.elementFromPoint(x, y)?.matches(".react-flow__pane");
    for (const row of [.55, .65, .45, .75]) {
      for (const column of [.08, .15, .30, .45, .60, .75, .90]) {
        const x = rect.x + rect.width * column, y = rect.y + rect.height * row;
        if (isPane(x, y) && isPane(x, y + dy)) return { x, y, dy };
      }
    }
    return null;
  });
  expect(pan, "empty native canvas pan path").not.toBeNull();
  const { x, y, dy } = pan!;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 8 });
  await page.mouse.up();
}
type Instrumented = HTMLElement & { sample?: Promise<Mark> };

async function sample(page: Page, n: number, kind: "drag" | "edit", x: number, y: number) {
  await page.evaluate(({ kind, n }) => {
    const node = document.querySelector('[data-id="ap-standard"] .card__title')!;
    const previousX = node.getBoundingClientRect().x;
    const root = document.documentElement as Instrumented;
    root.sample = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("No correct frame for " + kind)), 3000);
      window.addEventListener(kind === "edit" ? "input" : "pointermove", () => {
        const start = performance.now();
        const slider = document.querySelector<HTMLInputElement>("#inline-slider-ap-standard")!;
        const value = slider.valueAsNumber;
        const seconds = n * 114;
        const standard = Math.min(n * 4 / 5, Math.floor(seconds / value));
        const exception = Math.min(n / 5, Math.floor((seconds - standard * value) / 360));
        const served = (standard + exception).toLocaleString("en-CA") + " of " + n.toLocaleString("en-CA") + " served";
        const need = n * 4 / 5 * value + n / 5 * 360;
        const load = (Math.floor((need * 10000 + seconds / 2) / seconds) / 100) + "%";
        let updates = 0, stale = 0, last = start, worst = 0;
        const observer = new MutationObserver(changes => { updates += changes.length; });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
        const correct = () =>
          document.querySelector("#health-ap-standard strong")?.textContent === load &&
          document.querySelector("#studio-hud .hud-pool .hud-line strong")?.textContent === load &&
          document.querySelector("#studio-hud .hud-flow strong")?.textContent === served &&
          (kind === "edit" || Math.abs(node.getBoundingClientRect().x - previousX) > .5);
        const frame = () => {
          const now = performance.now();
          worst = Math.max(worst, now - last);
          last = now;
          if (!correct()) {
            if (performance.now() - start > 1800) {
              observer.disconnect();
              clearTimeout(timeout);
              reject(new Error("Expected " + load + " and " + served + " at " + value +
                "; saw " + document.querySelector("#health-ap-standard strong")?.textContent + " / " +
                document.querySelector("#studio-hud .hud-pool .hud-line strong")?.textContent + " / " +
                document.querySelector("#studio-hud .hud-flow strong")?.textContent));
            } else requestAnimationFrame(frame);
            return;
          }
          requestAnimationFrame(() => {
            const now = performance.now();
            if (!correct()) stale++;
            observer.disconnect();
            clearTimeout(timeout);
            const viewport = kind === "drag"
              ? document.querySelector<HTMLElement>("#board .react-flow__viewport")!.style.transform : null;
            resolve({ duration: now - start, updates, stale, worst: Math.max(worst, now - last), load, served, value, viewport });
          });
        };
        requestAnimationFrame(frame);
      }, { capture: true, once: true });
    });
  }, { n, kind });
  await page.mouse.move(x, y);
  return page.evaluate(() => (document.documentElement as Instrumented).sample!);
}

async function timings(page: Page) {
  const entries = await page.evaluate(() => {
    const data = performance.getEntriesByType("measure").filter(e => e.name.startsWith("axiom:"));
    const groups: Record<string, number[]> = {};
    for (const e of data) (groups[e.name.slice(6)] ??= []).push(e.duration);
    for (const name of Object.keys(groups)) performance.clearMeasures("axiom:" + name);
    return groups;
  });
  return Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, summary(v)]));
}

for (const n of [10, 400, 1000, 10000]) {
  test("E06 ordered scale " + n + " cases: current paints, drag, save, reload, export", async ({ page }) => {
    test.setTimeout(120000);
    const { branch_id, path } = await scenario(page, n);
    const writes: string[] = [];
    page.on("request", r => { if (r.method() !== "GET") writes.push(new URL(r.url()).pathname); });
    await page.addInitScript(() => { performance.mark("axiom:profile"); });
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    };
    const open = async (cold: boolean) => {
      if (cold) await page.goto("/"); else await page.reload();
      await expect(page.locator("#branch-select")).toHaveValue(branch_id);
      await expect(page.locator("#studio-hud")).toContainText("105.26%");
      return +(await page.evaluate(() => performance.now())).toFixed(1);
    };
    const title = page.locator('[data-id="ap-standard"] .card__title');
    const coldMs = await open(true);
    await expect.poll(async () => (await titleView(title)).hit, { message: "cold fit exposes the same title" }).toBe(true);
    const warmMs = await open(false);
    await expect.poll(async () => (await titleView(title)).hit, { message: "warm fit exposes the same title" }).toBe(true);
    const slider = page.locator("#inline-slider-ap-standard");
    let zoomClicks = 0;
    for (; zoomClicks < 3 && !(await slider.isVisible()); zoomClicks++)
      await page.locator(".react-flow__controls-zoomin").click();
    await expect(slider).toBeVisible();
    await expect(page.locator("#save-state")).toHaveText("Saved");
    await timings(page);
    const retainedBytes = [await heap()];
    const marks: { edit: Mark[]; drag: Mark[] } = { edit: [], drag: [] };
    const saveMs: number[] = [];
    const commit = async () => {
      const start = Date.now();
      const saved = page.waitForResponse(r => r.request().method() === "PUT" && new URL(r.url()).pathname === path, { timeout: 9000 });
      await page.mouse.up();
      expect((await saved).ok()).toBeTruthy();
      await expect(page.locator("#save-state")).toHaveText("Saved");
      saveMs.push(Date.now() - start);
    };
    const rail = (await slider.boundingBox())!;
    writes.length = 0;
    // Repeated pointer transactions expose retained heap and any queue growth.
    for (let pass = 0; pass < 3; pass++) {
      await page.mouse.move(rail.x + rail.width * .50, rail.y + rail.height / 2);
      await page.mouse.down();
      for (let i = 0; i < 8; i++) {
        const fraction = .46 - i * .035 + pass * .014;
        marks.edit.push(await sample(page, n, "edit", rail.x + rail.width * fraction, rail.y + rail.height / 2));
      }
      expect(writes).toEqual(Array(pass).fill(path));
      await commit();
      retainedBytes.push(await heap());
    }
    const editCosts = await timings(page);
    // Deliberate zoom can put the original title under the Studio dock even
    // while it has a nonempty DOM box. Restore the hit with one ordinary pan
    // before starting any measured gesture, without changing scale or cards.
    const afterEdits = await titleView(title);
    if (!afterEdits.hit) {
      expect(zoomClicks, "only a deliberate zoom may require a setup pan").toBeGreaterThan(0);
      await revealZoomedTitle(page);
    }
    const dragStart = await titleView(title);
    expect(dragStart.hit, "pointer down reaches the ap-standard title itself").toBe(true);
    expect(dragStart.strokeFits, "the full original stroke is on the board").toBe(true);
    expect(dragStart.scale).toBe(afterEdits.scale);
    expect(dragStart.node).toBe(afterEdits.node);
    if (!afterEdits.hit) expect(dragStart.viewport).not.toBe(afterEdits.viewport);
    const { x, y } = dragStart;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 5, y);
    for (let i = 0; i < 24; i++)
      marks.drag.push(await sample(page, n, "drag", x + 5 + (i + 1) * 1.5, y));
    const dragEnd = await titleView(title);
    expect(marks.drag).toHaveLength(24);
    expect(marks.edit).toHaveLength(24);
    expect(marks.drag.map(mark => mark.viewport)).toEqual(Array(24).fill(dragStart.viewport));
    expect(dragEnd.viewport).toBe(dragStart.viewport);
    expect(dragEnd.node).not.toBe(dragStart.node);
    expect(dragEnd.x - dragStart.x).toBeCloseTo(dragStroke - 5, 2);
    expect(writes).toEqual(Array(3).fill(path));
    await commit();
    expect(writes).toEqual(Array(4).fill(path));
    const dragCosts = await timings(page);
    const last = marks.edit.at(-1)!;
    await page.reload();
    await expect(page.locator("#studio-hud .hud-pool .hud-line strong")).toHaveText(last.load);
    await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText(last.served);
    const persisted = await (await page.request.get(path)).json();
    expect(persisted.rev).toBe(5);
    expect(persisted.graph.nodes.find((node: any) => node.id === "ap-standard").position.x).toBeGreaterThan(910);
    expect(persisted.graph.nodes.find((node: any) => node.id === "ap-standard").data.activeSeconds).toBe(last.value);
    await page.locator("#open-export").press("Enter", { timeout: 7000 });
    const start = Date.now();
    const download = page.waitForEvent("download", {timeout: 12000});
    await page.locator("#walk-bundle").press("Enter");
    const bundle = await download;
    expect(bundle.suggestedFilename()).toBe("axiom-walk-in.zip");
    expect(await bundle.failure()).toBeNull();
    const exportMs = Date.now() - start;
    const totals = (m: Mark[]) => ({
      paint: summary(m.map(x => x.duration)), updates: summary(m.map(x => x.updates)),
      worstFrame: summary(m.map(x => x.worst)), stale: m.reduce((sum, x) => sum + x.stale, 0),
    });
    const edit = totals(marks.edit), drag = totals(marks.drag);
    console.log("E06 " + JSON.stringify({ n, coldMs, warmMs, edit, drag, retainedBytes,
      editCosts, dragCosts, save: summary(saveMs), exportMs,
      gesture: { zoomClicks, panNeeded: !afterEdits.hit, viewport: dragStart.viewport,
        start: dragStart.node, end: dragEnd.node, stroke: dragStroke } }));
    expect(edit.stale + drag.stale).toBe(0);
    expect(editCosts.semantic?.n).toBeGreaterThan(0);
    expect(editCosts.solve?.n).toBeGreaterThan(0);
    expect(edit.paint.p95).toBeLessThan(100);
    expect(drag.paint.p95).toBeLessThan(100);
  });
}

test("E06 busy, cancelled and unavailable workers never publish a stale limit or block editing", async ({ page }) => {
  const { branch_id, path } = await scenario(page, 1000);
  const original = await (await page.request.get(path)).text();
  let unblock!: () => void;
  const pause = new Promise<void>(resolve => { unblock = resolve; });
  let starts = 0;
  await page.route("**/studioJob.worker-*.js", async route => {
    const job = ++starts;
    if (job === 1) {
      await pause;
      return route.continue();
    }
    if (job === 2) return route.abort("failed");
    return route.continue();
  });
  // Observe native worker creation, message and termination. Do not replace
  // the submitted work or synthesize a reply.
  await page.addInitScript(() => {
    let active = 0;
    window.Worker = class extends Worker {
      closed = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        const start = performance.now();
        performance.mark("workers:active:" + ++active);
        this.addEventListener("message", () => {
          performance.measure("worker:completed", { start });
        }, { once: true });
      }
      terminate() {
        if (!this.closed) {
          this.closed = true;
          performance.mark("workers:active:" + --active);
        }
        super.terminate();
      }
    };
  });
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await page.locator("#synthesize-ap-exception").press("Enter");
  const run = page.locator("#test-breakpoints"), report = page.locator("#breakpoint-report");
  await run.press("Enter");
  try {
    await expect.poll(() => starts).toBe(1);
    await expect(report).toContainText("Replaying changes");
    await page.locator("#solve-target").fill("999");
    await expect(report).toHaveCount(0);
  } finally {
    unblock();
  }
  await run.press("Enter");
  await expect(report).toContainText("Limits unavailable");
  await expect(report.locator("table")).toHaveCount(0);
  await run.press("Enter"); // close the failed evaluation
  await page.locator("#solve-target").fill("1000");
  await run.press("Enter");
  await expect(report).toContainText("Not payment approval", { timeout: 18000 });
  expect(starts).toBe(3);
  const stats = await page.evaluate(() => ({
    active: performance.getEntriesByType("mark").filter(x => x.name.startsWith("workers:active:"))
      .map(x => Number(x.name.split(":").at(-1))),
    waitMs: performance.getEntriesByName("worker:completed").map(e => +e.duration.toFixed(1)),
  }));
  console.log("E06-worker " + JSON.stringify(stats));
  expect(stats.active).toEqual([1, 0, 1, 0, 1, 0]);
  expect(stats.waitMs).toHaveLength(1);
  await page.locator("#synthesis-close").press("Enter");
  await expect(page.locator("#studio-synthesis")).toHaveCount(0);
  expect(await (await page.request.get(path)).text()).toBe(original);
  const input = page.locator("#inline-value-ap-standard");
  for (let i = 0; i < 3 && !(await input.isVisible()); i++)
    await page.locator(".react-flow__controls-zoomin").click();
  await input.fill("30");
  await input.press("Enter");
  await expect(page.locator("#health-ap-standard strong")).toHaveText("84.21%");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  expect((await (await page.request.get(path)).json()).rev).toBe(2);
});
