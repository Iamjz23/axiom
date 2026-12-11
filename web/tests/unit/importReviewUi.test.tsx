// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImportReview } from "../../src/panels/ImportReview";
import { useBlueprint } from "../../src/state/blueprint";

/**
 * DATA-1/DATA-2 (W7a): the panel shows each record's own disposition and the
 * second-export preview names the committed import it compares against.
 */
const data = vi.hoisted(() => {
  const row = (ordinal: number, disposition: string, purpose: "trace" | "trace_only") => ({
    ordinal,
    line_start: ordinal + 1,
    line_end: ordinal + 1,
    locator: `line ${ordinal + 1}`,
    case_key: "X1",
    raw: { case: "X1" },
    normalized: {
      quantity: 2,
      unit_price_minor: 700,
      recorded_at: "2026-01-01T10:00:00+00:00",
      activity: "sale",
      role: "Ana",
      parent_key: null,
      item_key: "A",
      grain_key: "X1",
      objects: [],
    },
    disposition,
    stored_disposition: disposition === "eligible" ? "eligible" : "quarantined",
    purpose,
    reasons: disposition === "ambiguous" ? ["contradictory_amounts"] : [],
    uses: { finances: disposition === "eligible", chronology: true, role: true },
    bases: { zone: "zoned", role: "named" },
    duplicate_of: null,
    cancellation: null,
    reversed_units: 0,
    second_sale: false,
    source: {
      version: 1,
      digest: "d".repeat(64),
      mapping_version: "m".repeat(64),
      currency: "CAD",
      locale: "en-CA",
      time_zone: "+00:00",
    },
  });

  const preview = {
    fingerprint: "f",
    preview_fingerprint: "a".repeat(64),
    mapping: { case_key: "case", currency: "CAD" },
    detected: {},
    totals: {
      records: 2,
      rows: 2,
      imported: 1,
      excluded: 0,
      cancellations: 0,
      quarantined: 0,
      late: 0,
      duplicate: 0,
      ambiguous: 1,
      unknown: 0,
      reversals: 0,
      unresolved_cancellations: 0,
      second_sales: 0,
      netted_units: 0,
      netted_minor: 0,
    },
    cohort: {
      cases: 1,
      cancellation_cases: 0,
      units: 1,
      value_minor: 700,
      currency: "CAD",
      case_keys: ["X1"],
    },
    cases: [],
    problems: [
      { row: 2, reason: "contradictory amounts", code: "contradictory_amounts", ordinal: 1, end_line: 2, case_key: "X1" },
    ],
    warnings: [],
    rows: [row(1, "ambiguous", "trace_only"), row(2, "eligible", "trace")],
    dispositions: {
      eligible: 1,
      late: 0,
      duplicate: 0,
      ambiguous: 1,
      cancellation: 0,
      unknown: 0,
      quarantined: 0,
      excluded: 0,
    },
    source: {
      version: 1,
      digest: "d".repeat(64),
      mapping_version: "m".repeat(64),
      currency: "CAD",
      locale: "en-CA",
      delimiter: ",",
      time_zone: "+00:00",
      time_format: "%Y-%m-%dT%H:%M:%S",
      grain: { column: "case", declared: false },
      item_key: "item",
      object_columns: {},
    },
    monetary: {
      currency: "CAD",
      source_currency_visible: true,
      comparison_allowed: true,
      policy: "tested_currency_policy",
      tested: true,
      reason: "CAD has a tested policy in this release.",
    },
    capacity: {},
    cancellations: {
      records: 0,
      reversals: 0,
      second_sale: 0,
      unresolved: 0,
      netted_units: 0,
      netted_minor: 0,
      currency: "CAD",
      items: [],
    },
    questions: [
      { code: "contradictory_amounts", message: "confirm which amount is right", case_key: "X1", line: 2 },
    ],
    objects: {},
  };

  const changeRow = (caseKey: string) => ({
    case_key: caseKey,
    activity: "sale",
    locator: "line 2",
    ordinal: 1,
    disposition: "eligible",
    quantity: 1,
    unit_price_minor: 600,
    role: "Ana",
    objects: [],
    changed: [],
  });

  const changes = {
    committed: false,
    writes: 0,
    baseline: {
      import_id: "imp_existing",
      fingerprint: "f",
      source_id: "src_1",
      source_version: 1,
      digest: "d".repeat(64),
      mapping_version: "m".repeat(64),
      currency: "CAD",
    },
    candidate: { digest: "e".repeat(64), mapping_version: "m".repeat(64), currency: "CAD" },
    mapping_matches_stored: true,
    same_file: false,
    summary: {
      rows_before: 2,
      rows_after: 2,
      added: 1,
      removed: 1,
      corrected: 1,
      unchanged: 0,
      unkeyed_before: 0,
      unkeyed_after: 0,
    },
    added: [{ identity: [], row: changeRow("E4") }],
    removed: [{ identity: [], row: changeRow("E3") }],
    corrected: [{ identity: [], before: changeRow("E1"), after: changeRow("E1"), fields: ["unit_price_minor"] }],
    truncated: false,
    money: {
      currency: "CAD",
      added_minor: 600,
      removed_minor: 700,
      corrected_before_minor: 1000,
      corrected_after_minor: 1100,
      corrected_change_minor: 100,
      source_value_before_minor: 2700,
      source_value_after_minor: 2700,
      delta_minor: 0,
      comparison_allowed: true,
      reason: null,
      policy: "tested_currency_policy",
    },
    warnings: [],
    basis: "Both files parsed once; nothing was written.",
  };

  return { preview, changes };
});

vi.mock("../../src/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      previewImport: vi.fn(async () => data.preview),
      previewImportChanges: vi.fn(async () => data.changes),
    },
  };
});

describe("ImportReview (DATA-1/DATA-2)", () => {
  beforeEach(() => {
    useBlueprint.setState({ blueprintId: "bp" });
  });
  afterEach(cleanup);

  it("shows per-row dispositions and compares a second export with the existing import id", async () => {
    render(<ImportReview onClose={() => undefined} />);
    await userEvent.type(
      screen.getByLabelText(/Paste CSV rows/),
      "case,step,item,qty,price,at\nX1,sale,A,2,7.00,2026-01-01T10:00:00",
    );
    await userEvent.selectOptions(screen.getByLabelText("Case key"), "case");
    await userEvent.click(screen.getByRole("button", { name: "Preview the import" }));

    await waitFor(() => {
      expect(document.getElementById("import-dispositions")?.textContent).toContain("1 eligible");
      expect(document.getElementById("import-dispositions")?.textContent).toContain("1 ambiguous");
    });
    // The row itself carries its disposition and independent use flags.
    const ambiguous = document.querySelector('#import-row-table tr[data-disposition="ambiguous"]');
    expect(ambiguous).not.toBeNull();
    expect(ambiguous?.textContent).toContain("-CR");
    // The contradiction is a question on the case, not a silent disposition.
    expect(document.getElementById("import-questions")?.textContent).toContain("X1");

    await userEvent.click(screen.getByRole("button", { name: "Preview changes in the next export" }));
    await waitFor(() => {
      expect(document.getElementById("import-changes-baseline")?.textContent).toContain(
        "imp_existing",
      );
    });
    expect(document.getElementById("import-changes-summary")?.textContent).toContain("1 added");
    expect(document.getElementById("import-changes-items")?.textContent).toContain("E4");
    expect(document.getElementById("import-changes-money")?.textContent).toContain("Value movement");
  });
});
