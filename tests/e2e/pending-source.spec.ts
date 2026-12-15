import { visitProof } from "./proof";
import { expect, test, type Page } from "@playwright/test";

/**
 * UX-06: a created project with a failed source write is recoverable. The text
 * stays in this visible tab, the retry never makes a second project or a
 * second source, and a lost connection keeps the library draft and says so.
 */

async function clearNotebook(page: Page): Promise<void> {
  const response = await page.request.get("/api/blueprints");
  const body = (await response.json()) as { items: Array<{ id: string }> };
  for (const item of body.items) await page.request.delete(`/api/blueprints/${item.id}`);
}

const NOTE = "Synthetic note: the approver is out on Fridays, so invoices wait.";

test("a lost source acknowledgement keeps the exact live command, making just one project and one source", async ({
  page,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();

  let blocking = true;
  const posts: string[] = [];
  await page.route("**/api/blueprints/*/sources", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    posts.push(route.request().postData()!);
    if (posts.length === 1) {
      const accepted = await route.fetch();
      expect(accepted.status()).toBe(201);
      expect(accepted.headers()["cache-control"]).toBe("no-store");
    }
    if (blocking) await route.abort(); // server saved; browser got no response
    else await route.continue();
  });

  await page.locator("#route-role").click();
  await page.locator("#custom-word").fill("approvals");
  await page.locator("#custom-source-title").fill("Approver note");
  await page.locator("#custom-source-text").fill(NOTE);
  await page.locator("#start-custom").click();

  await expect(page.locator("#source-notice")).toContainText("Project saved. Retry saving the source.");
  await expect(page.locator("#retry-source")).toBeVisible();

  await expect(page.locator("#source-notice")).toContainText("Hiding or reloading clears unsaved text");
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(NOTE);
  await page.locator("#pending-source-details summary").click();
  await expect(page.locator("#pending-source-text")).toHaveValue(NOTE);

  // The retry that still fails keeps the text.
  await page.locator("#retry-source").click();
  await expect(page.locator("#source-notice")).toContainText("still could not be saved");
  await expect(page.locator("#retry-source")).toBeVisible();

  blocking = false;
  await page.locator("#retry-source").click();
  await expect(page.locator("#source-notice")).toContainText("Source saved.");
  await expect(page.locator("#retry-source")).toHaveCount(0);

  const blueprints = (await (await page.request.get("/api/blueprints")).json()) as {
    items: Array<{ id: string }>;
  };
  expect(blueprints.items).toHaveLength(1);
  const sources = (await (
    await page.request.get(`/api/blueprints/${blueprints.items[0].id}/sources`)
  ).json()) as { items: Array<{ title: string; share_scope: string }> };
  expect(sources.items).toHaveLength(1);
  expect(sources.items[0]).toMatchObject({ title: "Approver note", share_scope: "private" });
  const left = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("axiom:pending-source:")),
  );
  expect(left).toEqual([]);
  expect(posts).toHaveLength(3);
  expect(new Set(posts).size).toBe(1);

  // After the reload the stored copy is gone and the notice does not return.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#source-notice")).toHaveCount(0);
});

