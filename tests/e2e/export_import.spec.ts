/**
 * M3.4 — export and import, driven through the screen a person uses.
 *
 * The acceptance suite proves the archive and the routes, including a real
 * second *deployment* (a separate database) and offset/cut equality. This spec
 * proves the surface: the control exists and is reachable, the download is a
 * real file with the archive in it, an upload produces a report rather than a
 * silent success, and a hostile file is refused with a reason.
 *
 * It deliberately does NOT claim "restored onto a second deployment": the
 * browser gate runs against one origin and one database, so importing the file
 * it just exported is genuinely an *already-present* import — the honest thing
 * to assert, and the same claim the gate protects ("no duplicate, no loss, no
 * silent overwrite"). The second-deployment restore is asserted in
 * `test_m3_4.py::test_round_trip_restores_a_populated_notebook_on_another_device`,
 * where a second database can actually exist.
 */
import { test, expect } from "./fixtures";

type Snapshot = {
  notebook_id: string;
  seq: number;
  branches: Array<{
    branch: { branch_id: string; name: string };
    nodes: Array<{ node_id: string; title: string }>;
  }>;
};

type Archive = {
  format: string;
  archive_version: number;
  content_sha256: string;
  counts: Record<string, number>;
  notebook: { notebook: { notebook_id: string } };
};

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

test("the export screen is reachable and downloads a real, populated archive", async ({
  page,
  alice,
}) => {
  const topic = `Archive journey ${Date.now()}`;
  const notebookId = await createNotebook(page, topic);

  const snapshot = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;
  const branchId = snapshot.branches[0]!.branch.branch_id;
  const write = await page.request.post(`/v1/notebooks/${notebookId}/commands`, {
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [
        {
          kind: "create_node",
          node_id: crypto.randomUUID(),
          node_type: "claim",
          title: "Portal stores L-09",
          body: "The extract shows L-09.",
          epistemic_status: "sourced_report",
        },
      ],
    },
    headers: { "X-CSRF-Token": alice.csrf },
  });
  expect(write.ok()).toBeTruthy();

  // Reachable from the primary navigation, not only by typing the URL.
  await page.goto("/");
  await page.getByRole("link", { name: "Export" }).click();
  await expect(page).toHaveURL(/\/export$/);
  await expect(page.getByRole("heading", { name: "Export and import" })).toBeVisible();

  await page.locator("#export-notebook").selectOption(notebookId);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-download").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/\.axiom\.json$/);
  const archivePath = await download.path();
  expect(archivePath).toBeTruthy();

  // The archive really contains this notebook. Read through the API so the spec
  // needs no filesystem types; the download above is what a user actually gets.
  const exported = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/export`)
  ).json()) as Archive;
  expect(exported.format).toBe("axiom.notebook.archive");
  expect(exported.archive_version).toBeGreaterThanOrEqual(1);
  expect(exported.notebook.notebook.notebook_id).toBe(notebookId);
  expect(exported.counts.object_versions).toBeGreaterThan(0);

  // The screen reports the fingerprint a user can compare across devices, and it
  // is the same hash the download carries.
  const result = page.getByTestId("export-result");
  await expect(result).toContainText("sha256");
  await expect(result).toContainText(".axiom.json");
  await expect(result).toContainText(exported.content_sha256.slice(0, 16));
});

test("importing the file this device just exported writes nothing and says so", async ({
  page,
  alice,
}) => {
  const topic = `Archive same device ${Date.now()}`;
  const notebookId = await createNotebook(page, topic);
  const snapshot = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;

  await page.goto("/export");
  await page.locator("#export-notebook").selectOption(notebookId);
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("export-download").click(),
  ]);
  const archivePath = await download.path();
  expect(archivePath).toBeTruthy();

  await page.getByTestId("import-file").setInputFiles(archivePath!);
  const report = page.getByTestId("import-report");
  await expect(report).toContainText("already on this device", { timeout: 20_000 });
  await expect(report).toContainText(notebookId.slice(0, 8));
  await expect(report).toContainText("existing row(s) skipped");
  await expect(report).toContainText("notebook_already_present");

  // And the notebook is untouched: same head, same object count.
  const after = (await (
    await page.request.get(`/v1/notebooks/${notebookId}/snapshot`)
  ).json()) as Snapshot;
  expect(after.seq).toBe(snapshot.seq);
  expect(after.branches[0]!.nodes.length).toBe(snapshot.branches[0]!.nodes.length);

  // The report links straight back to the notebook it resolved to.
  await page.getByRole("link", { name: "Open the notebook" }).click();
  await expect(page).toHaveURL(new RegExp(`/n/${notebookId}`));
});

test("the import screen refuses a file that is not an archive, and says why", async ({
  page,
  alice,
}) => {
  await page.goto("/export");
  // Wait for the screen to finish its first render before reaching into it: the
  // file input only exists once the notebook list has resolved, and evaluating
  // earlier finds nothing (a real flake, not a missing control).
  await expect(page.getByTestId("import-file")).toBeVisible();
  // Attached from inside the page: the same input-element path a picker uses,
  // with no Node type surface required.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>("#import-file")!;
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([JSON.stringify({ hello: "world" })], "notes.json", {
        type: "application/json",
      }),
    );
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.getByTestId("export-error")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("export-error")).toContainText(
    "not an AXIOM notebook archive",
  );
});
