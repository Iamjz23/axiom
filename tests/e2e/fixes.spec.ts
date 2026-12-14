import { visitProof } from "./proof";
import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Regression coverage for the P0 review fixes: visible result, precise volume,
 * prediction binding, unknown rendering, dialog keyboard, data-loss flush,
 * gate merge and route safety.
 */

test("the result and a precise volume control are visible at 1366x768", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openSeed(page);
  await expect(page.locator("#feasible-units")).toBeInViewport();
  const input = page.locator("#orders-input");
  await expect(input).toBeVisible();
  await input.fill("10");
  await input.press("Enter");
  await expect(page.locator("#requested-load")).toContainText("10 orders");
  await expect(page.locator("#feasible-units")).toHaveText("8 served");
  await expect(page.locator("#feasible-units")).toBeInViewport();
});

test("Predict freezes the question on the saved case, not on a fixture", async ({ page }) => {
  await openSeed(page);
  await expect(page.locator("#requested-load")).toContainText("6 orders");
  await page.locator("#predict-button").click();
  await expect(page.locator("#requested-load")).toHaveText("•••");
  await expect(page.locator("#predict-question")).toContainText("At 6 orders");
  await page.locator("#predict-serves").click();
  await expect(page.locator("#predict-result")).toContainText("Correct");
  // The reveal returns to the six this case actually asks for.
  await expect(page.locator("#requested-load")).toContainText("6 orders");
  await expect(page.locator("#feasible-units")).toHaveText("6 served");
});

test("an unknown input reads as unknown, not zero", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#new-seed-kind").selectOption("blank");
  await page.locator("#new-word").fill("logistics");
  await page.locator("#new-seed").click();
  await expect(page.locator(".topbar__title h1")).toContainText("logistics — one week");
  await expect(page.locator(".card").filter({ hasText: "Unnamed step" })).toContainText(
    "active time unknown",
  );
  await expect(page.locator(".card").filter({ hasText: "Unnamed step" })).not.toContainText(
    "0 min active",
  );
  await expect(page.locator("#pool-table")).toContainText("unknown");
  await expect(page.locator("#requested-load")).toContainText("0 units");
});

test("a drawer takes focus, traps it, closes on Escape and restores focus", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-drill").click();
  await expect(page.locator("#drill-panel")).toBeVisible();
  await expect(page.locator(".drawer-backdrop")).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        Boolean(document.activeElement?.closest('[role="dialog"]')) &&
        document.activeElement !== document.body,
    ),
  ).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("#drill-panel")).toHaveCount(0);
  await expect(page.locator("#open-drill")).toBeFocused();
});

test("New seed flushes a pending edit before creating the next project", async ({ page }) => {
  await openSeed(page);
  const branch = await page.locator("#branch-select").inputValue();
  await page.locator('[data-family="process"]').first().click();
  await page.locator("#field-active-minutes").fill("9");
  await expect(page.locator("#field-active-minutes")).toHaveValue("9");
  // No wait for the debounce: New seed must flush the pending write.
  await page.locator("#new-seed").click();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  const active = await page.evaluate(async (id) => {
    const response = await fetch(`/api/branches/${id}`);
    const body = await response.json();
    return body.graph.nodes.find((node: { id: string }) => node.id === "print")?.data
      ?.activeSeconds;
  }, branch);
  expect(active).toBe(540);
});

test("editing one gate preserves the card's other gates", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-actions").click();
  await page.locator("#template-assist").click();
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Close" }).click();
  const review = page.getByRole("article", { name: /Process: Human review/ });
  await expect(review).toBeVisible();
  await review.click();
  await page.locator("#field-gate").selectOption("fail");
  await page.waitForTimeout(800);
  const branch = await page.locator("#branch-select").inputValue();
  const gates = await page.evaluate(async (id) => {
    const response = await fetch(`/api/branches/${id}`);
    const body = await response.json();
    const node = body.graph.nodes.find(
      (candidate: { data: { title: string } }) => candidate.data.title === "Human review",
    );
    return node?.data?.gates?.map((gate: { id: string }) => gate.id);
  }, branch);
  expect(gates).toEqual(expect.arrayContaining(["authorized_reviewer", "proof_approved"]));
});

