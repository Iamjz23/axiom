/**
 * M3.2 — offline conflict resolution, as a browser actually behaves.
 *
 * Three of this ticket's claims cannot be proven from the API, because they are
 * about localStorage and about what a person can see and press:
 *
 *  1. a phone's offline edit and a desktop's online edit both survive a
 *     reconnection, and a conflict is offered as a decision rather than an error;
 *  2. storage denial and quota exhaustion are visible rather than swallowed;
 *  3. signing out removes this account's drafts and queued writes.
 *
 * The Python acceptance test owns the server half (`test_m3_2.py`): refusals,
 * preconditions, the fork base, and session revocation. Neither file pretends to
 * cover the other's evidence.
 */
import { test, expect } from "./fixtures";
import type { Page } from "@playwright/test";

/** These two cases need a session but no CSRF: sign in directly. */
async function signInOnly(page: Page, label: string) {
  const response = await page.request.post("/v1/dev/session", {
    data: { handle: `e2e-${label}-${Date.now()}` },
  });
  expect(response.ok()).toBeTruthy();
}

async function openNotebook(page: Page, label: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill(`Conflict ${label}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  return new URL(page.url()).pathname.split("/").pop()!;
}

type SnapshotNode = { node_id: string; title: string; body: string; revision: number };

/** Read every queued write this origin holds, across accounts and notebooks. */
async function queuedWrites(page: Page): Promise<string> {
  return page.evaluate(() => {
    const found: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index) ?? "";
      if (key.startsWith("axiom:outbox")) found.push(localStorage.getItem(key) ?? "");
    }
    return found.join("");
  });
}

async function snapshot(page: Page, id: string): Promise<{
  seq: number;
  branches: Array<{ branch: { branch_id: string; name: string }; nodes: SnapshotNode[] }>;
}> {
  const response = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function addNote(page: Page, id: string, title: string): Promise<SnapshotNode> {
  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill(title);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await snapshot(page, id)).branches[0]!.nodes.map((n) => n.title),
          { timeout: 15_000 })
    .toContain(title);
  return (await snapshot(page, id)).branches[0]!.nodes.find((n) => n.title === title)!;
}

test("a conflicting offline edit is offered as keep / merge / fork, and forks keep both", async ({
  page, alice,
}) => {
  const id = await openNotebook(page, `fork ${Date.now()}`);
  const note = await addNote(page, id, "Completeness check");

  // Device A: open the object and start editing while still online.
  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Phone text, written while offline.");

  // The edit is queued because the device lost the network.
  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);

  // Device B (the same account, an ordinary API call): commits a different edit
  // against the revision A was reading.
  const desktop = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": alice.csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: (await snapshot(page, id)).branches[0]!.branch.branch_id,
      operations: [{
        kind: "edit_node", node_id: note.node_id, expected_revision: note.revision,
        patch: { body: "Desktop text, accepted while the phone was away." },
      }],
    },
  });
  expect(desktop.ok()).toBeTruthy();

  // Reconnect. The replay is refused, so the person is offered a decision — and
  // their own words are on screen, not replaced by the other side's.
  await page.context().setOffline(false);
  const sheet = page.getByRole("dialog", { name: /changed while you were editing/i });
  await expect(sheet).toBeVisible({ timeout: 25_000 });
  await expect(sheet.getByTestId("conflict-mine")).toContainText("Phone text");
  await expect(sheet.getByTestId("conflict-theirs")).toContainText("Desktop text");

  // Fork: both versions stay live, and the accepted revision is untouched.
  const before = await snapshot(page, id);
  await sheet.getByRole("button", { name: /fork and keep both/i }).click();

  await expect
    .poll(async () => (await snapshot(page, id)).branches.length, { timeout: 25_000 })
    .toBe(2);

  const after = await snapshot(page, id);
  const parent = after.branches.find((b) => b.branch.branch_id === before.branches[0]!.branch.branch_id)!;
  const fork = after.branches.find((b) => b.branch.name.startsWith("My version"))!;
  expect(fork).toBeTruthy();

  const parentNode = parent.nodes.find((n) => n.node_id === note.node_id)!;
  const forkNode = fork.nodes.find((n) => n.node_id === note.node_id)!;
  expect(parentNode.body).toBe("Desktop text, accepted while the phone was away.");
  expect(forkNode.body).toContain("Phone text, written while offline.");
  // The fork is an edit of the same object, not a duplicate with a new id.
  expect(forkNode.node_id).toBe(note.node_id);
});

test("a conflicting offline edit can be merged, and the merge keeps both sides", async ({
  page, alice,
}) => {
  const id = await openNotebook(page, `merge ${Date.now()}`);
  const note = await addNote(page, id, "Fee approval");

  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Opening line.\nPhone paragraph.");

  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);

  const desktop = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": alice.csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: (await snapshot(page, id)).branches[0]!.branch.branch_id,
      operations: [{
        kind: "edit_node", node_id: note.node_id, expected_revision: note.revision,
        patch: { body: "Opening line.\nDesktop paragraph." },
      }],
    },
  });
  expect(desktop.ok()).toBeTruthy();

  await page.context().setOffline(false);
  const sheet = page.getByRole("dialog", { name: /changed while you were editing/i });
  await expect(sheet).toBeVisible({ timeout: 25_000 });

  // The merge field is editable and starts from a real three-way merge, so both
  // paragraphs are present before the person touches anything.
  const merged = sheet.getByLabel(/text to save/i);
  await expect(merged).toHaveValue(/Phone paragraph/);
  await expect(merged).toHaveValue(/Desktop paragraph/);
  await sheet.getByRole("button", { name: /save the merged text/i }).click();
  await expect(sheet).toHaveCount(0, { timeout: 20_000 });

  await expect
    .poll(async () => (await snapshot(page, id)).branches[0]!.nodes
      .find((n) => n.node_id === note.node_id)?.body, { timeout: 25_000 })
    .toContain("Phone paragraph");

  const accepted = (await snapshot(page, id)).branches[0]!.nodes
    .find((n) => n.node_id === note.node_id)!;
  expect(accepted.body).toContain("Desktop paragraph");
  // A merge is a new revision on top, never a rewind.
  expect(accepted.revision).toBe(note.revision + 2);
});

test("a blocked queued edit is never silently dropped: it stays until the person decides", async ({
  page, alice,
}) => {
  const id = await openNotebook(page, `kept ${Date.now()}`);
  const note = await addNote(page, id, "Checklist wording");

  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Queued text that must not vanish.");

  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);

  // The entry is on disk with the person's text and its idempotency key. Polled
  // rather than read once: the enqueue happens after an awaited failed fetch, so
  // a single read can land before the write has settled.
  await expect.poll(() => queuedWrites(page), { timeout: 15_000 })
    .toContain("Queued text that must not vanish.");
  expect(await queuedWrites(page)).toContain("command_id");

  // The other device commits, so the queued precondition no longer holds.
  const desktop = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": alice.csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: (await snapshot(page, id)).branches[0]!.branch.branch_id,
      operations: [{
        kind: "edit_node", node_id: note.node_id, expected_revision: note.revision,
        patch: { body: "The desktop got there first." },
      }],
    },
  });
  expect(desktop.ok()).toBeTruthy();

  await page.context().setOffline(false);
  const sheet = page.getByRole("dialog", { name: /changed while you were editing/i });
  await expect(sheet).toBeVisible({ timeout: 25_000 });

  // Deferring keeps the entry and the draft: nothing is discarded by inaction.
  await sheet.getByRole("button", { name: /decide later/i }).click();
  await expect(sheet).toHaveCount(0);

  const kept = await queuedWrites(page);
  // Still queued, still blocked, still holding the words.
  expect(kept).toContain("Queued text that must not vanish.");
  expect(kept).toContain("blocked");

  // And it is not silently applied later: the server still has the other text.
  const node = (await snapshot(page, id)).branches[0]!.nodes
    .find((n) => n.node_id === note.node_id)!;
  expect(node.body).toBe("The desktop got there first.");
});

test("storage denial is reported, not swallowed", async ({ page }) => {
  // A session is needed before the app can create a notebook, but these two cases
  // do not mutate through the CSRF path, so the fixture's account is overkill.
  await signInOnly(page, "denied");
  // Deny localStorage before the app boots, the way a locked-down browser does.
  await page.addInitScript(() => {
    const deny = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        return { getItem: () => null, setItem: deny, removeItem: deny, key: () => null, length: 0 };
      },
    });
  });
  await page.goto("/");
  await page.locator("#topic-input").fill(`Denied ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Denied storage target");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await snapshot(page, id)).branches[0]!.nodes.map((n) => n.title),
          { timeout: 20_000 })
    .toContain("Denied storage target");
  const note = (await snapshot(page, id)).branches[0]!.nodes
    .find((n) => n.title === "Denied storage target")!;

  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Typed into a browser that cannot store it.");

  // The warning appears while typing, before any save is attempted: the person
  // must know the draft will not survive a reload.
  await expect(page.getByTestId("storage-warning")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId("storage-warning")).toContainText(/blocked|full|not be kept/i);
  // The text itself is still there: denial costs durability, not the words.
  await expect(page.locator("#node-editor-body")).toHaveValue(
    "Typed into a browser that cannot store it.",
  );
});

