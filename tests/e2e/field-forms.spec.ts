import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W9: the field forms for the gaps the first field notes found (G1-G8). The first-day pass is read
 * from a linked, graded assessment; a buyer's cash receipt is recorded in the browser and picked by a
 * paid destination proof; a typed measurement can be verified; a rehearsal participant never counts.
 */

async function openField(page: Page): Promise<{ blueprintId: string; branchId: string }> {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  await page.locator("#open-field-records").click();
  await expect(page.locator("#field-records")).toBeVisible();
  await page.locator("#field-recorder").fill("Ana");
  return { blueprintId: state.blueprint.id as string, branchId: state.branch.id as string };
}

async function fixCohort(page: Page, kind: string, name: string, delay?: string) {
  await page.locator("#cohort-kind").selectOption(kind);
  await page.locator("#cohort-name").fill(name);
  await page.locator("#cohort-eligibility").fill("Finance staff who have not seen the AP pack");
  await page.locator("#cohort-definition").fill("Everyone invited for the December session");
  await page.locator("#cohort-window").fill("One day, then a return after the declared delay");
  if (delay) await page.locator("#cohort-delay").fill(delay);
  await page.locator("#cohort-grader").fill("An independent reviewer, not the recorder");
  await page.locator("#cohort-criteria").fill("At least 4 of 5 unaided with the binding constraint correct");
  await page.locator("#cohort-submit").click();
  await expect(page.locator("#field-notice")).toContainText("Cohort fixed");
}

async function enrol(page: Page, cohortName: string, role: string, label: string, rehearsal = false) {
  await page.locator("#enrol-cohort").selectOption({ label: cohortName });
  await page.locator("#enrol-role").selectOption(role);
  await page.locator("#enrol-label").fill(label);
  await page.locator("#enrol-consent").selectOption("granted");
  await page.locator("#enrol-scope").fill("Answers and timings are recorded to score the session.");
  if (rehearsal) await page.locator("#enrol-synthetic").check();
  await page.locator("#enrol-submit").click();
  await expect(page.locator("[data-enrolment]").filter({ hasText: new RegExp(`^${label} · `) })).toBeVisible();
}

