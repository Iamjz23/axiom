import { expect, test, type Page } from "@playwright/test";
import { openSeed } from "./open";

/**
 * W3d field scaffolding (D-24, D-47, D-70). WRITTEN, NOT YET RUN in this environment.
 *
 * The room work of the human-study runbook is done by people; the app records it. These
 * journeys check what the app must record and refuse: consent first, a cohort fixed before
 * anyone is enrolled, the interview record (M2.1, M2.4), the usability-session instrument
 * (UX-11) that cannot claim a completion its tasks do not show, and denominators that keep
 * the refusal and the person who did not return.
 */
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

async function openField(page: Page): Promise<string> {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  await page.locator("#open-field-records").click();
  await expect(page.locator("#field-records")).toBeVisible();
  await page.locator("#field-recorder").fill("Ana");
  return state.blueprint.id as string;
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

async function enrol(page: Page, cohortName: string, role: string, label: string, consent = "granted") {
  await page.locator("#enrol-cohort").selectOption({ label: cohortName });
  await page.locator("#enrol-role").selectOption(role);
  await page.locator("#enrol-label").fill(label);
  await page.locator("#enrol-consent").selectOption(consent);
  if (consent === "granted") await page.locator("#enrol-scope").fill("Answers and timings are recorded to score the session.");
  await page.locator("#enrol-submit").click();
  await expect(page.locator(`[data-enrolment]`).filter({ hasText: new RegExp(`^${label} · `) })).toBeVisible();
}

test("a refusal is recorded and counted but no interview can be recorded for it", async ({ page }) => {
  await openField(page);
  await fixCohort(page, "interview", "AP decision interview");
  await enrol(page, "AP decision interview", "operator", "JD", "declined");
  await expect(page.locator('[data-enrolment][data-consent="declined"]')).toHaveCount(1);

  await page.locator("#field-tab-interview").click();
  await page.locator("#interview-enrolment").selectOption({ index: 1 });
  await expect(page.locator("#interview-consent-note")).toContainText("refusal stays counted");
  await expect(page.locator("#interview-submit")).toBeDisabled();

  await page.locator("#field-tab-counts").click();
  await expect(page.locator('[data-line="refused"]')).toHaveText("1 refused");
  await expect(page.locator('[data-line="enrolled"]')).toHaveText("0 enrolled");
});

test("the decision interview walks a case to its artifact, owner and disposition, and keeps two accounts", async ({ page }) => {
  const blueprintId = await openField(page);
  await fixCohort(page, "interview", "AP decision interview");
  await enrol(page, "AP decision interview", "operator", "JD");
  await enrol(page, "AP decision interview", "lead", "MK");

  await page.locator("#field-tab-interview").click();
  await page.locator("#interview-enrolment").selectOption({ label: "JD (operator)" });
  await page.locator("#interview-at").fill("2026-12-02");
  await page.locator("#interview-period-start").fill("2026-10-01");
  await page.locator("#interview-period-end").fill("2026-11-30");
  await page.locator("#interview-costly").fill("Clerk minutes on duplicate checks");
  await page.locator("#interview-stop-errors").fill("A duplicate payment");

  await page.locator("#case-kind").selectOption("last_ordinary_release");
  await page.locator("#case-ref").fill("inv-1042");
  await page.locator("#case-artifact-label").fill("Release email, filed by the clerk");
  await page.locator("#case-artifact-date").fill("2026-11-27");
  await page.locator("#case-owner").fill("AP lead");
  await page.locator("#case-disposition").fill("released");
  await page.locator("#case-add").click();

  await page.locator("#case-kind").selectOption("last_hold");
  await page.locator("#case-ref").fill("inv-1077");
  await page.locator("#case-artifact-label").fill("Hold note on paper");
  await page.locator("#case-artifact-date").fill("2026-11-20");
  await page.locator("#case-owner").fill("AP lead");
  await page.locator("#case-disposition").fill("held");
  await page.locator("#case-override").fill("CFO");
  await page.locator("#case-add").click();

  await page.locator("#case-kind").selectOption("contrary_example");
  await page.locator("#case-basis").selectOption("reported_practice");
  await page.locator("#case-ref").fill("usual practice");
  await page.locator("#case-practice").fill("We usually release on the third match");
  await page.locator("#case-add").click();
  await expect(page.locator("[data-pending-case]")).toHaveCount(3);

  // Customer friction is recorded only with the name of who permitted it.
  await page.locator("#interview-friction").fill("Suppliers call every Friday");
  await page.locator("#interview-submit").click();
  await expect(page.locator("#field-error")).toContainText("permitted");
  await page.locator("#interview-friction-by").fill("JD (operator)");
  await page.locator("#interview-submit").click();
  await expect(page.locator("[data-interview]")).toHaveCount(1);
  await expect(page.locator('[data-case-kind="last_hold"]')).toContainText("override: CFO");
  await expect(page.locator('[data-case-basis="reported_practice"]')).toContainText("not checked against a case");

  // M2.4: two accounts of one exception, then a scoped unknown where they differ.
  const record = async (role: string, person: string, text: string) => {
    await page.locator("#account-interview").selectOption({ index: 1 });
    await page.locator("#account-role").selectOption(role);
    await page.locator("#account-person").selectOption({ label: person });
    await page.locator("#account-exception").fill("inv-1077");
    await page.locator("#account-text").fill(text);
    await page.locator("#account-date").fill("2026-11-20");
    await page.locator("#account-submit").click();
  };
  await record("worker", "JD (operator)", "I held it because the receipt was missing");
  await expect(page.locator('[data-exception="inv-1077"]')).toHaveAttribute("data-status", "one account only");
  await record("acceptor", "MK (lead)", "I would have released it; the receipt arrives the next day");
  await expect(page.locator('[data-exception="inv-1077"]')).toHaveAttribute(
    "data-status",
    "two accounts; agreement not asserted",
  );
  await page.locator("#disagree-worker").selectOption({ index: 1 });
  await page.locator("#disagree-acceptor").selectOption({ index: 1 });
  await page.locator("#disagree-fields").fill("receipt_required, release_authority");
  await page.locator("#disagree-date").fill("2026-11-20");
  await page.locator("#disagree-next").fill("Watch the next five holds for receipt arrival time");
  await page.locator("#disagree-unknown").fill("Whether a missing receipt blocks release under 500");
  await page.locator("#disagree-submit").click();
  await expect(page.locator('[data-exception="inv-1077"] [data-scoped-unknown]')).toContainText("Unknown:");

  // Append-only: the server refuses a second interview of the same person without a correction.
  const state = await page.request.get(`/api/blueprints/${blueprintId}/field`);
  const overview = await state.json();
  const interview = overview.interviews[0];
  const again = await page.request.post(`/api/blueprints/${blueprintId}/field/interviews`, {
    data: {
      enrolment_id: interview.enrolment_id,
      interviewed_at: "2026-12-03",
      period_start: "2026-10-01",
      period_end: "2026-11-30",
      costly_time: "Reviewer minutes",
      stop_errors: "A duplicate payment",
      recorded_by: "Ana",
    },
  });
  expect(again.status()).toBe(409);
  expect((await again.json()).code).toBe("supersede_required");
});

test("a usability session cannot be logged as completed beyond its tasks", async ({ page }) => {
  await openField(page);
  await fixCohort(page, "usability", "December usability round");
  await enrol(page, "December usability round", "usability_participant", "UL");

  await page.locator("#field-tab-usability").click();
  await page.locator("#usability-enrolment").selectOption({ index: 1 });
  await page.locator("#usability-familiarity").fill("Never used a process-mapping tool");
  await page.locator("#usability-device").fill("Laptop, Chrome");
  await page.locator("#usability-accommodations").fill("none");
  await page.locator("#usability-version").fill("4.0.0");
  await page.locator("#usability-start").fill("2026-12-04");
  await page.locator("#usability-outcome").selectOption("completed");
  await expect(page.locator("#usability-outcome-check")).toContainText("all five tasks");
  await expect(page.locator("#usability-submit")).toBeDisabled();

  for (const key of ["find_bottleneck", "identify_private_claim", "fork_and_stress", "explain_hold"]) {
    await page.locator(`#task-${key}-result`).selectOption("completed");
  }
  await page.locator("#task-produce_artifact-result").selectOption("assisted");
  await page.locator("#task-produce_artifact-interventions").fill("2");
  await page.locator("#task-produce_artifact-note").fill("Pointed at the export drawer twice");
  await page.locator("#task-produce_artifact-words").fill("Where do I get the one-page version?");
  await page.locator("#usability-outcome").selectOption("assisted");
  await expect(page.locator("#usability-outcome-check")).toHaveCount(0);
  await page.locator("#usability-submit").click();
  await expect(page.locator('[data-usability-session][data-outcome="assisted"]')).toHaveCount(1);
  await expect(page.locator('[data-task-result="assisted"]')).toContainText("Where do I get the one-page version?");
});

test("the counts keep a refusal, a non-return and an overdue learner in the denominator", async ({ page }) => {
  const blueprintId = await openField(page);
  await fixCohort(page, "learning", "December first day", "7");
  for (const label of ["A", "B", "C"]) await enrol(page, "December first day", "learner", label);
  await enrol(page, "December first day", "learner", "E", "declined");

  // First-day sessions are recorded through the API (the field protocol holds the room work).
  const field = await (await page.request.get(`/api/blueprints/${blueprintId}/field`)).json();
  const byLabel = Object.fromEntries(field.enrolments.map((entry: { participant_label: string; id: string }) => [entry.participant_label, entry.id]));
  for (const label of ["A", "B", "C"]) {
    const response = await page.request.post(`/api/blueprints/${blueprintId}/field/first-day`, {
      data: {
        enrolment_id: byLabel[label],
        case_key: "case-a",
        started_at: `${day(0)}T10:00:00Z`,
        practitioner_exception: true,
        omissions: "Skipped the cost step",
        recorded_by: "Ana",
      },
    });
    expect(response.status()).toBe(201);
  }
  // The refused person gets no session.
  const refused = await page.request.post(`/api/blueprints/${blueprintId}/field/first-day`, {
    data: {
      enrolment_id: byLabel["E"],
      case_key: "case-a",
      started_at: `${day(0)}T10:00:00Z`,
      practitioner_exception: true,
      omissions: "none",
      recorded_by: "Ana",
    },
  });
  expect(refused.status()).toBe(409);
  expect((await refused.json()).code).toBe("consent_required");

  // A non-return cannot be recorded before it is due, and stays in the denominator once it is.
  await page.locator("#event-enrolment").selectOption({ label: "C" });
  await page.locator("#event-kind").selectOption("did_not_return");
  await page.locator("#event-note").fill("Two reminders, no answer");
  await page.locator("#event-submit").click();
  await expect(page.locator("#field-error")).toContainText(`due on ${day(7)}`);

  const counts = await (
    await page.request.get(`/api/blueprints/${blueprintId}/field/denominators?as_of=${day(10)}`)
  ).json();
  const report = counts.cohorts[0];
  expect(report.approached).toBe(4);
  expect(report.refused).toBe(1);
  expect(report.enrolled).toBe(3);
  expect(report.retention.due).toBe(3);
  expect(report.retention.due_open).toBe(3);
  expect(report.retention.passes).toBe(0);

  await page.locator("#field-tab-counts").click();
  await expect(page.locator('[data-line="refused"]')).toHaveText("1 refused");
  await expect(page.locator("#field-claim-limits")).toContainText("One favourable case documents an example");
  // UX-12: the cash periods say what they are counted on.
  await expect(page.locator("#field-cash-basis")).toContainText("month the event happened");
  expect(counts.cash_period_basis).toContain("event happened");
  expect(counts.cash_event_date_unknown).toBe(0);
});
