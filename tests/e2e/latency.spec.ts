import { expect, test } from "@playwright/test";

function graph40() {
  const nodes: Array<Record<string, unknown>> = [
    {
      id: "demand",
      type: "card",
      position: { x: 40, y: 40 },
      data: {
        family: "demand",
        title: "Forty-order week",
        requestedUnits: 6,
        unitPriceCents: 4800,
        promisedDays: 2,
        buyerMaxDays: 5,
        actor: "Buyer",
      },
    },
    {
      id: "pool",
      type: "card",
      position: { x: 40, y: 200 },
      data: {
        family: "constraint",
        title: "Operator time",
        resourceId: "operator",
        availableSeconds: 6000,
      },
    },
  ];
  const edges: Array<Record<string, unknown>> = [];
  let previous = "demand";
  for (let index = 1; index <= 37; index += 1) {
    const id = `step-${index}`;
    nodes.push({
      id,
      type: "card",
      position: { x: 120 + ((index - 1) % 7) * 210, y: 260 + Math.floor((index - 1) / 7) * 150 },
      data: {
        family: "process",
        title: `Step ${index}`,
        resourceId: "operator",
        batchSize: 1,
        activeSeconds: 20,
        setupSeconds: 0,
        rateCentsPerHour: 0,
        reworkBps: 0,
        unitCents: 0,
        repeatCents: 0,
        setupCents: 0,
      },
    });
    edges.push({
      id: `flow-${previous}-${id}`,
      source: previous,
      target: id,
      sourceHandle: "volume_out",
      targetHandle: "volume_in",
      relation: "flows_to",
    });
    previous = id;
  }
  nodes.push({
    id: "score",
    type: "card",
    position: { x: 1400, y: 40 },
    data: { family: "economics", title: "Contribution", currency: "CAD", perspective: "shop", fixedWeeklyCents: 0 },
  });
  edges.push({
    id: `flow-${previous}-score`,
    source: previous,
    target: "score",
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  });
  edges.push({
    id: "pool-step-1",
    source: "pool",
    target: "step-1",
    sourceHandle: "resource_out",
    targetHandle: "resource_in",
    relation: "uses_resource",
  });
  return { schema_version: 1, nodes, edges };
}

/**
 * T18: the visible path, not the Node benchmark. 100 marked edits on a
 * 40-node board where six orders fit and nine are blocked; each sample waits
 * for the rendered requested load to change, then asserts p95 below 50 ms.
 */
test("a 40-node board keeps the visible result under 50 ms at p95", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const created = await page.request.post("/api/blueprints", {
    data: { title: "Forty nodes", mode: "business", graph: graph40() },
  });
  expect(created.ok()).toBeTruthy();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(40);
  await expect(page.locator("#requested-load")).toContainText("74 of 100 min");

  // The economics Inspector runs the break-even scan and the capacity key on
  // every store change; keep it mounted so the visible path includes them.
  await page.locator('.react-flow__node[data-id="score"]').click();
  await expect(page.getByTestId("inspector-body")).toBeVisible();

  const samples = await page.evaluate(async () => {
    const slider = document.querySelector("#orders-slider") as HTMLInputElement | null;
    const load = document.querySelector("#requested-load");
    if (!slider || !load) return [];
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    if (!setter) return [];
    const marks: number[] = [];
    for (let index = 0; index < 110; index += 1) {
      const value = String(index % 2 === 0 ? 9 : 6);
      const before = load.textContent;
      const start = performance.now();
      setter.call(slider, value);
      slider.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise<void>((resolve, reject) => {
        let frames = 0;
        const check = () => {
          if (load.textContent !== before) {
            resolve();
            return;
          }
          frames += 1;
          if (frames > 30) {
            reject(new Error("the rendered result did not change"));
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      });
      if (index >= 10) marks.push(performance.now() - start);
    }
    return marks;
  });

  expect(samples.length).toBe(100);
  const ordered = [...samples].sort((left, right) => left - right);
  const percentile = (p: number) => ordered[Math.ceil(p * ordered.length) - 1];
  const p50 = percentile(0.5);
  const p95 = percentile(0.95);
  console.log(
    `40-node visible input-to-result: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, n=${ordered.length}`,
  );
  expect(p95).toBeLessThan(50);
});
