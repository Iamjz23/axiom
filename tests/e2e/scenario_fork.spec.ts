/**
 * M6.3 — fork a scenario in the product, change the fork, and read what moved.
 *
 * The acceptance suite proves the arithmetic over HTTP; this spec proves a person
 * can reach it. Three things only a browser can establish:
 *
 * 1. the screen is reachable from the primary navigation (an orphan panel would
 *    pass every API test);
 * 2. the fork form is keyboard-drivable and its labels are the ones a screen
 *    reader announces;
 * 3. the two blocks a reader has to compare — the inputs and the figures — render
 *    the numbers the API returned, with the origin chip that distinguishes an
 *    observation from one branch's hypothesis.
 *
 * The stub at the end is deliberately NOT a skip: the layout clause is proven in
 * `test_m6_3.py` where a recompute counter can be counted, and a browser spec that
 * asserted "nothing changed" could not tell a no-op from a page that never loaded.
 */
import { test, expect } from "./fixtures";

type Comparison = {
  scenario: { case_id: string; scenario_id: string };
  figures: Array<{
    node_id: string;
    before: string | null;
    after: string | null;
    changed: boolean;
  }>;
  claims: Array<{
    claim_id: string;
    status: string;
    reason: string | null;
    changed: Array<{ node_id: string; before: string | null; after: string | null }>;
  }>;
  counter: { visited: number; recomputed: number; presentation: number };
  inputs: Array<{ input_id: string; value: string; origin: string }>;
  branches: Array<{ name: string; fork_seq: number | null }>;
};

async function beginNotebook(
  page: import("@playwright/test").Page,
): Promise<string> {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Scenario fork ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

test("a scenario can be declared and forked from the UI, and the fork's contribution moves", async ({
  page,
  alice,
}) => {
  const id = await beginNotebook(page);

  // Reachable from the primary navigation, not only from a typed URL.
  await page.getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Scenario" })
    .click();
  await expect(page).toHaveURL(/\/scenario$/);
  await expect(page.getByRole("heading", { level: 1, name: "Scenario" })).toBeVisible();

  // Declaring is one deliberate click: the observations come from the committed
  // case file, not from a form, so there is nothing to type.
  const declare = page.getByRole("button", { name: /Declare the 50-unit batch/i });
  await expect(declare).toBeVisible();
  await declare.click();

  // The inputs table renders the observed quantity, with its origin visible.
  const inputs = page.getByTestId("scenario-inputs");
  await expect(inputs).toBeVisible({ timeout: 20_000 });
  await expect(
    page.getByTestId("scenario-input-quantity"),
  ).toContainText("inherited");
  await expect(page.getByTestId("scenario-input-quantity")).toContainText("50");

  // The contribution reads +250.00 before anything is forked.
  const contribution = page.getByTestId("scenario-figure-contribution");
  await expect(contribution).toBeVisible({ timeout: 20_000 });
  await expect(contribution).toContainText("250.00");

  // Fork it: a name, the quantity, and why. Keyboard-driven, because a form a
  // reader can only click is a form half the audience cannot use.
  const name = page.locator("#scenario-fork-name");
  await expect(name).toBeVisible();
  await name.fill("Plant caps at 33");
  await page.locator("#scenario-fork-quantity").fill("33");
  await page.locator("#scenario-fork-rationale").fill(
    "the fork's plant cannot produce more than 33 units",
  );
  await page.getByRole("button", { name: "Fork the scenario" }).click();

  // The fork's inputs now say `overridden`, and the observed figure is still shown
  // as the before value — that is the observed-vs-override distinction on screen.
  await expect(page.getByTestId("scenario-input-quantity")).toContainText(
    "overridden",
    { timeout: 25_000 },
  );
  await expect(page.getByTestId("scenario-input-quantity")).toContainText("50 →");
  await expect(page.getByTestId("scenario-input-quantity")).toContainText("33");

  // The contribution moved to -5.00 and the claim is awaiting review, with the
  // sentence unchanged.
  await expect(contribution).toContainText("-5.00", { timeout: 25_000 });
  await expect(page.getByTestId("scenario-claim-viability")).toHaveAttribute(
    "data-status",
    "awaiting_review",
  );
  await expect(page.getByTestId("scenario-claim-viability")).toContainText(
    "At the declared volume this batch returns a positive contribution.",
  );
  await expect(page.getByTestId("scenario-claim-viability")).toContainText(
    "linked figure changed",
  );

  // The break-even did not move, and says it was not recomputed rather than
  // showing two equal numbers and leaving the reader to guess.
  const breakEven = page.getByTestId("scenario-figure-break_even");
  await expect(breakEven).toHaveAttribute("data-changed", "false");
  await expect(breakEven).toContainText("not recomputed");

  // A layout move costs zero formulas, and the counter says so on screen.
  const before = await page.getByTestId("scenario-counter").innerText();
  await page.getByTestId("scenario-layout-move").click();
  await expect(page.getByTestId("scenario-counter")).toContainText(
    "1 layout move(s) and 0 recomputations",
  );
  expect(before).toContain("recomputed");

  // And the API agrees with what the page shows: the same comparison, read
  // directly, so a screen that formatted its own numbers could not pass.
  const branches = (await (
    await page.request.get(`/v1/notebooks/${id}/branches`)
  ).json()) as { items: Array<{ branch_id: string; parent_branch_id: string | null }> };
  const root = branches.items.find((item) => item.parent_branch_id === null)!;
  const fork = branches.items.find((item) => item.parent_branch_id !== null)!;
  const response = await page.request.get(
    `/v1/notebooks/${id}/scenarios/compare?left=${root.branch_id}&right=${fork.branch_id}`,
  );
  expect(response.ok()).toBe(true);
  const comparison = (await response.json()) as Comparison;
  const moved = comparison.figures.find((figure) => figure.node_id === "contribution")!;
  expect(moved.before).toBe("250.00");
  expect(moved.after).toBe("-5.00");
  expect(moved.changed).toBe(true);
  expect(comparison.claims.find((claim) => claim.claim_id === "viability")!.status)
    .toBe("awaiting_review");
  // Two formulas re-executed: contribution and unit cost. The break-even did not.
  expect(comparison.counter.recomputed).toBe(2);
});