test("an exhausted quota is reported as full, not as blocked", async ({ page }) => {
  await signInOnly(page, "quota");
  await page.addInitScript(() => {
    const real = window.localStorage;
    const setItem = Object.getOwnPropertyDescriptor(Storage.prototype, "setItem")!.value as (
      this: Storage, key: string, value: string,
    ) => void;
    const removeItem = Object.getOwnPropertyDescriptor(Storage.prototype, "removeItem")!.value as (
      this: Storage, key: string,
    ) => void;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        return {
          getItem: (key: string) => real.getItem(key),
          setItem: () => {
            throw new DOMException("Quota exceeded.", "QuotaExceededError");
          },
          removeItem: (key: string) => removeItem.call(real, key),
          key: (index: number) => real.key(index),
          get length() {
            return real.length;
          },
          // Kept so anything that probes the store still sees a real one.
          _realSetItem: (key: string, value: string) => setItem.call(real, key, value),
        };
      },
    });
  });
  await page.goto("/");
  await page.locator("#topic-input").fill(`Quota ${Date.now()}`);
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  await page.getByRole("button", { name: "Add note" }).click();
  await page.locator(".node-editor input[type='text']").fill("Quota target");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect
    .poll(async () => (await snapshot(page, id)).branches[0]!.nodes.map((n) => n.title),
          { timeout: 20_000 })
    .toContain("Quota target");
  const note = (await snapshot(page, id)).branches[0]!.nodes
    .find((n) => n.title === "Quota target")!;

  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Typed into a full browser store.");
  await expect(page.getByTestId("storage-warning")).toContainText(/full/i, { timeout: 10_000 });
});

