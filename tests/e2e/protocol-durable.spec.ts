import { expect, test, type Page } from "@playwright/test";
import { openAccounting, openSeed } from "./open";

/**
 * UX-09 / M7.1 / F09: the protocol is a durable session, not panel state.
 *
 * A draft autosaves with a visible state and is cancellable. Finalizing appends a
 * dated, read-only assessment (assistance, observer, consent, evidence links and
 * time are part of it); amending appends a new one that names the superseded one.
 * Another project shares nothing with it, and an interrupted response cannot
 * leave two records.
 */

const SAVE_STATE = "#protocol-save-state";

async function notebook(page: Page): Promise<{ id: string; branch: string; session: string }> {
  const state = await (await page.request.get("/api/state")).json();
  // The app creates this id on first use; create it the same way if it is not there yet.
  const session = await page.evaluate(() => {
    const key = "axiom-session-id";
    let value = localStorage.getItem(key);
    if (!value) {
      value = crypto.randomUUID();
      localStorage.setItem(key, value);
    }
    return value;
  });
  return { id: state.blueprint.id as string, branch: state.branch.id as string, session };
}

async function openProtocol(page: Page): Promise<void> {
  await page.locator("#open-protocol").click();
  await expect(page.locator("#field-protocol")).toBeVisible();
  await expect(page.locator("#protocol-decision")).toBeEnabled();
}

/** The label says "saved" and no later edit is waiting: safe to reload or close. */
async function settled(page: Page): Promise<void> {
  await expect(page.locator(SAVE_STATE)).toHaveAttribute("data-state", "saved");
  await expect(page.locator(SAVE_STATE)).toHaveAttribute("data-unsaved", "false");
  await expect(page.locator(SAVE_STATE)).toContainText(/Saved draft at \d\d:\d\d/);
}

async function fillSteps(page: Page, decision: string): Promise<void> {
  await page.locator("#protocol-decision").fill(decision);
  await page.locator("#protocol-cases").fill("Ordinary case released; one hold for a receipt.");
  await page.locator("#protocol-cohort").fill("Next ten eligible exceptions, defined before outcomes.");
  await page.locator("#protocol-freeze").fill("The frozen comparison; stop on any unapproved release.");
}

async function markAll(page: Page): Promise<void> {
  for (const element of [
    "payer_or_output",
    "accountable_handoff",
    "binding_constraint",
    "alternative_tradeoff",
  ]) {
    await page.locator(`#rubric-${element}`).check();
  }
}

async function addSource(page: Page, blueprintId: string, title: string): Promise<string> {
  const created = await page.request.post(`/api/blueprints/${blueprintId}/sources`, {
    data: { title, text: "Buyer approval is required before printing.", share_scope: "private" },
  });
  expect(created.ok()).toBeTruthy();
  return (await created.json()).id as string;
}

async function assessments(page: Page, ids: { id: string; session: string }) {
  const response = await page.request.get(
    `/api/blueprints/${ids.id}/protocol-assessments?session_id=${ids.session}`,
  );
  expect(response.ok()).toBeTruthy();
  return (await response.json()).items as Array<Record<string, any>>;
}

