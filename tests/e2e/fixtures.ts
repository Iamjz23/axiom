/** Shared Playwright fixtures: two seeded accounts against a running stack. */
import { test as base, expect } from "@playwright/test";

export type Account = { handle: string; csrf: string };

async function signIn(page: import("@playwright/test").Page, handle: string): Promise<Account> {
  const response = await page.request.post("/v1/dev/session", { data: { handle } });
  expect(response.ok()).toBeTruthy();
  const body = await response.json();
  return { handle, csrf: body.csrf_token as string };
}

export const test = base.extend<{
  alice: Account;
  bob: Account;
}>({
  alice: async ({ page }, use) => {
    const account = await signIn(page, process.env.AXIOM_E2E_ALICE ?? "e2e-alice");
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
