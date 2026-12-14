import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, type ImportReceipt } from "../../src/api/client";
import { PO_MAPPING, poTraces, type POReport } from "../../src/api/poTraces";
import { POTraces } from "../../src/panels/POTraces";
import { useBlueprint } from "../../src/state/blueprint";

const original = useBlueprint.getState();
const selected = {
  id: "imp_a", blueprint_id: "test", fingerprint: "e".repeat(64), status: "committed",
  created_at: "2019-01-01T12:00:00Z", mapping: PO_MAPPING, totals: { rows: 12 },
} as ImportReceipt;
const report: POReport = {
  version: "bpi2019-lines/1", basis: "synthetic", scope: "private", receipt: "b".repeat(64),
  event_count: 12, local_only: true, csv_sha256_lf: "c".repeat(64), source_version: 1,
  lines: Array.from({length: 12}, (_, i) => ({
    trace: i + 1, ordinal: i + 1, policy: "two_way", relation: "not_applicable", reason: "no_receipt_needed",
    coverage: "unknown", question: "Which reference?", events: [{activity:"invoice_record", ordinal:1, row:i+2, at:null, tied:false}],
  })),
};
const click = (id: string) => fireEvent.click(document.getElementById(id)!);

beforeEach(() => {
  useBlueprint.setState({blueprintId: "test", branchId: "root", saveState: "saved", rev: 0,
    practiceBranchId: null, whatIf: null});
  vi.spyOn(api, "listImports").mockResolvedValue({items:[selected]});
});
afterEach(() => {cleanup(); vi.restoreAllMocks(); useBlueprint.setState(original);});

async function start() {
  render(<POTraces receipt={selected} />);
  expect(api.listImports).not.toHaveBeenCalled();
  click("po-open");
  await waitFor(() => expect(document.getElementById("po-inspect")).toBeDisabled());
  click("po-grain");
  expect(document.getElementById("po-inspect")).toBeDisabled();
  click("po-auth");
  await act(async () => { click("po-inspect"); });
}

it("never fetches a trace before permission, and a rejected recheck clears evidence", async () => {
  const call = vi.spyOn(poTraces,"read").mockResolvedValueOnce(report).mockRejectedValueOnce(new Error("PRIVATE"));
  await start();
  expect(await screen.findByText("Which reference?")).toBeVisible();
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][1]).toEqual({base_rev:0, current:{import_id:"imp_a", fingerprint:selected.fingerprint},
    confirmed_authorized:true, confirmed_line:true, expected_receipt: undefined});
  await act(async () => {click("po-inspect");});
  expect(call.mock.calls[1][1].expected_receipt).toBe(report.receipt);
  expect(await screen.findByRole("alert")).not.toHaveTextContent("PRIVATE");
  expect(screen.queryByText("Which reference?")).toBeNull();
});

it("aborts a pending result on branch replacement", async () => {
  let finish!: (r: POReport) => void;
  const call = vi.spyOn(poTraces,"read").mockImplementation(() => new Promise((ok) => {finish = ok;}));
  await start();
  await act(async () => {useBlueprint.setState({branchId:"other"});});
  expect(call.mock.calls[0][2].aborted).toBe(true);
  await act(async () => {finish(report);});
  expect(screen.queryByText("Which reference?")).toBeNull();
});