test("a draft autosaves, survives a close and a reload, and can be cancelled", async ({ page }) => {
  await openSeed(page);
  const ids = await notebook(page);
  const sourceId = await addSource(page, ids.id, "Estimator profile");
  await openProtocol(page);

  // No save before there is something to save: the label says so.
  await expect(page.locator(SAVE_STATE)).toContainText("Draft not saved yet");

  await fillSteps(page, "Release the duplicate invoice");
  await page.locator("#protocol-observer").fill("R. Okafor");
  await page.locator("#protocol-reviewer-role").selectOption("independent");
  await page.locator("#protocol-consent").selectOption("granted");
  await page.locator("#protocol-assistance-input").fill("told which pool to look at");
  await page.locator("#protocol-assistance-add").click();
  await expect(page.locator("#protocol-assist-count")).toHaveText("1");
  await expect(page.locator(`#protocol-evidence-${sourceId}`)).toBeVisible();
  await page.locator(`#protocol-evidence-${sourceId}`).check();
  // Evidence is private until somebody changes it.
  await expect(page.locator("#protocol-visibility")).toHaveValue("private");
  await settled(page);
  await expect(page.locator("#protocol-wall")).not.toHaveText("not started");
  await expect(page.locator("#protocol-active")).not.toHaveText("not started");

  // The draft is a durable row with the context beside it.
  const stored = await (
    await page.request.get(
      `/api/blueprints/${ids.id}/protocol-session?session_id=${ids.session}`,
    )
  ).json();
  expect(stored.session.autosave).toBe("saved");
  expect(stored.session.context.reviewer_role).toBe("independent");
  expect(stored.session.context.consent).toBe("granted");
  expect(stored.session.context.evidence_visibility).toBe("private");
  const practice = stored.session.practice;
  expect(practice.observer).toBe("R. Okafor");
  expect(practice.assistance).toEqual(["told which pool to look at"]);
  expect(practice.evidence.map((link: { source_id: string }) => link.source_id)).toEqual([sourceId]);
  expect(practice.started_at).toBeTruthy();

  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#field-protocol")).toHaveCount(0);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await openProtocol(page);

  await expect(page.locator("#protocol-decision")).toHaveValue("Release the duplicate invoice");
  await expect(page.locator("#protocol-observer")).toHaveValue("R. Okafor");
  await expect(page.locator("#protocol-reviewer-role")).toHaveValue("independent");
  await expect(page.locator("#protocol-consent")).toHaveValue("granted");
  await expect(page.locator("#protocol-visibility")).toHaveValue("private");
  await expect(page.locator("#protocol-assistance-list")).toContainText("told which pool");
  await expect(page.locator(`#protocol-evidence-${sourceId}`)).toBeChecked();
  await expect(page.locator(SAVE_STATE)).toContainText(/Saved draft at \d\d:\d\d/);

  // Cancelling discards the private draft, after a confirmation.
  await page.locator("#protocol-cancel-draft").click();
  await expect(page.locator("#protocol-discard-confirm")).toBeVisible();
  await page.locator("#protocol-discard-confirm").click();
  await expect(page.locator("#protocol-notice")).toContainText("Draft discarded");
  await expect(page.locator("#protocol-decision")).toHaveValue("");
  await expect(page.locator("#protocol-observer")).toHaveValue("");
  const cancelled = await (
    await page.request.get(
      `/api/blueprints/${ids.id}/protocol-session?session_id=${ids.session}`,
    )
  ).json();
  expect(cancelled.session.draft_state).toBe("cancelled");
  expect(cancelled.session.answers).toEqual({});

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await openProtocol(page);
  await expect(page.locator("#protocol-decision")).toHaveValue("");
  // A new draft after a cancel is saved against the cancelled row's version.
  await page.locator("#protocol-decision").fill("A fresh start");
  await settled(page);
});

