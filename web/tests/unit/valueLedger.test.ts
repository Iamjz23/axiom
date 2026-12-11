import { describe, expect, it } from "vitest";
import { ledgerModel, type LedgerMetric, type MetricId, type ValueLedger } from "../../src/api/valueLedger";

function metric(
  metric_id: MetricId,
  display: string | null,
  status = "recorded",
  extra: Partial<LedgerMetric> = {},
): LedgerMetric {
  return {
    metric_id,
    label: metric_id,
    basis: "recorded",
    status,
    amount_minor: display === null ? null : "0",
    currency: "CAD",
    display,
    line_ids: [],
    ...extra,
  };
}

/** The handbook's worked example: 2,400 settled, 300 refunded, 450 paid, 20h at 50. */
function workedExample(): ValueLedger {
  return {
    engagement_id: "eng-1",
    blueprint_id: "bp-1",
    currency: "CAD",
    synthetic: false,
    label: null,
    lines: [],
    metrics: {
      accepted_offer: metric("accepted_offer", "CAD 2,400.00"),
      actual_cash: metric("actual_cash", "CAD 2,400.00"),
      refunded_cash: metric("refunded_cash", "CAD 300.00"),
      external_cost_paid: metric("external_cost_paid", "CAD 450.00"),
      net_retained_cash: metric("net_retained_cash", "CAD 1,650.00", "derived", {
        before_owner_labor: true,
      }),
      imputed_labor_value: metric("imputed_labor_value", "CAD 1,000.00", "assumption"),
      economic_estimate_after_labor: metric(
        "economic_estimate_after_labor",
        "CAD 650.00",
        "depends_on_assumption",
      ),
    },
    bridge: {
      collected_minor: "240000",
      refunded_minor: "30000",
      external_costs_minor: "45000",
      net_retained_cash_minor: "165000",
      before_owner_labor: true,
      imputed_labor_minor: "100000",
      economic_estimate_after_labor_minor: "65000",
      labor_is_assumption: true,
      contract_value_minor: "240000",
      contract_value_is_cash: false,
      display: "CAD 2,400.00 - CAD 300.00 - CAD 450.00 = CAD 1,650.00 before owner labour",
    },
    measured: [
      { metric_id: "review_hours_saved", measurement_id: "m1", value: "3", counts_toward_cash: false },
    ],
    warnings: [],
  };
}

describe("the read-only value ledger (F-08)", () => {
  it("renders the cash bridge in order, using the server's own figures", () => {
    const model = ledgerModel(workedExample());
    expect(model.rows.map((row) => row.metric_id)).toEqual([
      "accepted_offer",
      "actual_cash",
      "refunded_cash",
      "external_cost_paid",
      "net_retained_cash",
      "imputed_labor_value",
      "economic_estimate_after_labor",
    ]);
    expect(model.rows.map((row) => row.value)).toEqual([
      "CAD 2,400.00",
      "CAD 2,400.00",
      "CAD 300.00",
      "CAD 450.00",
      "CAD 1,650.00",
      "CAD 1,000.00",
      "CAD 650.00",
    ]);
    // A contract value is an agreement, and the last figure rests on an assumption.
    expect(model.rows[0].note).toBe("agreement, not cash");
    expect(model.rows[4].note).toBe("before owner labour");
    expect(model.rows[5].note).toBe("assumption");
    expect(model.rows[6].note).toBe("after the assumption");
  });

  it("lists every distinct metric id, including a measured one that never reaches cash", () => {
    const model = ledgerModel(workedExample());
    expect(new Set(model.metric_ids).size).toBe(model.metric_ids.length);
    expect(model.metric_ids).toEqual([
      "accepted_offer",
      "actual_cash",
      "refunded_cash",
      "external_cost_paid",
      "net_retained_cash",
      "imputed_labor_value",
      "economic_estimate_after_labor",
      "review_hours_saved",
    ]);
  });

  it("says what was left out, and names the engagement when it is a rehearsal", () => {
    const real = ledgerModel(workedExample());
    expect(real.synthetic.engagement).toBe(false);
    expect(real.synthetic.line.startsWith("Synthetic excluded:")).toBe(true);
    expect(real.synthetic.line).not.toContain("this engagement");

    const rehearsal = ledgerModel({ ...workedExample(), synthetic: true, label: "synthetic" });
    expect(rehearsal.synthetic.engagement).toBe(true);
    expect(rehearsal.synthetic.line).toContain("this engagement is a rehearsal");
  });

  it("shows a missing figure as its status instead of inventing zero", () => {
    const empty = ledgerModel({ ...workedExample(), metrics: {} });
    expect(empty.rows.map((row) => row.value)).toEqual(Array(7).fill("not recorded"));
    const pending = ledgerModel({
      ...workedExample(),
      metrics: { actual_cash: metric("actual_cash", null, "none_collected") },
    });
    expect(pending.rows[1].value).toBe("none collected");
  });
});
