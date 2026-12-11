import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * AI-1 (handbook lines 414-424): Audit, Stress and Teach/defend are skills a person runs,
 * so each must be reachable from the ordinary AI actions panel with its own inputs and a
 * rendered result. The server runs the offline fixture provider, whose answers are built
 * from the same deterministic checks a live provider is validated against.
 */
const QUOTE = "The customer said the wait is too long, about nine days for a signature.";

async function shareSource(page: Page, title = "Interview note", text = QUOTE, count = 1): Promise<void> {
  await page.locator("#open-sources").click();
  await page.locator("#source-title").fill(title);
  await page.locator("#source-text").fill(text);
  await page.locator("#source-share").selectOption("shareable");
  await page.locator("#save-source").click();
  await expect(page.locator("#source-list li")).toHaveCount(count);
  await page.keyboard.press("Escape");
  await expect(page.locator(".drawer")).toHaveCount(0);
}

async function openActions(page: Page): Promise<void> {
  await page.locator("#open-ai").click();
  await expect(page.locator("#action-panel")).toBeVisible();
}

async function attachPassage(page: Page, title = "Interview note", preview = "nine days"): Promise<void> {
  await page.locator("#action-source").selectOption({ label: title });
  await expect(page.locator("#action-context-preview")).toContainText(preview);
  await page.locator("#include-context").check();
}

test("Audit rejects a wait-time quote as support for a demand claim and keeps the wait claim", async ({ page }) => {
  await openSeed(page);
  await shareSource(page);
  await openActions(page);
  await attachPassage(page);

  await page.locator("#action-audit").click();
  await expect(page.locator("#audit-statements")).toBeVisible();
  await page.locator("#audit-add-statement").click();
  await page.getByLabel("Statement 1 subject").selectOption("demand");
  await page.getByLabel("Statement 1 text").fill("Customers want a faster signature step.");
  await page.locator("#audit-add-statement").click();
  await page.getByLabel("Statement 2 subject").selectOption("wait_time");
  await page.getByLabel("Statement 2 text").fill("Packets wait about nine days.");
  await page.locator("#run-audit").click();

  await expect(page.locator("#audit-result")).toBeVisible();
  await expect(page.locator("#action-origin")).toHaveText("fixture");
  // "customer" is a generic noun: the quote is about waiting, not about demand.
  await expect(page.locator('#audit-unsupported [data-statement="s1"]')).toContainText("demand");
  await expect(page.locator('#audit-unsupported [data-statement="s2"]')).toHaveCount(0);
  await expect(page.locator("#audit-corrections")).toContainText("s1");
});

test("Stress reads the board's contract: a spike fails capacity and a skeptical buyer opens a question", async ({ page }) => {
  await openSeed(page);
  await shareSource(page);
  await shareSource(page, "Buyer call", "Buyers confirmed they will pay 40 dollars per packet.", 2);
  await page.getByRole("article", { name: /Process:/ }).first().click();
  await openActions(page);

  await page.locator("#action-stress").click();
  // The contract defaults come from the board: six requested, six served.
  await expect(page.locator("#stress-demand")).toHaveAttribute("placeholder", "6");
  await expect(page.locator("#stress-capacity")).toHaveAttribute("placeholder", "6");
  await page.locator("#run-stress").click();

  await expect(page.locator("#stress-result")).toBeVisible();
  await expect(page.locator('#stress-scenarios tr[data-outcome="fail"]')).toContainText("spike");
  await expect(page.locator('#stress-scenarios tr[data-outcome="open_question"]')).toContainText("skeptical buyer");
  await expect(page.locator("#stress-obstacles")).toContainText("willingness");

  // A passage that is not about willingness to buy (the wait-time quote) does not bound the buyer.
  await attachPassage(page);
  await page.locator("#stress-sourced").check();
  await page.locator("#run-stress").click();
  await expect(page.locator('#stress-scenarios tr[data-outcome="open_question"]')).toContainText("skeptical buyer");

  // A sourced willingness-to-buy bounds the buyer; the spike still fails.
  await attachPassage(page, "Buyer call", "will pay 40 dollars");
  await page.locator("#run-stress").click();
  await expect(page.locator('#stress-scenarios tr[data-outcome="pass"]')).toContainText("skeptical buyer");
  await expect(page.locator('#stress-scenarios tr[data-outcome="fail"]')).toContainText("spike");

  // The budget skips scenarios past it, in suite order.
  await page.locator("#stress-budget").fill("1");
  await page.locator("#run-stress").click();
  await expect(page.locator('#stress-scenarios tr[data-outcome="skipped_over_budget"]')).toContainText("skeptical buyer");
});

test("Teach/defend gives a blind case anchored on the selected card and changes nothing on the branch", async ({ page }) => {
  await openSeed(page);
  await page.getByRole("article", { name: /Process:/ }).first().click();
  await openActions(page);
  const branches = await page.locator("#branch-select option").count();

  await page.locator("#action-teach").click();
  await page.locator("#teach-mode").selectOption("defend");
  await page.locator("#run-teach").click();

  await expect(page.locator("#teach-result")).toBeVisible();
  await expect(page.locator("#action-origin")).toHaveText("fixture");
  await expect(page.locator("#teach-prompt")).not.toBeEmpty();
  await expect(page.locator("#teach-result")).toContainText("Rival");
  await expect(page.locator("#teach-result")).toContainText("What would change it");
  await expect(page.locator("#branch-select option")).toHaveCount(branches);
  await expect(page.locator("#action-accepted")).toHaveCount(0);
});