test("the library source form names its origin and keeps attribution apart from permission", async ({
  page,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator("#route-role").click();
  await expect(page.locator("#custom-source-origin")).toHaveValue("own");
  await expect(page.locator("#custom-source-attribution")).toHaveCount(0);
  await page.locator("#custom-source-origin").selectOption("public");
  await expect(page.locator("#custom-source-attribution")).toBeVisible();
  await expect(page.locator("#source-attribution-hint")).toContainText("does not give you");
  // A public origin does not change the default scope: attribution is not permission.
  await expect(page.locator("#custom-source-scope")).toHaveValue("private");
  await page.locator("#custom-word").fill("posting");
  await page.locator("#custom-source-title").fill("Public posting");
  await page.locator("#custom-source-author").fill("Example Corp careers");
  await page.locator("#custom-source-url").fill("https://example.test/jobs/1");
  await page.locator("#custom-source-text").fill("Synthetic posting text for an analyst role.");
  await page.locator("#start-custom").click();
  await expect(page.locator("#feasible-units")).toBeVisible();
  const state = (await (await page.request.get("/api/state")).json()) as {
    blueprint: { id: string };
  };
  // The source is written right after the board; wait for it before reading.
  await expect
    .poll(async () => {
      const listed = (await (
        await page.request.get(`/api/blueprints/${state.blueprint.id}/sources`)
      ).json()) as { items: unknown[] };
      return listed.items.length;
    })
    .toBe(1);
  const sources = (await (
    await page.request.get(`/api/blueprints/${state.blueprint.id}/sources`)
  ).json()) as {
    items: Array<{ source_type: string; author: string | null; url: string | null; share_scope: string }>;
  };
  expect(sources.items).toHaveLength(1);
  expect(sources.items[0]).toMatchObject({
    source_type: "public_document",
    author: "Example Corp careers",
    url: "https://example.test/jobs/1",
    share_scope: "private",
  });
});

test("offline, the library keeps the draft, says so, and starts once the connection returns", async ({
  page,
  context,
}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#route-role").click();
  await page.locator("#custom-word").fill("approvals");
  await page.locator("#custom-source-title").fill("Offline note");
  await page.locator("#custom-source-text").fill(NOTE);

  await context.setOffline(true);
  await expect(page.locator("#offline-notice")).toContainText("You are offline");
  await page.locator("#start-custom").click();
  await expect(page.locator("#start-gate").getByRole("alert").filter({ hasText: "You are offline" })).toBeVisible();
  // The draft is in the live form, not browser storage.
  await expect(page.locator("#custom-source-text")).toHaveValue(NOTE);
  const stored = await page.evaluate(() => localStorage.getItem("axiom:library-draft"));
  expect(stored).toBeNull();
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(NOTE);

  await context.setOffline(false);
  await expect(page.locator("#offline-notice")).toHaveCount(0);
  await expect(page.locator("#custom-source-text")).toHaveValue(NOTE);
  await page.locator("#start-custom").click();
  await expect(page.locator("#feasible-units")).toBeVisible();
  const blueprints = (await (await page.request.get("/api/blueprints")).json()) as {
    items: Array<{ id: string }>;
  };
  expect(blueprints.items).toHaveLength(1);
  await expect
    .poll(async () => {
      const listed = (await (
        await page.request.get(`/api/blueprints/${blueprints.items[0].id}/sources`)
      ).json()) as { items: unknown[] };
      return listed.items.length;
    })
    .toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("axiom:library-draft"))).toBeNull();
});

test("reload discards an unconfirmed paste without reopening or removing a legacy copy", async ({page}) => {
  await clearNotebook(page);
  await visitProof(page);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.route("**/api/blueprints/*/sources", async route => {
    if (route.request().method() === "POST") await route.abort();
    else await route.continue();
  });
  await page.locator("#route-role").click();
  await page.locator("#custom-word").fill("approval");
  await page.locator("#custom-source-text").fill(NOTE);
  await page.locator("#start-custom").click();
  await expect(page.locator("#retry-source")).toBeVisible();
  const legacy = await page.evaluate(() => {
    const id = localStorage.getItem("axiom:blueprint");
    const key = "axiom:pending-source:" + id;
    const value = JSON.stringify({ blueprintId: id, title: "legacy", text: "SYNTH-OLDER",
      sourceId: "earlier", sourceKey: "earlier" });
    localStorage.setItem(key, value);
    return { key, value };
  });
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#retry-source, #pending-source-text")).toHaveCount(0);
  expect(await page.evaluate(key=>localStorage.getItem(key),legacy.key)).toBe(legacy.value);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(NOTE);
});
