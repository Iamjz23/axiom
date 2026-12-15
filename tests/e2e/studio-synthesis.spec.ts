import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

test.use({ viewport: { width: 1280, height: 799 } });

async function open(page: Page) {
  const data = JSON.parse(await readFile("fixtures/studio/ap.axiom.json", "utf8"));
  const created = await page.request.post("/api/studio/import", { data });
  expect(created.ok()).toBe(true);
  const { branch_id, rev } = await created.json();
  await page.goto("/");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("105.26%");
  const read = async () => (await page.request.get("/api/branches/" + branch_id)).text();
  return { branch_id, rev, read };
}

async function capture(page: Page, name: string) {
  if (process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({
    path: join(process.env.AXIOM_STUDIO_SCREENS, name + ".png"), animations: "disabled",
  });
}

test("Synthesize: compare on the board, adjust inputs, warn on no system lift, cancel without writes", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { read } = await open(page);
  const before = await read();
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET" && r.url().includes("/api/")) writes.push(r.url());
  });
  const opener = page.locator("#synthesize-ap-intake");
  await opener.press("Enter");
  const rail = page.locator("#studio-synthesis");
  await expect(rail).toContainText("LOCAL SPEEDUP · 0 SYSTEM LIFT");
  await expect(page.locator("[data-ghost-kind]")).toHaveCount(3);
  await expect(page.locator("[data-ghost-old] .card__title")).toHaveCSS("text-decoration-line", "line-through");
  await expect(page.locator("#open-export")).toBeDisabled();
  await expect(page.locator("#mode-proof")).toBeDisabled();
  await expect(page.locator("#undo-edit")).toBeDisabled();
  await expect(page.locator(".hud-trace")).toBeDisabled();
  await expect(page.locator("[data-probe-node]")).toHaveCount(0);
  await page.locator("#synthesis-adjust").press("Enter");
  await expect(page.locator("#ghost-active_seconds")).toBeVisible();
  await page.locator("#ghost-active_seconds").fill("0");
  await expect(page.locator("#synthesis-apply")).toBeDisabled();
  await page.locator("#ghost-active_seconds").fill("35");
  await expect(page.locator('[data-ghost-kind="standardize"]')).toContainText("60 → 35");
  await page.keyboard.press("Escape");
  await expect(rail).not.toBeVisible();
  await expect(opener).toBeFocused();
  expect(writes).toEqual([]);
  expect(await read()).toEqual(before);
});

test("Synthesize: pending verification tax is not a gain, and net-negative automation cannot apply", async ({ page }) => {
  await open(page);
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="assist"]').click();
  await expect(page.locator("#studio-synthesis")).toContainText(/tax unknown/i);
  await expect(page.locator("#studio-synthesis")).toContainText("UNPROVEN");
  await expect(page.locator("[data-ghost-verification]")).toBeVisible();
  await expect(page.locator(".edge-proposal").first()).toBeAttached();
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-auto_pass_bps").fill("0");
  await page.locator("#ghost-review_seconds").fill("180");
  await expect(page.locator("#studio-synthesis")).toContainText("NO LOCAL OR SYSTEM LIFT");
  await page.locator("#ghost-review_seconds").fill("90");
  await page.locator("#ghost-auto_pass_bps").fill("75");
  for (const [key, value] of Object.entries({
    escape_bps: "10", escaped_error_cents: "100", gross_savings_cents: "1",
    review_rate_cents_per_hour: "34.50", automation_fee_cents: "0.50",
  })) await page.locator("#ghost-" + key).fill(value);
  await expect(page.locator("#studio-synthesis")).toContainText("NET NEGATIVE AUTOMATION");
  await expect(page.locator("#synthesis-apply")).toBeDisabled();
  await capture(page, "synthesis-tax");
  await page.locator("#synthesis-close").click();
  await expect(page.locator("#branch-select option")).toHaveCount(1);
});

