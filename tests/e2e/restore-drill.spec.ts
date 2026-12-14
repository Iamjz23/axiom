import { visitProof } from "./proof";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "@playwright/test";

/**
 * Handbook 8, step 6 of the restore drill: "Close the drill by opening the
 * restored project in the UI and tracing an original case, editing a fork,
 * reproducing a known run, verifying a withheld export and reopening a protocol
 * session. Record the observed time, data cutoff and any lost/reconciled edits."
 *
 * The restored file comes from `scripts/restore_drill.py --prepare-ui`: the saved
 * schema-13 release fixture, migrated, seeded, backed up with the shipped command
 * and restored into a fresh path. This spec starts its OWN server on that file
 * (never the shared test server) and drives the built client against it.
 *
 * With AXIOM_DRILL_RECORD=1 the result is written to docs/v4/restore-drill-ui.json,
 * which `scripts/restore_drill.py` reads before it will call the drill closed.
 */

const PORT = Number(process.env.AXIOM_DRILL_PORT ?? 8031);
const ORIGIN = `http://127.0.0.1:${PORT}`;

let server: ChildProcess | null = null;
let manifest: {
  restored: string;
  data_cutoff: string;
  post_cutoff_edits: { lost: number; reconciled: number; live_rev: number; restored_rev: number };
  code_digest: string;
  journey: { blueprint: string; baseline: string; fork: string; run: string; protocol_session: string };
};
let work = "";

function git(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: process.cwd(), encoding: "utf8" }).trim();
  } catch {
    return "unavailable";
  }
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  work = mkdtempSync(join(tmpdir(), "axiom-restore-drill-"));
  const output = execFileSync(
    "uv",
    ["run", "--project", "api", "python", "scripts/restore_drill.py", "--prepare-ui", work],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  manifest = JSON.parse(output.trim().split("\n").pop() ?? "{}");
  server = spawn(
    "uv",
    ["run", "--project", "api", "python", "-m", "axiom", "serve", "--port", String(PORT), "--log-level", "warning"],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        AXIOM_DB: manifest.restored,
        AXIOM_DATA_DIR: work,
        AXIOM_WEB_DIST: process.env.AXIOM_WEB_DIST ?? resolve(process.cwd(), "web", "dist"),
      },
      stdio: "ignore",
    },
  );
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const response = await fetch(`${ORIGIN}/api/health`);
      if (response.ok) break;
    } catch {
      // not up yet
    }
    if (Date.now() > deadline) throw new Error("the restored-database server did not start");
    await new Promise((finish) => setTimeout(finish, 500));
  }
});

test.afterAll(() => {
  if (!server?.pid) return;
  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } catch {
      // already gone
    }
  } else {
    server.kill();
  }
});

