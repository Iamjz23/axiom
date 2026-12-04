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

/**
 * Make the session visible to the APPLICATION, not just to the cookie jar.
 *
 * `signIn` above posts to /v1/dev/session, which sets a cookie — but the page has not
 * navigated, so on the next `goto("/")` the app boots with no session in memory and
 * renders its SIGN-IN form. `#topic-input` exists only in the signed-in branch of
 * home.tsx, so `fill("#topic-input")` then waits out the whole test timeout against a
 * form that is one click away. That is not a product defect and not a slow server: it
 * is the harness assuming a loaded page implies a resolved session.
 *
 * It surfaced as one DIFFERENT spec failing per gate run — canvas_projection, then
 * autosave, then outbox — each passing alone, because whichever spec lost the race
 * that time was the one reported. Fixing it in the fixture rather than in sixteen
 * `openNotebook` helpers is what stops it moving to the seventeenth.
 */
async function settleSession(page: import("@playwright/test").Page): Promise<void> {
  await page.goto("/");
  await page.locator("#topic-input, input#handle, form").first().waitFor({
    state: "attached",
    timeout: 30_000,
  });
  // If the app drew the sign-in branch, complete it once so the home form exists.
  const topic = page.locator("#topic-input");
  if (!(await topic.count())) {
    const handleBox = page.getByRole("textbox", { name: /identity/i });
    if (await handleBox.count()) {
      const current = await handleBox.inputValue();
      if (!current.trim()) await handleBox.fill("e2e-resettle");
      await page.getByRole("button", { name: /continue/i }).click();
    }
  }
  await topic.waitFor({ state: "visible", timeout: 30_000 });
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
    await settleSession(page);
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
