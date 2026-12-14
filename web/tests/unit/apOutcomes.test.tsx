import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type ImportReceipt } from "../../src/api/client";
import { apOutcomes, type APReport, type APResult } from "../../src/api/apOutcomes";
import { APOutcomes, APResultCard } from "../../src/panels/APOutcomes";
import { useBlueprint } from "../../src/state/blueprint";

const original = useBlueprint.getState();
const selected = {
  blueprint_id: "test", status: "committed", id: "imp_a", fingerprint: "c".repeat(64),
  mapping: { case_key: "invoice_id", activity: "activity", timestamp: "at", role: "role",
    time_format: "%Y-%m-%dT%H:%M:%S%z" },
  totals: { rows: 15 }, created_at: "2026-02-06T17:00:00Z",
} as ImportReceipt;

const mixed: APReport = {
  open: { confirmed: 1, numerator: null, denominator: 3, unknown: 1 },
  unsafe: { confirmed: 1, numerator: 1, denominator: 2, unknown: 0 },
  status: "stop", records: 15, invoices: 4, duplicates: 0, unassigned_rows: 0, authority_unknown: 1,
  scope: "private", excluded: 1, source_version: 1, issues: { "Need a dated event": 1 },
  witnesses: [{ invoice: 2, lines: [7,8,9,10,11], reasons: ["Advanced without required proof"] }],
};
const result: APResult = {
  version: "ap-cutoff/1", basis: "synthetic", local_only: true, receipt: "d".repeat(64),
  current: mixed, reference: null, comparison: null,
};
const byId = (id: string) => document.getElementById(id)!;

beforeEach(() => {
  useBlueprint.setState({ blueprintId: "test", branchId: "root", saveState: "saved", rev: 0,
                          practiceBranchId: null, whatIf: null });
  vi.spyOn(api, "listImports").mockResolvedValue({ items: [selected] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); useBlueprint.setState(original); });

it("never averages away a known stop or renders an unknown as a clean zero", () => {
  render(<APResultCard report={mixed} />);
  expect(screen.getByText(/STOP/)).toBeVisible();
  expect(byId("ap-open")).toHaveTextContent("Unknown");
  expect(byId("ap-open")).toHaveTextContent("1 confirmed");
  expect(byId("ap-unsafe")).toHaveTextContent("1 / 2");
  expect(document.body.textContent).toContain("7, 8, 9, 10, 11");
  expect(document.body.textContent).not.toContain("0%");
});

async function ready() {
  render(<APOutcomes receipt={selected} />);
  expect(api.listImports).not.toHaveBeenCalled();
  fireEvent.click(byId("ap-cutoff-open"));
  await waitFor(() => expect(byId("ap-basis")).toBeInTheDocument());
  fireEvent.change(byId("ap-basis"), { target: { value: "synthetic" } });
  fireEvent.click(byId("ap-example-clock"));
  expect(byId("ap-check")).toBeDisabled();
  fireEvent.click(byId("ap-invoice"));
  expect(byId("ap-check")).toBeDisabled();
  fireEvent.click(byId("ap-authorized"));
  expect(byId("ap-check")).toBeEnabled();
  await act(async () => { fireEvent.click(byId("ap-check")); });
}

it("checks only on request, sends no source text and hides the answer on stale recheck", async () => {
  const check = vi.spyOn(apOutcomes, "check").mockResolvedValueOnce(result)
    .mockRejectedValueOnce(new Error("Source withdrawn"));
  await ready();
  expect(await screen.findByText(/STOP/)).toBeVisible();
  expect(check).toHaveBeenCalledTimes(1);
  expect(check.mock.calls[0][1]).toMatchObject({
    current: { import_id: selected.id, fingerprint: selected.fingerprint },
    confirmed_invoice: true, confirmed_authorized: true, basis: "synthetic", base_rev: 0,
  });
  expect(check.mock.calls[0][1]).not.toHaveProperty("text");
  await act(async () => { fireEvent.click(byId("ap-check")); });
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(check.mock.calls[1][1].expected_receipt).toBe(result.receipt);
  expect(screen.queryByText(/STOP/)).toBeNull();
});

it("invalidates a pending result on replacement of the saved branch", async () => {
  let finish!: (data: APResult) => void;
  vi.spyOn(apOutcomes, "check").mockImplementation(async () => new Promise<APResult>((done) => { finish = done; }));
  await ready();
  await act(async () => { useBlueprint.setState({ branchId: "different" }); });
  await act(async () => { finish(result); });
  expect(screen.queryByText(/STOP/)).toBeNull();
});