test("score, finalize, reopen read-only, isolate by project, then amend", async ({ page }) => {
  await openSeed(page);
  const a = await notebook(page);
  const sourceId = await addSource(page, a.id, "Estimator profile");
  await openProtocol(page);
  await fillSteps(page, "Notebook A decision");
  await page.locator("#protocol-observer").fill("R. Okafor");
  await page.locator("#protocol-reviewer-role").selectOption("practitioner");
  await page.locator("#protocol-assistance-input").fill("hint: look at the receipt pool");
  await page.locator("#protocol-assistance-add").click();
  await page.locator(`#protocol-evidence-${sourceId}`).check();
  await markAll(page);
  await page.locator("#protocol-unanswered").fill("The scaled cohort");
  await page.locator("#protocol-outcome").selectOption("paid pilot proposed");

  // Finalize is offered only for a scored draft.
  await expect(page.locator("#protocol-finalize")).toHaveCount(0);
  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-verdict")).toHaveAttribute("data-passed", "true");
  await page.locator("#protocol-finalize").click();

  const finalized = page.locator("#protocol-finalized");
  await expect(finalized).toBeVisible();
  await expect(finalized).toContainText("Notebook A decision");
  await expect(finalized).toContainText("hint: look at the receipt pool");
  await expect(finalized).toContainText("R. Okafor");
  await expect(finalized).toContainText("Estimator profile");
  await expect(finalized).toContainText("Domain practitioner");
  await expect(finalized).toContainText("Elapsed wall time");
  await expect(finalized).toContainText("Active study time");
  await expect(finalized).toContainText("paid pilot proposed");
  // Read-only: no editable step, no score button.
  await expect(page.locator("#protocol-decision")).toHaveCount(0);
  await expect(page.locator("#protocol-score")).toHaveCount(0);
  const first = await assessments(page, a);
  expect(first).toHaveLength(1);
  expect(first[0].prompts).toEqual(["hint: look at the receipt pool"]);
  expect(first[0].reviewer_role).toBe("practitioner");
  expect(first[0].evidence_visibility).toBe("private");
  const firstId = first[0].id as string;

  // Reload: the finalized assessment is what the panel shows.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-finalized")).toBeVisible();
  await expect(page.locator("#protocol-finalized")).toHaveAttribute("data-assessment-id", firstId);
  await expect(page.locator("#protocol-finalized")).toContainText("R. Okafor");
  await page.getByRole("button", { name: "Close" }).click();

  // Another project: nothing of A is in it.
  await openAccounting(page);
  const b = await notebook(page);
  expect(b.id).not.toBe(a.id);
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-decision")).toBeEnabled();
  await expect(page.locator("#protocol-finalized")).toHaveCount(0);
  await expect(page.locator("#protocol-decision")).toHaveValue("");
  await expect(page.locator("#protocol-observer")).toHaveValue("");
  await expect(page.locator("#protocol-assist-count")).toHaveText("0");
  await expect(page.locator(`#protocol-evidence-${sourceId}`)).toHaveCount(0);
  expect(await assessments(page, b)).toHaveLength(0);
  await page.locator("#protocol-decision").fill("Notebook B decision");
  await settled(page);
  await page.getByRole("button", { name: "Close" }).click();

  // Return to A: its own assessment, attributed to it, with B's draft nowhere.
  await page.locator("#open-projects").click();
  await expect(page.locator("#projects-panel")).toBeVisible();
  await page
    .locator("#project-list li")
    .filter({ hasText: "Shelf labels" })
    .getByRole("button", { name: "Open" })
    .first()
    .click();
  await expect(page.locator(".topbar__title h1")).toContainText("Shelf labels");
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-finalized")).toBeVisible();
  await expect(page.locator("#protocol-finalized")).toHaveAttribute("data-assessment-id", firstId);
  await expect(page.locator("#protocol-finalized")).toContainText("Notebook A decision");
  await expect(page.locator("#field-protocol")).not.toContainText("Notebook B decision");
  const bStored = await (
    await page.request.get(`/api/blueprints/${b.id}/protocol-session?session_id=${b.session}`)
  ).json();
  expect(bStored.session.answers.decision).toBe("Notebook B decision");

  // Amend: a new assessment that names the first; the first stays visible.
  await page.locator("#protocol-amend").click();
  await expect(page.locator("#protocol-amending")).toBeVisible();
  await expect(page.locator("#protocol-decision")).toHaveValue("Notebook A decision");
  await expect(page.locator("#protocol-finalize")).toHaveCount(0);
  await page.locator("#protocol-decision").fill("Notebook A decision, corrected");
  await page.locator("#protocol-score").click();
  await expect(page.locator("#protocol-finalize")).toHaveText("Finalize amendment");
  await page.locator("#protocol-finalize").click();

  await expect(page.locator("#protocol-finalized")).toContainText("Notebook A decision, corrected");
  await expect(page.locator("#protocol-finalized-stamp")).toContainText(`amends ${firstId}`);
  const superseded = page.locator(`#protocol-superseded [data-assessment-id="${firstId}"]`);
  await expect(superseded).toHaveAttribute("data-current", "false");
  await expect(superseded).toContainText("Superseded");
  await superseded.locator("summary").click();
  await expect(superseded).toContainText("Notebook A decision");

  const both = await assessments(page, a);
  expect(both).toHaveLength(2);
  expect(both[0].id).toBe(firstId);
  expect(both[0].current).toBe(false);
  expect(both[0].superseded_by).toBe(both[1].id);
  expect(both[1].supersedes_id).toBe(firstId);
  expect(both[0].answers.decision).toBe("Notebook A decision");
});

