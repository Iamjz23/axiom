/**
 * M1.1 — open and create a hosted notebook.
 *
 * Proves: one submit creates one notebook; the URL is stable and survives a
 * reload; the typed topic becomes the title; Recents lists it; and a second
 * account holding the same id gets no title and no content.
 */
import { test, expect } from "./fixtures";

async function createFromWord(page: import("@playwright/test").Page, topic: string) {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "What are you curious about?" })).toBeVisible();
  await page.locator("#topic-input").fill(topic);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;
  return id;
}

test("one word opens a notebook whose URL and title survive a reload", async ({
  page, alice,
}) => {
  const topic = `Accounting ${Date.now()}`;
  const id = await createFromWord(page, topic);

  // The saved topic is the title, not a placeholder.
  await expect(page.locator(".workspace-bar h1")).toHaveText(topic);
  // The shell reports connection state rather than pretending to be live.
  await expect(page.locator(".workspace-bar")).toContainText(/Saved|Opening|Reconnecting/);

  // Reloading the deep link returns the same notebook.
  await page.goto(`/n/${id}`);
  await expect(page.locator(".workspace-bar h1")).toHaveText(topic);

  // It is listed in Recents under the same id.
  await page.goto("/");
  const recent = page.getByRole("link", { name: new RegExp(topic) });
  await expect(recent).toBeVisible();
  await expect(recent).toHaveAttribute("href", `/n/${id}`);
});

test("an empty notebook offers a way forward instead of a dead end", async ({
  page, alice,
}) => {
  const id = await createFromWord(page, `Empty ${Date.now()}`);
  await page.goto(`/n/${id}`);
  // The topic is saved even though nothing is sketched.
  await expect(page.locator(".empty-state")).toContainText("Nothing sketched yet");
  await expect(
    page.getByRole("button", { name: "Draft the starting outline" }),
  ).toBeEnabled();
});

test("a second account cannot read the notebook by id", async ({
  page, browser, alice,
}) => {
  const id = await createFromWord(page, `Private ${Date.now()}`);

  // A different identity in its own context.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  const signin = await otherPage.request.post("/v1/dev/session", {
    data: { handle: `e2e-outsider-${Date.now()}` },
  });
  expect(signin.ok()).toBeTruthy();

  const snapshot = await otherPage.request.get(`/v1/notebooks/${id}/snapshot`);
  // Uniform missing-resource response: no title, no objects, no hint of existence.
  expect(snapshot.status()).toBe(404);
  const body = await snapshot.text();
  expect(body).not.toContain("Private");

  // The same response as a genuinely unknown id, so existence does not leak.
  const unknown = await otherPage.request.get(
    `/v1/notebooks/00000000-0000-4000-8000-000000000000/snapshot`,
  );
  expect(unknown.status()).toBe(snapshot.status());

  await other.close();
});