test("Synthesize: apply only the selected ghost to an atomic child and retain its fallback owner", async ({ page }) => {
  const { branch_id, rev, read } = await open(page);
  const before = await read();
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="prefill"]').click();
  await expect(page.locator('[data-ghost-kind="prefill"]')).toContainText("9 → 10");
  await expect(page.locator("[data-ghost-verification]")).toHaveCount(1);
  await expect(page.locator("#constraint-chain")).toBeVisible();
  await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText("10 of 10 served");
  await expect(page.locator("#studio-hud .hud-flow .hud-caption")).toHaveText("0 held");
  const bounds = await page.locator("#studio-hud").boundingBox();
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(799);
  await expect.poll(() => page.locator("#board").evaluate((board) => {
    const area = board.getBoundingClientRect();
    return Array.from(board.querySelectorAll("[data-ghost-kind],[data-ghost-verification],[data-ghost-old]"))
      .every((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.left >= area.left && rect.right <= area.right &&
          rect.top >= area.top && rect.bottom <= area.bottom;
      });
  })).toBe(true);
  await capture(page, "synthesis-overlay");
  await page.locator("#solve-target").fill("10");
  await page.locator("#solve-run").click();
  await expect(page.locator("#solve-result")).toHaveAttribute("data-solve-state", /^(met|already)$/);
  await expect(page.locator("#solve-result")).toContainText("10");
  await expect(page.locator('[data-ghost-kind="prefill"]')).toContainText("360 → 252");
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-fallback_owner").fill("AP lead");
  const fork = page.waitForRequest((r) => r.url().includes("/api/branches/" + branch_id + "/fork"));
  await page.locator("#synthesis-apply").click();
  const body = (await fork).postDataJSON();
  expect(body.base_rev).toBe(rev);
  expect(body.synthesis.kind).toBe("prefill");
  expect(body.synthesis.fallback_owner).toBe("AP lead");
  await expect(page.locator("#branch-select")).toHaveValue(body.child_id);
  await expect(page.locator("#studio-synthesis")).toHaveCount(0);
  await expect(page.locator("#studio-hud")).toContainText("UNPROVEN");
  await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText("10 of 10 served");
  await expect(page.locator("#studio-hud .hud-flow .hud-caption")).toHaveText("0 held");
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(body.child_id);
  await expect(page.locator("#studio-hud .hud-flow strong")).toHaveText("10 of 10 served");
  await expect(page.locator("#studio-hud .hud-flow .hud-caption")).toHaveText("0 held");
  const child = await (await page.request.get("/api/branches/" + body.child_id)).json();
  const receipt = await (await page.request.get("/api/branches/" + body.child_id + "/synthesis?base_rev=" + child.rev)).json();
  expect(receipt.synthesis.fallback_owner).toBe("AP lead");
  expect(receipt.parent_id).toBe(branch_id);
  expect(await read()).toBe(before);

});


test("Synthesize: one action returns to a saved parent and cannot navigate from an equal sibling",async({page})=>{
  const {branch_id,rev,read}=await open(page);
  const before=await read();
  await page.locator("#synthesize-ap-exception").click();
  const fork=page.waitForRequest(r=>r.url().endsWith("/api/branches/"+branch_id+"/fork"));
  await page.locator("#synthesis-apply").click();
  const body=(await fork).postDataJSON();
  await expect(page.locator("#branch-select")).toHaveValue(body.child_id);
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(body.child_id);
  const child=await (await page.request.get("/api/branches/"+body.child_id)).json();
  const mutations:string[]=[];
  page.on("request",request=>{
    if(request.url().includes("/api/branches/") && ["PUT","POST","DELETE"].includes(request.method()))
      mutations.push(request.method());
  });
  const back=page.locator("#studio-return-parent");
  await expect(back).toHaveAccessibleName("Return to parent");
  await back.press("Enter");
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  await expect(back).toHaveCount(0);
  expect(await read()).toBe(before);
  expect(await (await page.request.get("/api/branches/"+body.child_id)).json()).toEqual(child);
  expect(mutations).toEqual([]);
  const sibling="br_"+crypto.randomUUID().slice(0,12);
  const equal=await page.request.post("/api/branches/"+branch_id+"/fork",{data:{
    base_rev:rev,child_id:sibling,name:"Same values, different branch",graph:child.graph,
  }});
  expect(equal.status()).toBe(201);
  await page.reload();
  await page.locator("#branch-select").selectOption(body.child_id);
  await expect(back).toBeEnabled();
  const queued=await back.evaluateHandle(el=>{
    const props=Object.keys(el).find(k=>k.startsWith("__reactProps$"));
    const click=props && (el as unknown as Record<string,{onClick?:()=>void}>)[props]?.onClick;
    if(typeof click!=="function")throw Error("Expected rendered return action");
    return click;
  });
  await page.locator("#branch-select").selectOption(sibling);
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  await expect(back).toHaveCount(0);
  await queued.evaluate(click=>click());
  await expect(page.locator("#branch-select")).toHaveValue(sibling);
  expect(await read()).toBe(before);
  expect(mutations).toEqual([]);
  await page.locator("#branch-select").selectOption(body.child_id);
  await expect(back).toBeEnabled();
  const fromSaved=await back.evaluateHandle(el=>{
    const props=Object.keys(el).find(k=>k.startsWith("__reactProps$"));
    const click=props && (el as unknown as Record<string,{onClick?:()=>void}>)[props]?.onClick;
    if(typeof click!=="function")throw Error("Expected saved return action");
    return click;
  });
  let proceed!:()=>void;
  const pending=new Promise<void>(done=>{proceed=done;});
  await page.route("**/api/branches/"+body.child_id,async route=>{
    if(route.request().method()==="PUT")await pending;
    await route.continue();
  });
  try {
    const team=page.locator("#quick-team");
    await expect(team).toBeEditable();
    const started=page.waitForRequest(r=>r.method()==="PUT" && r.url().endsWith("/api/branches/"+body.child_id),{timeout:8000});
    await team.fill("2");
    await team.press("Enter");
    await started;
    await expect(back).toHaveCount(0);
    await fromSaved.evaluate(click=>click());
    await expect(page.locator("#branch-select")).toHaveValue(body.child_id);
    expect(await read()).toBe(before);
  } finally {proceed();}

});

