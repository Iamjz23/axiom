/**
 * Shared Playwright fixtures: two seeded accounts against a running stack.
 *
 * `alice` is deliberately UNIQUE PER TEST, not one fixed handle. With a single
 * shared account every notebook, fork and "recent" entry created by an earlier spec
 * was still there for the next one: the suite accumulated 1,230 notebooks, and specs
 * that passed alone started failing only in a full run — landing on a forked branch,
 * or queueing behind another test's locks. Per-test identity makes each spec start
 * from the clean account the acceptance gates assume.
 *
 * `bob` stays a fixed handle because the isolation test needs a real *other* account
 * whose id is stable across the two requests it makes.
 */
import { test as base, expect } from "@playwright/test";

export type Account = { handle: string; csrf: string };

async function signIn(page: import("@playwright/test").Page, handle: string): Promise<Account> {
  const response = await page.request.post("/v1/dev/session", { data: { handle } });
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  return { handle, csrf: body.csrf_token as string };
}

let sequence = 0;

export const test = base.extend<{
  alice: Account;
  bob: Account;
}>({
  alice: async ({ page }, use, testInfo) => {
    // The filename plus a counter: two specs can share a worker, and a bare
    // timestamp can collide at millisecond resolution.
    sequence += 1;
    const slug = testInfo.titlePath
      .join("-")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 40);
    const handle = process.env.AXIOM_E2E_ALICE
      ?? `e2e-${slug}-${process.pid}-${sequence}`;
    const account = await signIn(page, handle);
    await use(account);
  },
  bob: async ({ browser }, use) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const account = await signIn(page, process.env.AXIOM_E2E_BOB ?? "e2e-bob");
    await use(account);
    await context.close();
  },
});

export { expect };