test("a route toggle asks before replacing edited timings", async ({ page }) => {
  await openSeed(page);
  await page.locator('[data-family="process"]').first().click();
  await page.locator("#field-active-minutes").fill("9");
  await page.waitForTimeout(700);
  const firstDialog = page.waitForEvent("dialog");
  const firstClick = page.locator("#route-pooled").click();
  const dialog = await firstDialog;
  expect(dialog.message()).toContain("replaces the edited title");
  await dialog.dismiss();
  await firstClick;
  await expect(page.locator("#field-active-minutes")).toHaveValue("9");
  const secondDialog = page.waitForEvent("dialog");
  const secondClick = page.locator("#route-pooled").click();
  await (await secondDialog).accept();
  await secondClick;
  await expect(page.locator("#field-active-minutes")).toHaveValue("8");
});

test("a fork can be compared with its actual parent", async ({ page }) => {
  await openSeed(page);
  await page.locator("#fork-name").fill("Ten minutes");
  await page.locator("#fork-button").click();
  await page.waitForTimeout(700);
  await page.locator('[data-family="process"]').first().click();
  await page.locator("#field-active-minutes").fill("10");
  await page.waitForTimeout(700);
  await page.locator("#fork-name").fill("Eleven minutes");
  await page.locator("#fork-button").click();
  await page.waitForTimeout(700);
  await page.locator('[data-family="process"]').first().click();
  await page.locator("#field-active-minutes").fill("11");
  await page.waitForTimeout(700);
  await page.locator("#compare-button").click();
  await page.locator("#compare-left").selectOption({ label: "Ten minutes · fork" });
  await expect(page.locator("#compare-panel")).toContainText("Ten minutes → Eleven minutes");
  await expect(page.locator("#node-changes")).toContainText("600 → 660");
});

test("a hinted answer stays assisted after a phase switch", async ({ page }) => {
  await openSeed(page);
  const branch = await page.locator("#branch-select").inputValue();
  await page.locator("#open-drill").click();
  await page.locator("#drill-hint").click();
  const hint = await page.locator("#drill-hint-text").innerText();
  const quoted = [...hint.matchAll(/“([^”]+)”/g)].map((match) => match[1]);
  await page.locator("#drill-phase-transfer").click();
  await page.locator("#drill-phase-mechanism").click();
  await page.locator("#drill-answer-a").fill(quoted[0]);
  await page.locator("#drill-answer-b").fill(quoted[1]);
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  const attempt = await page.evaluate(async (id) => {
    const response = await fetch(`/api/branches/${id}/drill-attempts`);
    const body = await response.json();
    return body.items[0];
  }, branch);
  expect(attempt.assisted).toBe(true);
});

test("a hinted answer stays assisted after close and reload", async ({ page }) => {
  await openSeed(page);
  const branch = await page.locator("#branch-select").inputValue();
  await page.locator("#open-drill").click();
  await page.locator("#drill-hint").click();
  const hint = await page.locator("#drill-hint-text").innerText();
  const quoted = [...hint.matchAll(/“([^”]+)”/g)].map((match) => match[1]);
  await page.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-drill").click();
  await page.locator("#drill-answer-a").fill(quoted[0]);
  await page.locator("#drill-answer-b").fill(quoted[1]);
  await page.locator("#drill-submit").click();
  await expect(page.locator("#drill-result")).toHaveText("2 / 2");
  const attempt = await page.evaluate(async (id) => {
    const response = await fetch(`/api/branches/${id}/drill-attempts`);
    const body = await response.json();
    return body.items[0];
  }, branch);
  expect(attempt.assisted).toBe(true);
});

test("the batch setup fee is visible on the pooled card", async ({ page }) => {
  await openSeed(page);
  await page.locator("#route-pooled").click();
  await expect(page.locator(".card").filter({ hasText: "Print labels" })).toContainText(
    "CAD 72 / batch setup",
  );
});

test("the result is visible at 1280x720 too", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await openSeed(page);
  await expect(page.locator("#feasible-units")).toBeInViewport();
});