test("a lost response to finalize leaves exactly one durable record after the retry", async ({
  page,
}) => {
  await openSeed(page);
  const ids = await notebook(page);
  await openProtocol(page);
  await fillSteps(page, "Interrupted finalize");
  await markAll(page);
  await page.locator("#protocol-score").click();
  await settled(page);

  // The server records the assessment, then the response never reaches the page.
  let interrupted = 0;
  await page.route("**/api/blueprints/*/protocol-assessments", async (route) => {
    if (route.request().method() === "POST" && interrupted === 0) {
      interrupted += 1;
      await route.fetch();
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  await page.locator("#protocol-finalize").click();
  await expect(page.locator("#protocol-error")).toBeVisible();
  await expect(page.locator("#protocol-finalized")).toHaveCount(0);
  expect(interrupted).toBe(1);
  expect(await assessments(page, ids)).toHaveLength(1);

  // The retry carries the same request key, so it returns that record.
  await page.locator("#protocol-finalize").click();
  await expect(page.locator("#protocol-finalized")).toBeVisible();
  const after = await assessments(page, ids);
  expect(after).toHaveLength(1);
  expect(after[0].answers.decision).toBe("Interrupted finalize");
  expect(after[0].supersedes_id).toBeNull();
});

test("a failed draft save says so, retries, and never writes twice", async ({ page }) => {
  await openSeed(page);
  const ids = await notebook(page);
  await openProtocol(page);

  let refused = 0;
  await page.route("**/api/blueprints/*/protocol-session", async (route) => {
    if (route.request().method() === "PUT" && refused === 0) {
      refused += 1;
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  await page.locator("#protocol-decision").fill("Saved only after a retry");
  await expect(page.locator(SAVE_STATE)).toHaveText("Save failed — retry");
  await expect(page.locator("#protocol-retry-save")).toBeVisible();
  const missing = await (
    await page.request.get(`/api/blueprints/${ids.id}/protocol-session?session_id=${ids.session}`)
  ).json();
  expect(missing.session).toBeNull();

  await page.locator("#protocol-retry-save").click();
  await settled(page);
  const stored = await (
    await page.request.get(`/api/blueprints/${ids.id}/protocol-session?session_id=${ids.session}`)
  ).json();
  expect(stored.session.version).toBe(1);
  expect(stored.session.answers.decision).toBe("Saved only after a retry");
});

test("a first save whose response was lost is adopted, not duplicated or refused", async ({
  page,
}) => {
  await openSeed(page);
  const ids = await notebook(page);
  await openProtocol(page);

  let lost = 0;
  await page.route("**/api/blueprints/*/protocol-session", async (route) => {
    if (route.request().method() === "PUT" && lost === 0) {
      lost += 1;
      await route.fetch();
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  await page.locator("#protocol-decision").fill("Row written, response lost");
  await expect(page.locator(SAVE_STATE)).toHaveText("Save failed — retry");
  await page.locator("#protocol-retry-save").click();
  await settled(page);
  const stored = await (
    await page.request.get(`/api/blueprints/${ids.id}/protocol-session?session_id=${ids.session}`)
  ).json();
  expect(stored.session.answers.decision).toBe("Row written, response lost");
  expect(stored.session.version).toBe(1);
});

test("an independent assessor's decision is recorded apart from the self-report and survives a reload", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#predict-button").click();
  await page.locator("#predict-serves").click();
  await page.locator("#assessment-score").selectOption("4");
  await page.locator("#assessment-learner").fill("Lena Learner");
  await page.locator("#record-assessment").click();
  await expect(page.locator("#assessment-status")).toHaveText("recorded");
  const row = page.locator("#assessment-history li[data-assessment]").first();
  const assessmentId = (await row.getAttribute("data-assessment")) as string;
  await expect(row.locator(".self-report")).toContainText("Self-report: score 4");
  await expect(row.locator(".independent-review")).toContainText("No independent decision yet");

  // The learner cannot review their own answer.
  await page.locator(`#assessor-name-${assessmentId}`).fill("lena learner");
  await page.locator(`#assessor-rationale-${assessmentId}`).fill("Looks right to me.");
  await page.locator(`#record-assessor-${assessmentId}`).click();
  await expect(page.locator(`#assessor-error-${assessmentId}`)).toContainText("must not be the learner");

  await page.locator(`#assessor-name-${assessmentId}`).fill("Ravi Reviewer");
  await page.locator(`#assessor-decision-${assessmentId}`).selectOption("rejected");
  await page
    .locator(`#assessor-rationale-${assessmentId}`)
    .fill("The pool named is not the binding one.");
  await page.locator(`#record-assessor-${assessmentId}`).click();
  const standing = page.locator(`#assessor-standing-${assessmentId}`);
  await expect(standing).toContainText("rejected by Ravi Reviewer");
  await expect(standing).toContainText("The pool named is not the binding one.");
  // The learner's own line is unchanged by the review.
  await expect(row.locator(".self-report")).toContainText("score 4");
  await expect(row.locator(".self-report")).not.toContainText("rejected");

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#predict-button").click();
  await page.locator("#predict-serves").click();
  await expect(page.locator(`#assessor-standing-${assessmentId}`)).toContainText(
    "rejected by Ravi Reviewer",
  );
  const state = await (await page.request.get("/api/state")).json();
  const listed = await (
    await page.request.get(`/api/blueprints/${state.blueprint.id}/assessments`)
  ).json();
  const mine = listed.items.find((item: { id: string }) => item.id === assessmentId);
  expect(mine.decisions).toHaveLength(1);
  expect(mine.decisions[0].independence).toBe("checked");
  expect(mine.assessor_decision).toBe("rejected");
});

test("every protocol control has an accessible name and the panel is keyboard reachable", async ({
  page,
}) => {
  await openSeed(page);
  await openProtocol(page);
  const unnamed = await page.locator("#field-protocol").evaluate((root) => {
    const bad: string[] = [];
    for (const element of root.querySelectorAll("input, select, textarea, button")) {
      const control = element as HTMLInputElement;
      const labelled =
        (control.labels && control.labels.length > 0) ||
        control.getAttribute("aria-label") ||
        control.getAttribute("aria-labelledby") ||
        (control.tagName === "BUTTON" && (control.textContent ?? "").trim().length > 0);
      if (!labelled) bad.push(control.id || control.outerHTML.slice(0, 80));
    }
    return bad;
  });
  expect(unnamed).toEqual([]);

  await page.locator("#protocol-decision").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator("#protocol-cases")).toBeFocused();
  // The assistance list is operable without a pointer: type, Enter adds the entry.
  await page.locator("#protocol-assistance-input").fill("pointed at the cutoff rule");
  await page.keyboard.press("Enter");
  await expect(page.locator("#protocol-assistance-list")).toContainText("pointed at the cutoff rule");
});

test("forced colours keep the protocol panel's boundaries and the independent review box visible", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openSeed(page);
  expect(await page.evaluate(() => matchMedia("(forced-colors: active)").matches)).toBe(true);
  await openProtocol(page);
  const practice = await page.locator("#protocol-practice").evaluate((el) => {
    const style = getComputedStyle(el);
    return { width: parseFloat(style.borderTopWidth), color: style.borderTopColor };
  });
  expect(practice.width).toBeGreaterThanOrEqual(1);
  expect(practice.color).not.toBe("rgba(0, 0, 0, 0)");
  const status = await page.locator(SAVE_STATE).evaluate((el) => {
    const style = getComputedStyle(el);
    return { color: style.color, background: getComputedStyle(el.closest("#field-protocol")!).backgroundColor };
  });
  expect(status.color).not.toBe(status.background);
  await page.getByRole("button", { name: "Close" }).click();

  // The independent review box keeps a border in forced colours as well.
  await page.locator("#predict-button").click();
  await page.locator("#predict-serves").click();
  await page.locator("#record-assessment").click();
  await expect(page.locator("#assessment-status")).toHaveText("recorded");
  const box = await page
    .locator("#assessment-history .independent-review")
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      return { width: parseFloat(style.borderTopWidth), color: style.borderTopColor };
    });
  expect(box.width).toBeGreaterThanOrEqual(1);
  expect(box.color).not.toBe("rgba(0, 0, 0, 0)");
});

test("a finalized answer on one branch never appears on another branch of the same notebook", async ({
  page,
}) => {
  await openSeed(page);
  const ids = await notebook(page);
  await openProtocol(page);
  await fillSteps(page, "Baseline branch decision");
  await markAll(page);
  await page.locator("#protocol-score").click();
  await page.locator("#protocol-finalize").click();
  await expect(page.locator("#protocol-finalized")).toContainText("Baseline branch decision");
  await page.getByRole("button", { name: "Close" }).click();
  await expect(page.locator("#field-protocol")).toHaveCount(0);

  // Fork: the new branch is a different case with its own, empty draft.
  await page.locator("#fork-name").fill("Other case");
  await page.locator("#fork-button").click();
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await expect
    .poll(() => page.locator("#branch-select").inputValue())
    .not.toBe(ids.branch);
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-decision")).toBeEnabled();
  await expect(page.locator("#protocol-finalized")).toHaveCount(0);
  await expect(page.locator("#protocol-decision")).toHaveValue("");
  await page.locator("#protocol-decision").fill("Fork branch draft");
  await settled(page);
  await page.getByRole("button", { name: "Close" }).click();

  // Back on the baseline: its finalized answer, and nothing of the fork's draft.
  await page.locator("#branch-select").selectOption(ids.branch);
  await expect(page.locator("#save-state")).toHaveText("Saved");
  await page.locator("#open-protocol").click();
  await expect(page.locator("#protocol-finalized")).toContainText("Baseline branch decision");
  await expect(page.locator("#field-protocol")).not.toContainText("Fork branch draft");
});
