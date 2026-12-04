/**
 * M4.7 — bounded topic-only discovery, through the screen a reader actually uses.
 *
 * Two things this spec insists on, both of which are the ticket's VERIFY clauses
 * seen from the browser:
 *
 * 1. **The screen is reachable from the primary navigation.** A component that
 *    only exists at a URL somebody typed is an orphan; the export spec set the
 *    precedent (`getByRole("link", { name: "Export" })`), and discovery follows it.
 * 2. **A result is sources *and* gaps.** The assertion is not merely that a
 *    source appears: it is that the gap table names a candidate this run refused,
 *    with a reason, and that the outbound-request count reads zero. A screen that
 *    showed only the three pages it imported would be the lie by omission the
 *    ticket exists to prevent.
 *
 * The spec runs against the real stack, so it asserts on a real discovery run over
 * the repository's recorded topic — no stubbing, and no network: the run is
 * local-only, which is the mode this build ships.
 */
import { expect, test } from "./fixtures";

/**
 * Create a notebook the way a person does: type a subject on Home, press Begin.
 *
 * The API path was tried first and the server refused it (a notebook needs a
 * client-generated `notebook_id`), so the spec uses the product's own creation
 * flow — which is also the stronger setup, because it proves the screen this test
 * then navigates from is reachable after a real creation.
 */
async function createNotebook(
  page: import("@playwright/test").Page,
  topic: string,
): Promise<string> {
  await page.goto("/");
  await page.locator("#topic-input").fill(topic);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

test("discovery is reachable from the primary navigation and writes a coverage log", async ({
  page,
  alice,
}) => {
  await createNotebook(page, `Discovery nav ${Date.now()}`);

  // Reachable from the primary navigation, not only by typing the URL. Scoped to
  // the nav: the notebook this test just created is titled "Discovery nav …" and
  // is itself a link on Home, so an unscoped `getByRole("link", { name: "Discovery" })`
  // resolves to two elements.
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Primary" })
    .getByRole("link", { name: "Discovery" })
    .click();
  await expect(page).toHaveURL(/\/discovery$/);
  await expect(page.getByRole("heading", { name: "Discovery", level: 1 })).toBeVisible();

  // A notebook with no run yet says so, rather than showing zeroes that would read
  // as "the web has nothing on this subject".
  await expect(page.getByTestId("discovery-empty")).toBeVisible();

  await page.locator("#discovery-topic").fill("peatland restoration");
  await page.getByRole("button", { name: "Discover" }).click();

  // -- the sources half ----------------------------------------------------
  await expect(page.locator(".source-list")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".source-list")).toContainText("peatland");
  await expect(page.locator(".source-list")).toContainText("guidance.example.org");

  // -- the gap half, at the same weight ------------------------------------
  const gaps = page.getByTestId("discovery-gaps");
  await expect(gaps).toBeVisible();
  await expect(gaps).toContainText("paywalled.example.org");
  await expect(gaps).toContainText("Origin refused");
  await expect(gaps).toContainText("127.0.0.1");
  await expect(gaps).toContainText("Private destination");
  await expect(gaps).toContainText("Timed out");

  // -- the clause a reader can see: zero outbound requests -----------------
  const counts = page.getByTestId("discovery-counts");
  await expect(counts.locator("[data-count='sources']")).toHaveText("3");
  await expect(counts.locator("[data-count='gaps']")).toHaveText("4");
  await expect(counts.locator("[data-count='egress']")).toHaveText("0");

  // The screen states which provider answered, so a recorded run is never read as
  // a live observation of the web.
  await expect(page.getByTestId("discovery-provider")).toContainText("recorded search");

  // A reload reads the stored log rather than running a second discovery: the
  // counts and the log id are the same record.
  await page.reload();
  await expect(page.getByTestId("discovery-counts")).toBeVisible();
  await expect(page.getByTestId("discovery-counts").locator("[data-count='sources']"))
    .toHaveText("3");
});

test("a denied origin supplied through the screen appears as a gap and not as a source", async ({
  page,
  alice,
}) => {
  await createNotebook(page, `Discovery deny ${Date.now()}`);

  await page.goto("/discovery");
  await page.locator("#discovery-topic").fill("peatland restoration");
  await page.locator("#discovery-denied").fill("register.example.org");
  await page.getByRole("button", { name: "Discover" }).click();

  const gaps = page.getByTestId("discovery-gaps");
  await expect(gaps).toBeVisible({ timeout: 30_000 });
  await expect(gaps).toContainText("register.example.org");
  await expect(gaps).toContainText("Origin refused");

  // The denied publisher is absent from the source list — the visible half of
  // "a denied origin never becomes a supported claim".
  const sources = page.locator(".source-list");
  await expect(sources).not.toContainText("register.example.org");
  await expect(page.getByTestId("discovery-counts").locator("[data-count='sources']"))
    .toHaveText("2");
});
