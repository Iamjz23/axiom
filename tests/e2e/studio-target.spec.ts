import { expect, test, type Page } from "@playwright/test";

test.use({ viewport: { width: 1280, height: 799 } });

async function enter(page: Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!(await page.locator("#studio-injector").count())) await page.locator("#studio-target").click();
  await expect(page.locator("#studio-prompt")).toBeVisible();
}

test("Review a typed target before running local Deconstruct; accept only its frozen child", async ({ page }) => {
  const previews: unknown[] = [];
  page.on("request", (r) => { if (r.url().endsWith("/api/deconstruct")) previews.push(r.postDataJSON()); });
  await enter(page);
  await page.locator("#lens-client_pitch").click();
  await page.locator("#studio-prompt").fill("Accounting");
  await page.locator("#studio-prompt").press("Enter");
  await expect(page.locator("#target-provider")).toContainText("Offline fixture");
  await expect(page.locator("#deconstruct-topic")).toHaveValue("Accounting");
  const parent = await page.locator("#branch-select").inputValue();
  expect(previews).toEqual([]);
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-steps")).toContainText("Reviewer sign-off");
  expect(previews).toEqual([expect.objectContaining({
    args: { topic: "Accounting", mode: "workflow" }, source_spans: [], branch_id: parent, target_id: null,
  })]);
  await page.locator("#deconstruct-topic").fill("Receive order → Verify account → Authorize pickup");
  await expect(page.locator("#accept-deconstruct")).toHaveCount(0);
  await page.locator("#run-deconstruct").click();
  await expect(page.locator("#deconstruct-steps")).toContainText("Authorize pickup");
  await expect(page.locator("#branch-select option")).toHaveCount(1);
  await page.locator("#accept-deconstruct").click();
  await expect(page.locator("#action-panel")).not.toBeVisible();
  await expect(page.locator("#branch-select")).not.toHaveValue(parent);
  await expect(page.locator("#studio-playback")).toHaveAttribute("data-mode", "tour");
  await expect(page.locator("#studio-hud")).toContainText("Unknown");
  await expect(page.locator("#quick-price")).toHaveValue("");
  const id = await page.locator("#branch-select").inputValue();
  const graph = async (branch: string) => (await (await page.request.get("/api/branches/" + branch)).json()).graph;
  const original = await graph(parent);
  expect(original.nodes).toHaveLength(3);
  expect(original.edges).toEqual([]);
  const child = await graph(id);
  const steps = child.nodes.filter((n: { data: { family: string } }) => n.data.family === "process");
  expect(steps.map((n: { data: { title: string } }) => n.data.title)).toEqual(["Receive order", "Verify account", "Authorize pickup"]);
  for (const { data } of steps) expect(data.activeSeconds).toBeNull();
  await page.reload();
  await expect(page.locator("#branch-select")).toHaveValue(id);
  await expect(page.getByRole("article", { name: /Authorize pickup/ })).toBeVisible();
});

test("No automatic target send to live mode, no generation when the provider cannot be verified", async ({ page }) => {
  let sent = 0;
  await page.route("**/api/deconstruct", (route) => { sent++; return route.abort(); });
  let valid = true;
  await page.route("**/api/usage", (route) => route.fulfill({ json: valid
    ? { provider: "live", provider_label: "opencode:example", provider_host: "example.invalid", provider_guard: "f".repeat(64) }
    : { provider: "live", provider_label: "unknown" } }));
  await enter(page);
  await page.locator("#studio-prompt").fill("Dental clinic");
  await page.locator("#studio-deconstruct").click();
  await expect(page.locator("#target-provider")).toContainText("example.invalid");
  await expect(page.locator("#run-deconstruct")).toHaveText("Send to live provider");
  await page.keyboard.press("Escape");
  await expect(page.locator("#action-panel")).not.toBeVisible();
  valid = false;
  await page.locator("#studio-target").click();
  await page.locator("#studio-prompt").fill("Sales analyst");
  await page.locator("#studio-deconstruct").click();
  await expect(page.locator("#action-error")).toContainText("Could not verify");
  await expect(page.locator("#run-deconstruct")).toBeDisabled();
  expect(sent).toBe(0);
});

test("A refused new project never sends a target against the older case", async ({ page }) => {
  await enter(page);
  await page.locator("#template-service").click();
  await expect(page.locator("#studio-injector")).toHaveCount(0);
  await expect(page.locator("#studio-playback")).toHaveAttribute("data-mode", "tour");
  await page.locator("#playback-close").click();
  await expect(page.locator("#studio-hud")).toBeVisible();
  await page.locator("#studio-hud .hud-flow button").first().click();
  await page.locator("#buyer-impact summary").click();
  await expect(page.locator("#buyer-impact")).toContainText("1 person");
  await expect(page.locator("#buyer-impact")).toContainText("14,208 s");
  await page.locator("#close-results").click();
  const original = await page.locator("#branch-select").inputValue();
  await page.route("**/api/blueprints", (route) => route.request().method() === "POST"
    ? route.fulfill({ status: 409, json: { message: "Refused" } }) : route.continue());
  await page.locator("#studio-target").click();
  await page.locator("#studio-prompt").fill("New target");
  await page.locator("#studio-deconstruct").click();
  await expect(page.locator("#studio-injector [role=alert]")).toBeVisible();
  await expect(page.locator("#branch-select")).toHaveValue(original);
  await expect(page.locator("#action-panel")).toHaveCount(0);
});