test("Synthesize: a newer parent revision refuses Apply and leaves no partial branch", async ({ page }) => {
  const { branch_id, rev, read } = await open(page);
  await page.locator("#synthesize-ap-exception").click();
  const parent = JSON.parse(await read());
  parent.graph.nodes.find((n: { id: string }) => n.id === "ap-exception").data.activeSeconds = 390;
  const write = await page.request.put("/api/branches/" + branch_id, { data: { base_rev: rev, graph: parent.graph } });
  expect(write.ok()).toBeTruthy();
  const response = page.waitForResponse((r) => r.url().includes("/api/branches/" + branch_id + "/fork"));
  await page.locator("#synthesis-apply").click();
  expect((await response).status()).toBe(409);
  await expect(page.locator("#studio-synthesis [role=alert]")).toBeVisible();
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(branch_id);
  await expect(page.locator("#branch-select option")).toHaveCount(1);
  await expect(page.locator("#inline-value-ap-exception")).toHaveValue("390");
});

test("Synthesize: a fallback and two distinct surviving replays earn modeled trust only on the current revision", async ({ page }) => {
  await open(page);
  await page.locator("#synthesize-ap-exception").click();
  await page.locator('[data-ghost-kind="assist"]').click();
  await page.locator("#synthesis-adjust").click();
  await page.locator("#ghost-fallback_owner").fill("AP lead");
  await page.locator("#synthesis-apply").click();
  await expect(page.locator("#studio-synthesis")).toHaveCount(0);
  for (const [node, kind] of [["ap-clerk", "half_capacity"], ["ap-split", "shift_exception"]]) {
    await expect(page.locator("#studio-hud")).toContainText("UNPROVEN");
    await page.locator("#probe-node-" + node).click();
    const chip = page.locator('[data-fault-kind="' + kind + '"]');
    if (await chip.getAttribute("aria-pressed") !== "true") await chip.click();
    await page.locator("#probe-inject").click();
    const saving = page.waitForResponse((r) => r.url().endsWith("/probes") && r.request().method() === "POST");
    await page.locator("#probe-pin").click();
    expect((await saving).ok()).toBeTruthy();
    await page.locator("#probe-close").click();
  }
  await expect(page.locator("#studio-hud")).toContainText("BATTLE-TESTED");
  await page.reload();
  await expect(page.locator("#studio-hud")).toContainText("BATTLE-TESTED");
  const value = page.locator("#inline-value-ap-exception");
  for (let turn = 0; turn < 6 && !(await value.isVisible()); turn++) {
    await page.locator(".react-flow__controls-zoomin").click();
  }
  await expect(value).toBeVisible();
  await value.fill("190");
  await value.press("Enter");
  await expect(page.locator("#studio-hud")).toContainText("UNPROVEN");
  await expect(page.locator("#studio-header")).toContainText("rev 1");
  await expect(page.locator("#studio-hud")).toContainText("UNPROVEN");
});

test("Synthesize: retry after a lost success response uses the same request and never forks twice", async ({ page }) => {
  const { branch_id } = await open(page);
  await page.locator("#synthesize-ap-exception").click();
  const ids: string[] = [];
  await page.route("**/api/branches/" + branch_id + "/fork", async (route) => {
    ids.push(route.request().postDataJSON().child_id);
    if (ids.length > 1) return route.continue();
    const accepted = await route.fetch();
    expect(accepted.ok()).toBeTruthy();
    await route.abort("failed");
  });
  await page.locator("#synthesis-apply").click();
  await expect(page.locator("#studio-synthesis [role=alert]")).toBeVisible();
  await expect(page.locator('[data-ghost-kind="assist"]')).toBeDisabled();
  await page.locator("#synthesis-apply").click();
  await expect(page.locator("#branch-select")).toHaveValue(ids[0]);
  await expect(page.locator("#branch-select option")).toHaveCount(2);
  expect(ids).toEqual([ids[0], ids[0]]);
});