/** A human marked the case: all five unaided, so it passes the 4/5 rule. */
async function gradedAssessment(
  page: Page, blueprintId: string, branchId: string, caseKey: string, session: string, day: string,
) {
  const marks = ["payer_or_output", "accountable_handoff", "binding_constraint", "alternative_tradeoff", "reversing_observation"].map(
    (element) => ({ element, unaided: true, note: "" }),
  );
  const saved = await page.request.put(`/api/blueprints/${blueprintId}/protocol-session`, {
    data: {
      session_id: session,
      branch_id: branchId,
      case_key: caseKey,
      answers: { decision: "One real decision" },
      marks: {},
      notes: {},
      unanswered: "",
      next_evidence: "Next export",
      outcome: "not yet observed",
      record: { passed: true, unanswered: "", nextEvidence: "", marks },
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  const finalized = await page.request.post(`/api/blueprints/${blueprintId}/protocol-assessments`, {
    data: {
      session_id: session,
      case_key: caseKey,
      branch_id: branchId,
      reviewer_role: "independent",
      observed_at: day + "T12:00:00Z",
      consent: "granted",
      evidence_visibility: "private",
      prompts: ["Explain the decision"],
    },
  });
  expect(finalized.ok(), await finalized.text()).toBeTruthy();
  return (await finalized.json()).id as string;
}

async function reopen(page: Page, tab: string) {
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-field-records").click();
  await page.locator("#field-recorder").fill("Ana");
  await page.locator(`#field-tab-${tab}`).click();
}

test("a first day with a linked assessment, pretest, confidence and clock times is counted as a pass, and a rehearsal learner is not", async ({
  page,
}) => {
  const { blueprintId, branchId } = await openField(page);
  await fixCohort(page, "learning", "December first day", "7");
  await enrol(page, "December first day", "learner", "L1");
  await enrol(page, "December first day", "learner", "RL", true);

  const pretest = await page.request.post(`/api/blueprints/${blueprintId}/assessments`, {
    data: {
      session_id: "w9-pretest",
      learner: "L1",
      case_key: "case-a",
      question: "Before the example, what limits the day?",
      answer: "serves",
      score: 2,
      binding_correct: false,
      revision: 1,
      help_used: [],
    },
  });
  expect(pretest.ok(), await pretest.text()).toBeTruthy();
  // The report is dated by the server, not the machine displaying the page.
  // A pretest taken on the same date is valid; a future first day is not counted yet.
  const studyDate = (await pretest.json()).created_at.slice(0, 10);
  const realGrade = await gradedAssessment(page, blueprintId, branchId, "case-a", "w9-first-day", studyDate);
  const rehearsalGrade = await gradedAssessment(page, blueprintId, branchId, "case-a", "w9-rehearsal", studyDate);
  expect(rehearsalGrade).not.toBe(realGrade);

  await page.locator("#field-tab-sessions").click();
  await page.locator("#fd-person").selectOption({ label: "L1 (learner)" });
  await page.locator("#fd-case").fill("case-a");
  await page.locator("#fd-started").fill(studyDate);

  // A half-given clock pair is announced and blocks the button; a backwards pair is too.
  await page.locator("#fd-omissions").fill("Skipped the cost step");
  await page.locator("#fd-clock-start").fill("09:30");
  await expect(page.locator("#fd-clock-problem")).toContainText("both the clock start and the clock end");
  await expect(page.locator("#fd-submit")).toBeDisabled();
  await page.locator("#fd-clock-end").fill("09:00");
  await expect(page.locator("#fd-clock-problem")).toContainText("ends before it starts");
  await page.locator("#fd-clock-end").fill("13:05");
  await expect(page.locator("#fd-clock-problem")).toHaveCount(0);

  // The graded assessment and the pretest are offered for the case typed above, never typed in.
  await expect(page.locator("#fd-assessment option")).toHaveCount(3);
  await expect(page.locator("#fd-pretest option")).toHaveCount(2);
  await page.locator("#fd-assessment").selectOption(realGrade);
  await page.locator("#fd-pretest").selectOption({ index: 1 });
  await page.locator("#fd-confidence").fill("101");
  await expect(page.locator("#fd-confidence-problem")).toContainText("0 to 100");
  await expect(page.locator("#fd-submit")).toBeDisabled();
  await page.locator("#fd-confidence").fill("70");
  await page.locator("#fd-submit").click();
  await expect(page.locator("#field-notice")).toContainText("First-day session recorded");

  // The rehearsal learner's day is recorded and listed, but adds nothing to a count.
  await page.locator("#fd-person").selectOption({ label: "RL (learner)" });
  await page.locator("#fd-case").fill("case-a");
  await page.locator("#fd-started").fill(studyDate);
  await page.locator("#fd-omissions").fill("Rehearsal run");
  await page.locator("#fd-assessment").selectOption(rehearsalGrade);
  await page.locator("#fd-submit").click();
  await expect(page.locator("#field-notice")).toContainText("First-day session recorded");

  await page.locator("#field-tab-counts").click();
  const day = page.locator("[data-first-day]").filter({ hasText: "Learner confidence 70 of 100" });
  await expect(day).toContainText("passed");
  await expect(day).toContainText("Held " + studyDate + " 09:30-13:05");
  await expect(day).toContainText("Pretest recorded (score 2)");
  const report = page.locator("[data-cohort-report]").filter({ hasText: "December first day" });
  await expect(report.locator('[data-line="first_day_recorded"]')).toHaveText("1 first-day session(s) recorded");
  await expect(report.locator('[data-line="first_day_passes"]')).toContainText("1 of 1");
  await expect(report.locator('[data-line="first_day_passes_assessed"]')).toContainText("1 of 1");

  const field = await (await page.request.get(`/api/blueprints/${blueprintId}/field`)).json();
  const linked = field.first_day.find((entry: { learner_confidence: number | null }) => entry.learner_confidence === 70);
  expect(field.first_day).toHaveLength(2);
  expect(linked.protocol_assessment_id).toBe(realGrade);
  expect(field.first_day).toContainEqual(expect.objectContaining({ protocol_assessment_id: rehearsalGrade }));
  expect(linked.pretest.score).toBe(2);
  expect([linked.started_clock, linked.ended_clock]).toEqual(["09:30", "13:05"]);
  const cohort = field.denominators.cohorts.find((entry: { cohort: { kind: string } }) => entry.cohort.kind === "learning");
  expect(cohort.rehearsal_excluded).toBe(1);
  expect(cohort.first_day.unaided_passes).toBe(1);
});

test("a cash receipt recorded in the browser is the record a paid destination proof picks", async ({ page }) => {
  const { blueprintId } = await openField(page);
  const post = async (path: string, data: Record<string, unknown>) => {
    const response = await page.request.post(path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  const source = async (title: string) => (await post(`/api/blueprints/${blueprintId}/sources`, { title, text: `${title}: a redacted artifact.` })).id;
  // The chain up to the invoice is the buyer's; the form records the receipt, which needs its own evidence.
  const orderSource = await source("Signed order");
  const invoiceSource = await source("Invoice 1042");
  await source("Bank settlement line");
  const refundSource = await source("Refund advice");
  const step = async (engagement: string | null, kind: string, extra: Record<string, unknown> = {}) =>
    post(`/api/blueprints/${blueprintId}/artifacts`, {
      track: "buyer",
      engagement_id: engagement,
      kind,
      scope: "Pilot for the AP exception queue · counterparty: buyer",
      evidence_label: "Call notes",
      ...extra,
    });
  let chain = await step(null, "customer_problem");
  chain = await step(chain.id, "sample_shared");
  chain = await step(chain.id, "scoped_offer", { amount_minor: "240000", currency: "CAD" });
  chain = await step(chain.id, "signed_order", { evidence_source_id: orderSource, amount_minor: "240000", currency: "CAD" });
  chain = await step(chain.id, "invoice", {
    evidence_source_id: invoiceSource,
    amount_minor: "240000",
    currency: "CAD",
    occurred_on: "2026-12-01",
  });

  await reopen(page, "roster");
  await fixCohort(page, "destination", "Pilots");
  await enrol(page, "Pilots", "buyer", "BY");
  await page.locator("#field-tab-sessions").click();

  // Before the receipt exists the proof has nothing to pick, and says where to record it.
  await page.locator("#dp-person").selectOption({ label: "BY (buyer)" });
  await page.locator("#dp-destination").selectOption("pilot");
  await page.locator("#dp-outcome").selectOption("paid");
  await expect(page.locator("#dp-artifact option")).toHaveCount(1);
  await expect(page.locator("#dp-artifact")).toContainText("record it in the commercial record form");
  await expect(page.locator("#dp-submit")).toBeDisabled();

  // The form continues the buyer's chain with the receipt: amount, event date, counterparty role, evidence.
  await page.locator("#ca-engagement").selectOption({ index: 1 });
  await expect(page.locator("#ca-kind option")).toHaveText(["Cash receipt"]);
  await page.locator("#ca-subject").fill("Pilot for the AP exception queue");
  await page.locator("#ca-counterparty").fill("buyer");
  await expect(page.locator("#ca-problem")).toContainText("day");
  await page.locator("#ca-on").fill("2026-12-08");
  await page.locator("#ca-amount").fill("2400");
  await expect(page.locator("#ca-problem")).toContainText("source");
  await page.locator("#ca-source").selectOption({ label: "Bank settlement line v1" });
  await page.locator("#ca-locator").fill("Statement line 4, 8 Dec");
  await expect(page.locator("#ca-problem")).toHaveCount(0);
  await page.locator("#ca-submit").click();
  await expect(page.locator("#field-notice")).toContainText("Commercial record saved");
  await expect(page.locator('[data-artifact][data-kind="cash_receipt"]')).toContainText("CAD 2,400");

  // A later refund joins the chain; a record chosen for "paid" is not carried over to "refunded".
  await step(chain.id, "refund", {
    evidence_source_id: refundSource,
    amount_minor: "10000",
    currency: "CAD",
    occurred_on: "2026-12-09",
  });
  await reopen(page, "sessions");
  await page.locator("#dp-person").selectOption({ label: "BY (buyer)" });
  await page.locator("#dp-destination").selectOption("pilot");
  await page.locator("#dp-outcome").selectOption("paid");
  await page.locator("#dp-on").fill("2026-12-08");
  await page.locator("#dp-artifact").selectOption({ index: 1 });
  await expect(page.locator("#dp-submit")).toBeEnabled();
  await page.locator("#dp-outcome").selectOption("refunded");
  await expect(page.locator("#dp-artifact")).toHaveValue("");
  await expect(page.locator("#dp-submit")).toBeDisabled();
  await page.locator("#dp-artifact").selectOption({ index: 1 });
  await expect(page.locator("#dp-submit")).toBeEnabled();
  await page.locator("#dp-outcome").selectOption("paid");
  await expect(page.locator("#dp-artifact")).toHaveValue("");
  await expect(page.locator("#dp-submit")).toBeDisabled();

  // The server's rule stands: the proof picks the receipt, not the invoice, and reads the amount from it.
  await expect(page.locator("#dp-artifact option")).toHaveCount(2);
  await page.locator("#dp-artifact").selectOption({ index: 1 });
  await page.locator("#dp-on").fill("2026-12-08");
  await page.locator("#dp-clock-start").fill("16:10");
  await page.locator("#dp-clock-end").fill("16:25");
  await page.locator("#dp-submit").click();
  await expect(page.locator("#field-notice")).toContainText("Destination proof recorded");

  // A rehearsal receipt states no real money and is never offered to a real buyer.
  await page.locator("#ca-engagement").selectOption("");
  await page.locator("#ca-subject").fill("Rehearsal chain");
  await page.locator("#ca-counterparty").fill("buyer");
  await page.locator("#ca-locator").fill("Rehearsal notes");
  await page.locator("#ca-synthetic").check();
  await expect(page.locator("#ca-synthetic-note")).toContainText("never counts as cash");
  await page.locator("#ca-submit").click();
  await expect(page.locator("#field-notice")).toContainText("states no real money");

  await page.locator("#field-tab-counts").click();
  const proof = page.locator('[data-proof][data-outcome="paid"]');
  await expect(proof).toHaveCount(1);
  await expect(proof).toContainText("CAD 240000 minor units");
  await expect(proof).toContainText("16:10-16:25");

  const field = await (await page.request.get(`/api/blueprints/${blueprintId}/field`)).json();
  expect(field.destination_proofs[0].commercial_artifact_kind).toBe("cash_receipt");
  expect(field.denominators.pilots.synthetic_excluded).toBe(1);
  expect(field.denominators.cash.find((row: { period: string }) => row.period === "2026-12").collected_minor).toBe("240000");
});

test("a typed trial measurement with its source row can be verified by an independent reviewer; the free-text box stays a historical report", async ({
  page,
}) => {
  const { blueprintId } = await openField(page);
  const post = async (path: string, data: Record<string, unknown>) => {
    const response = await page.request.post(path, { data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  };
  await post(`/api/blueprints/${blueprintId}/sources`, { title: "Release log", text: "Twelve of 150 cases reopened." });
  const trial = await post(`/api/blueprints/${blueprintId}/trials`, {
    basis: "synthetic_example",
    owner_role: "AP lead",
    question: "Does earlier receipt matching reduce reopened cases?",
    excluded: "",
    eligible: "Duplicate-flag exceptions",
    sample_rule: "Next consecutive eligible cases",
    prediction: "Reopened cases fall.",
    rival: "The supplier reply arrives after the cutoff.",
    measures: ["reopened"],
    stop_if: "Any unapproved release",
  });

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-trials").click();
  const id = trial.id as string;

  // The free-text box stays a report of what was said; the figure that can be verified is typed below.
  await expect(page.locator(`#trial-measure-${id}`)).toContainText("historical report");
  await expect(page.locator(`#trial-measure-${id}`)).toContainText("cannot be verified");

  // Define the measure, then record the figure with its source row and the day it was observed.
  await page.locator(`#trial-measure-${id} summary`).click();
  await page.locator(`#tm-def-key-${id}`).fill("reopened_cases");
  await page.locator(`#tm-def-pop-${id}`).fill("Exceptions released in the fortnight");
  await page.locator(`#tm-def-inc-${id}`).fill("Cases reopened within seven days");
  await page.locator(`#tm-def-win-${id}`).fill("Fortnight to 7 December");
  await page.locator(`#tm-def-submit-${id}`).click();
  await expect(page.locator(`#tm-notice-${id}`)).toContainText("Definition saved");
  await expect(page.locator(`#tm-definition-${id}`)).not.toHaveValue("");

  await expect(page.locator(`#tm-problem-${id}`)).toContainText("numerator");
  await page.locator(`#tm-numerator-${id}`).fill("12");
  await page.locator(`#tm-denominator-${id}`).fill("0");
  await expect(page.locator(`#tm-problem-${id}`)).toContainText("denominator");
  await page.locator(`#tm-denominator-${id}`).fill("150");
  await page.locator(`#tm-on-${id}`).fill("2026-12-07");
  await page.locator(`#tm-source-${id}`).selectOption({ label: "Release log v1" });
  await page.locator(`#tm-locator-${id}`).fill("row 14");
  await page.locator(`#tm-limits-${id}`).fill("One site, one fortnight, no comparator");
  await page.locator(`#tm-recorder-${id}`).fill("Ana");
  await expect(page.locator(`#tm-problem-${id}`)).toHaveCount(0);
  await page.locator(`#tm-submit-${id}`).click();
  await expect(page.locator(`#tm-notice-${id}`)).toContainText("Typed measurement recorded");
  const item = page.locator(`#tm-list-${id} [data-measurement]`);
  await expect(item).toContainText("12 of 150");
  await expect(item).toContainText("source row row 14");
  await expect(item).toHaveAttribute("data-verified", "no");

  // The recorder cannot verify their own figure; a different reviewer who reproduces it can.
  const measurementId = (await item.getAttribute("data-measurement")) as string;
  await page.locator(`#tm-reviewer-${measurementId}`).fill("Ana");
  await page.locator(`#tm-repro-num-${measurementId}`).fill("12");
  await page.locator(`#tm-repro-den-${measurementId}`).fill("150");
  await page.locator(`#tm-verify-${measurementId}`).click();
  await expect(page.locator(`#tm-error-${id}`)).toBeVisible();
  await page.locator(`#tm-reviewer-${measurementId}`).fill("Priya Nair");
  await page.locator(`#tm-verify-${measurementId}`).click();
  await expect(item).toHaveAttribute("data-verified", "yes");
  await expect(item).toContainText("verified by Priya Nair");
});

test("a usability session keeps its clock times, per-task times and the artifact the participant produced", async ({ page }) => {
  const { blueprintId } = await openField(page);
  await fixCohort(page, "usability", "Usability round");
  await enrol(page, "Usability round", "usability_participant", "UL");
  await page.locator("#field-tab-usability").click();
  await page.locator("#usability-enrolment").selectOption({ label: "UL (usability participant)" });
  await page.locator("#usability-familiarity").fill("Never used a process-mapping tool");
  await page.locator("#usability-device").fill("Laptop, Chrome");
  await page.locator("#usability-accommodations").fill("none");
  await page.locator("#usability-version").fill("4.0.0+w9");
  await page.locator("#usability-start").fill("2026-12-04");
  await page.locator("#usability-clock-start").fill("09:00");
  await page.locator("#usability-clock-end").fill("09:52");
  await page.locator("#usability-artifact").fill("export:packet-2026-12-04.pdf");
  await page.locator("#task-find_bottleneck-result").selectOption("completed");
  await page.locator("#task-find_bottleneck-start").fill("00:10");
  await page.locator("#task-find_bottleneck-end").fill("00:05");
  await expect(page.locator("#task-find_bottleneck-time-problem")).toContainText("ends before it starts");
  await expect(page.locator("#usability-submit")).toBeDisabled();
  await page.locator("#task-find_bottleneck-end").fill("04:30");
  await page.locator("#usability-submit").click();
  await expect(page.locator("#field-notice")).toContainText("Session recorded");
  const session = page.locator("[data-usability-session]");
  await expect(session).toContainText("2026-12-04 09:00-09:52");
  await expect(session).toContainText("artifact: export:packet-2026-12-04.pdf");
  await expect(session).toContainText("find bottleneck: completed (00:10 to 04:30)");

  const field = await (await page.request.get(`/api/blueprints/${blueprintId}/field`)).json();
  expect(field.usability[0].artifact_ref).toBe("export:packet-2026-12-04.pdf");
  expect(field.usability[0].tasks.find((task: { task_key: string }) => task.task_key === "find_bottleneck").ended_at).toBe("04:30");
});
