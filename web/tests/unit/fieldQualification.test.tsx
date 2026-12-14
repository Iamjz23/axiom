// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FieldDenominators } from "../../src/panels/FieldDenominators";
import type {
  CohortReport, FieldEnrolment, FieldOverview, FieldTransfer, QualifiedRetention, TransferQualification,
} from "../../src/domain/fieldRecords";

afterEach(cleanup);

const rate = (n: number, d: number) => ({
  numerator: n, denominator: d, text: n + " of " + d, rate: d ? Math.round(n / d * 1000) / 1000 : null,
});
const eligible: TransferQualification = {
  version: "transfer/2", status: "passed", attested: true, assessment_id: "private-key", first_day_id: "day-1",
  assessed: true, passed: true, reasons: [],
};
const qualified: QualifiedRetention = {
  version: "transfer/2", due: 6, returned: 4, due_open: 1, non_returns: 1,
  returned_unqualified: 2, assessed: 2, passes: 1, failures: 1, passes_over_due: rate(1, 6),
  passes_over_assessed: rate(1, 2), excluded_reasons: { Assisted: 1, "Not attested": 2 },
};
const record: FieldTransfer = {
  id: "private-transfer-reference", enrolment_id: "p", transfer_case_key: "New industry", attempted_at: "2026-10-15",
  current: true, result: "passed", counts_as_transfer: true, qualification: eligible,
  standing: { assessment_id: "private-key", passed: true },
};
const person = { id: "p", consent: "granted", eligibility: "eligible", synthetic: false, events: [] } as unknown as FieldEnrolment;
function show(q: QualifiedRetention | undefined, transfer = record, who = person) {
  const cohort = {
    cohort: { id: "learning", name: "Re-test", kind: "learning" },
    retention: { due: 6, returned: 4, non_returns: 1, due_open: 1, not_yet_due: 2, assessed: 3,
      passes_over_due: rate(3, 6), passes_over_assessed: rate(3, 3) },
    qualified_retention: q,
  } as unknown as CohortReport;
  const overview = {
    first_day: [{ id: "day-1", enrolment_id: "p", current: true, started_at: "2026-10-08" },
      { id: "replaced", enrolment_id: "p", current: false, started_at: "2026-10-08" },
      { id: "other", enrolment_id: "not-p", current: true, started_at: "2026-10-08" }],
    enrolments: [who], transfers: [transfer], use_decisions: [], destination_proofs: [],
    denominators: {
      as_of: "2026-12-14", cohorts: [cohort], cash: [], claim_limits: [],
      trials: { reviewed_over_eligible: rate(0, 0) }, pilots: { started_over_offered: rate(0, 0) },
    },
  } as unknown as FieldOverview;
  return render(<FieldDenominators overview={overview} />).container;
}
const line = (node: HTMLElement, key: string) => node.querySelector('[data-line="' + key + '"]')?.textContent ?? "";
const status = (node: HTMLElement) => node.querySelector("[data-transfer]")?.getAttribute("data-qualification");

it("labels raw counts and the full qualified denominator separately, including exclusions", () => {
  const ui = show(qualified);
  expect(line(ui, "qualification_due")).toContain("1 of 6 (17%)");
  expect(line(ui, "qualification_assessed")).toContain("1 of 2 (50%)");
  expect(line(ui, "qualification_flow")).toContain("2 unqualified");
  expect(line(ui, "qualification_flow")).toContain("1 failed");
  expect(line(ui, "qualification_basis")).toContain("first return task");
  expect(line(ui, "qualification_exclusions")).toContain("Not attested: 2");
  expect(line(ui, "non_returns")).toContain("1 did not return; 1 overdue");
  expect(line(ui, "retention_passes")).toMatch(/raw.*3 of 6/i);
  expect(status(ui)).toBe("passed");
  expect(ui.innerHTML).not.toContain("private-key");
  expect(ui.innerHTML).not.toContain("private-transfer-reference");
});

it("never silently upgrades a historical pass or an unattested grade", () => {
  const ui = show(undefined, { ...record, qualification: undefined });
  expect(status(ui)).toBe("unavailable");
  expect(line(ui, "qualification_unavailable")).toContain("unavailable");
  expect(ui.querySelector("[data-transfer]")?.textContent).toMatch(/raw.*passed/i);
});

it("separates an independently qualified failure from an excluded session", () => {
  const ui = show(qualified, { ...record, result: "not passed", standing: { assessment_id: "private-key", passed: false },
    qualification: { ...eligible, status: "failed", passed: false } });
  expect(status(ui)).toBe("failed");
  cleanup();
  const excluded = show(qualified, { ...record, qualification: {
    ...eligible, passed: false, assessed: false, status: "unqualified", reasons: ["Assisted"],
  } });
  expect(status(excluded)).toBe("unqualified");
  expect(excluded.querySelector("[data-transfer]")?.textContent).toContain("Assisted");
});

it.each([
  { current: false }, { counts_as_transfer: false }, { result: "not graded" },
  { standing: null }, { standing: { assessment_id: "revised", passed: true } },
  { standing: { assessment_id: "private-key", passed: false } },
  ...[{ attested: false }, { assessment_id: null }, { assessed: false }, { passed: false },
    { first_day_id: null }, { first_day_id: "replaced" }, { first_day_id: "other" },
    { reasons: ["After the answer key"] }, { version: "transfer/3" }].map(
    patch => ({ qualification: { ...eligible, ...patch } as TransferQualification })),
])("does not promote inconsistent or stale source records %#", patch => {
  expect(status(show(qualified, { ...record, ...patch }))).toBe("unavailable");
});

it.each([{ synthetic: true }, { consent: "declined" }, { events: [{ kind: "withdrew" }] }])(
  "keeps rehearsals and withdrawn consent out of the qualified label %#", changes => {
    expect(status(show(qualified, record, { ...person, ...changes } as FieldEnrolment))).not.toBe("passed");
  },
);

it("fails closed on mismatched counts or invalid rate denominators", () => {
  for (const patch of [{ due: 5 }, { assessed: 3 }, { passes_over_due: rate(1, 2) }, { passes: -1 }]) {
    const ui = show({ ...qualified, ...patch });
    expect(line(ui, "qualification_unavailable")).toContain("unavailable");
    expect(line(ui, "qualification_due")).toBe("");
    cleanup();
  }
});

it("zero assessed is not a measured 0% pass rate", () => {
  const ui = show({ ...qualified, returned_unqualified: 4, passes: 0, failures: 0, assessed: 0,
    passes_over_assessed: rate(0, 0), passes_over_due: rate(0, 6) });
  expect(line(ui, "qualification_assessed")).toContain("no denominator");
  expect(line(ui, "qualification_due")).toContain("0 of 6 (0%)");
});