test("the accounting economics card stays inside the canvas", async ({ page }) => {
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (await page.locator("#start-accounting").count()) {
    await page.locator("#start-accounting").click();
  } else {
    await page.locator("#new-seed-kind").selectOption("accounting");
    await page.locator("#new-seed").click();
  }
  await expect(page.locator("#feasible-units")).toHaveText("4 served");
  const inside = await page.evaluate(() => {
    const canvas = document.querySelector(".canvas-column")?.getBoundingClientRect();
    const card = Array.from(document.querySelectorAll(".card")).find((element) =>
      element.textContent?.includes("Cases released"),
    )?.getBoundingClientRect();
    return Boolean(canvas && card && card.right <= canvas.right && card.left >= canvas.left);
  });
  expect(inside).toBe(true);
});

test("a 900px window is reachable without horizontal overflow", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await openSeed(page);
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  await expect(page.locator("#open-export")).toBeVisible();
  await page.locator("#open-sources").click();
  await expect(page.locator(".drawer")).toBeVisible();
});

test("a candidate with one downside stays Check first", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-opportunities").click();
  await page.locator("#opp-mechanism").fill("One downside test");
  await page.locator("#opp-rival").fill("The base case may be non-positive");
  await page.locator("#opp-next").fill("Measure the downside first");
  await page.locator("#opp-stop").fill("No downside measured");
  await page.locator("#opp-sample").selectOption("available");
  await page.locator("#opp-minutes").fill("30");
  await page.locator("#opp-owner").fill("Owner");
  await page.locator("#opp-case-low").fill("-5");
  await page.locator("#opp-case-base").fill("-10");
  await page.locator("#opp-case-high").fill("20");
  await page.locator("#opp-add").click();
  const item = page.locator("#opportunity-list li[data-candidate]").first();
  await expect(item).toHaveAttribute("data-status", "check_first");
});

test("the battle-card action uses the revision after the flush", async ({ page }) => {
  await openSeed(page);
  await page.locator('[data-family="process"]').first().click();
  await page.locator("#field-active-minutes").fill("9");
  const response = page.waitForResponse(
    (candidate) => candidate.url().includes("/api/battle-card"),
  );
  await page.locator("#open-actions").click();
  await page.locator("#template-battle").click();
  const result = await response;
  expect(result.status()).toBe(200);
  await expect(page.locator("#export-preview")).toBeVisible();
});

test("a project can be renamed and deleted from the list", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-projects").click();
  const first = page.locator("#project-list li").first();
  const projectId = await first.getAttribute("data-project");
  expect(projectId).toBeTruthy();
  await page.locator(`#rename-project-${projectId}`).click();
  await page.locator(`#rename-${projectId}`).fill("Renamed project");
  await page.locator(`#save-rename-${projectId}`).click();
  await expect(page.locator("#project-list")).toContainText("Renamed project");
  const dialogPromise = page.waitForEvent("dialog");
  const clickPromise = page.locator(`#delete-project-${projectId}`).click();
  await (await dialogPromise).accept();
  await clickPromise;
  await expect(page.locator(`#project-list li[data-project="${projectId}"]`)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("#start-gate")).toBeVisible();
});

test("a rejected Field Log shows the field, not an HTTP status", async ({ page }) => {
  await openSeed(page);
  await page.locator("#open-fieldlog").click();
  await page.locator("#log-observation").fill("One observation with an impossible ratio.");
  await page.locator("#log-scope").fill("one run");
  await page.locator("#log-numerator").fill("5");
  await page.locator("#log-denominator").fill("2");
  await page.locator("#save-log").click();
  await expect(page.locator("#log-error")).toBeVisible();
  await expect(page.locator("#log-error")).not.toContainText("Unprocessable Entity");
  await expect(page.locator("#log-error")).toContainText("numerator");
});
/**
 * The mode chip used to sit in the squeezed title column, where a longer label
 * ("FIXTURE" rather than "LIVE") overflowed and drew over the save chip. Two
 * chips that both have to be readable must not share pixels at any width.
 */
test("the mode chip and the save chip never overlap", async ({ page }) => {
  for (const width of [1440, 1366, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await openSeed(page);
    const health = await page.locator("#health-version").boundingBox();
    const save = await page.locator("#save-state").boundingBox();
    expect(health, `health chip at ${width}`).not.toBeNull();
    expect(save, `save chip at ${width}`).not.toBeNull();
    const separated =
      health!.x + health!.width <= save!.x + 0.5 || save!.x + save!.width <= health!.x + 0.5;
    expect(separated, `chips overlap at ${width}px`).toBe(true);
  }
});