test("signing out purges this account's drafts and queued writes", async ({ page, alice }) => {
  const id = await openNotebook(page, `signout ${Date.now()}`);
  const note = await addNote(page, id, "Private wording");

  await page.locator(`[data-node-id="${note.node_id}"]`).click();
  await page.getByRole("button", { name: "Edit object" }).click();
  await page.locator("#node-editor-body").fill("Private draft that must not outlive sign-out.");

  // Also queue a write, so both private namespaces have content.
  await page.context().setOffline(true);
  await page.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
  await expect(page.locator(".node-editor")).toContainText(/waiting|queued|offline/i);
  await page.context().setOffline(false);

  const privateKeys = () => page.evaluate(() => {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) keys.push(localStorage.key(i) ?? "");
    return keys.filter((key) => key.startsWith("axiom:draft:") || key.startsWith("axiom:outbox:"));
  });
  const mine = await privateKeys();
  expect(mine.length).toBeGreaterThan(0);

  await page.goto("/settings");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });

  // The reload that follows sign-out must not resurrect any of it.
  await page.waitForLoadState("networkidle");
  expect(await privateKeys()).toEqual([]);

  // Device identity survives deliberately: `layouts` rows are keyed by it, so
  // rotating it on sign-out would strand every object this browser had pinned.
  const device = await page.evaluate(() => localStorage.getItem("axiom.device_id"));
  expect(device).toBeTruthy();
});