test("the restored project opens, traces, forks, replays, withholds and reopens a session", async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const started = Date.now();
  const steps: Record<string, boolean> = {};
  await page.addInitScript((sessionId) => {
    localStorage.setItem("axiom-session-id", sessionId);
  }, manifest.journey.protocol_session);

  const branchOf = (id: string) =>
    page.evaluate(async (branch) => (await (await fetch(`/api/branches/${branch}`)).json()), id);
  const runsOf = () =>
    page.evaluate(async (blueprint) => {
      const response = await fetch(`/api/blueprints/${blueprint}/decision-runs`);
      return (await response.json()).items;
    }, manifest.journey.blueprint);

  // 1. Open the restored project: the saved schema-13 renewal board, upgraded.
  await visitProof(page, ORIGIN + "/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await expect(page.locator("#save-state")).toContainText("Saved");
  await expect(page.locator("body")).toContainText("Renewal quotes");
  await expect(page.locator("#branch-select")).toHaveValue(manifest.journey.baseline);
  await expect(page.getByText("Saved, revision 3")).toBeVisible();
  steps.open_project = true;

  // 2. Trace an original case: the baseline as it was before the migration.
  await page.locator("#open-trace").click();
  await expect(page.locator("#trace-panel")).toBeVisible();
  await expect(page.locator("#trace-request")).toContainText("Renewal quotes");
  await expect(page.locator("#trace-panel")).toContainText("Estimate and check");
  await expect(page.locator("#trace-unverified")).toContainText("buyer deadline");
  await page.keyboard.press("Escape");
  await expect(page.locator("#trace-panel")).toBeHidden();
  steps.trace_original_case = true;

  // 3. Edit the fork. The restore is as of the cutoff: the fork's later live edit
  //    is not here, and the journey does not pretend it is.
  const runsBefore = await runsOf();
  expect(runsBefore).toHaveLength(1);
  await page.selectOption("#branch-select", manifest.journey.fork);
  await expect(page.locator("#branch-select")).toHaveValue(manifest.journey.fork);
  const forkBefore = await branchOf(manifest.journey.fork);
  expect(forkBefore.rev).toBe(manifest.post_cutoff_edits.restored_rev);
  expect(forkBefore.rev).toBeLessThan(manifest.post_cutoff_edits.live_rev);
  await page.getByRole("article", { name: /Process: Estimate and check/ }).click();
  await expect(page.locator("#field-active-minutes")).toHaveValue("5");
  await page.locator("#field-active-minutes").fill("6");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  const forkAfter = await branchOf(manifest.journey.fork);
  expect(forkAfter.rev).toBe(forkBefore.rev + 1);
  const edited = forkAfter.graph.nodes.find(
    (node: { data: { family: string } }) => node.data.family === "process",
  );
  expect(edited.data.activeSeconds).toBe(360);
  steps.edit_fork = true;

  // 4. Reproduce the known run: replay it and read the label the runner gives it.
  await page.locator("#compare-button").click();
  await expect(page.locator("#compare-panel")).toBeVisible();
  await page.selectOption("#compare-left", manifest.journey.baseline);
  const runRow = page.locator(`[data-run="${manifest.journey.run}"]`);
  await expect(runRow).toBeVisible();
  await page.locator(`#replay-${manifest.journey.run}`).click();
  await expect(runRow).toContainText("verified by local replay");
  const runsAfter = await runsOf();
  expect(runsAfter).toHaveLength(1);
  expect(runsAfter[0].verification_status).toBe("verified");
  expect(runsAfter[0].verification.replay_digest).toBe(runsAfter[0].verification.output_digest);
  // The recorded verdict is what it was: the replay did not rewrite it.
  expect(runsAfter[0].output).toEqual(runsBefore[0].output);
  expect(runsAfter[0].input_fingerprint).toBe(runsBefore[0].input_fingerprint);
  await page.getByRole("button", { name: "Close" }).click();
  steps.reproduce_known_run = true;

  // 5. The withheld export stays withheld: the memo is private, so the page and
  //    the downloaded bytes carry no modeled quantity and none of its text.
  await page.locator("#open-export").click();
  await expect(page.locator("#export-preview")).toContainText("withheld");
  await expect(page.locator("#export-preview")).toContainText("The modeled quantities are withheld");
  await expect(page.locator("#export-preview")).not.toContainText("last refreshed");
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#download-markdown").click();
  const download = await downloadPromise;
  const exported = readFileSync((await download.path()) as string, "utf8");
  expect(exported).toContain("withheld");
  expect(exported).not.toContain("last refreshed");
  expect(exported).not.toContain("CAD 120");
  await page.keyboard.press("Escape");
  steps.withheld_export_stays_withheld = true;

  // 6. Reopen the protocol session saved before the backup.
  await page.selectOption("#branch-select", manifest.journey.baseline);
  await expect(page.locator("#branch-select")).toHaveValue(manifest.journey.baseline);
  await page.locator("#open-protocol").click();
  await expect(page.locator("#field-protocol")).toBeVisible();
  await expect(page.locator("#protocol-decision")).toHaveValue(
    "Hold the renewal fee until it is declared",
  );
  steps.reopen_protocol_session = true;

  const observedMs = Date.now() - started;
  const record = {
    recorded_at: new Date().toISOString(),
    observed_ms: observedMs,
    data_cutoff: manifest.data_cutoff,
    edits: {
      lost: manifest.post_cutoff_edits.lost,
      reconciled: manifest.post_cutoff_edits.reconciled,
      note: "one fork save made on the live file after the backup is absent from the restore; it is kept in the separate post-upgrade copy for deliberate replay and was not reconciled",
    },
    code: {
      commit: git(["rev-parse", "HEAD"]),
      dirty: git(["status", "--porcelain"]) !== "",
      input_digest_sha256: manifest.code_digest,
      note: "digest over the files that determine the UI close (api/axiom/drills.py ui_input_files); a record whose digest differs from the current tree reopens drill step 6",
    },
    steps,
    browser: `${browser.browserType().name()} ${browser.version()}`,
    restored_schema_note: "saved schema-13 release fixture, migrated, seeded, backed up and restored",
  };
  const target = process.env.AXIOM_DRILL_RECORD
    ? resolve(process.cwd(), "docs", "v4", "restore-drill-ui.json")
    : resolve(process.cwd(), "test-results", "restore-drill-ui.json");
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, JSON.stringify(record, null, 2) + "\n", "utf8");
  console.log(`restore drill UI close: ${observedMs} ms, recorded to ${target}`);
});
