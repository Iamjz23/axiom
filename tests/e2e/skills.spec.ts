import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * AI-1: the registry is visible without spending a model call.
 *
 * The panel reads GET /api/skills only and publishes every contract: id, version,
 * owner, scope, input schema, allowed outcomes, rubric criteria and the named test
 * cases that hold it. The rewire rubric's "owner" criterion and the test-case ids
 * are the contract's own strings, not a panel summary.
 */
const REGISTRY_IDS = [
  "deconstruct",
  "challenge",
  "rewire",
  "stress",
  "audit",
  "teach-defend",
  "drill",
  "battle-card",
];

test("the skills panel lists every contract and calls no model", async ({ page }) => {
  await openSeed(page);

  // Any mutation while the panel is open would be an action (or a save); the
  // panel is a read, so every such request is a failure.
  const mutations: string[] = [];
  page.on("request", (request) => {
    const method = request.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) mutations.push(`${method} ${path}`);
  });

  await page.locator("#open-skills").click();
  await expect(page.locator("#skills-panel")).toBeVisible();
  await expect(page.locator("#skills-registry")).toContainText("v1-2026-12-10");

  const listed = await page
    .locator("#skills-list [data-skill-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-skill-id")));
  expect(listed).toEqual(REGISTRY_IDS);
  for (const id of REGISTRY_IDS) {
    await expect(page.locator(`#skill-${id}`)).toContainText(id);
  }

  // The rewire contract's rubric names its owner criterion.
  await expect(page.locator("#skill-rewire-rubric")).toContainText("owner");
  // Named test cases are rendered, with their module and function.
  const rewireCases = page.locator("#skill-rewire-test-cases [data-case-id]");
  await expect(rewireCases).toHaveCount(3);
  await expect(page.locator("#skill-rewire-test-cases")).toContainText(
    "test_every_action_returns_a_permitted_reason",
  );
  await expect(page.locator("#skill-rewire-test-cases")).toContainText("rewire-unavailable");
  await expect(page.locator("#skill-deconstruct-test-cases")).toContainText(
    "test_each_held_out_condition_is_present_and_scored",
  );

  expect(mutations).toEqual([]);
  // The panel's whole request surface is the registry GET.
  await expect(page.locator("#skills-error")).toHaveCount(0);
});
