import { describe, expect, it } from "vitest";
import type { ImportMapping } from "../../src/api/client";
import { dispositionSummary, wireMapping } from "../../src/panels/ImportReview";

const BASE: ImportMapping = {
  case_key: "case",
  currency: "CAD",
  quantity: "qty",
  unit_price: "price",
  activity: "step",
  timestamp: "at",
  time_format: "%Y-%m-%dT%H:%M:%S",
  time_zone: "+00:00",
  item_key: "",
  object_keys: {},
  grain: "",
};

describe("wireMapping (DATA-1/DATA-3)", () => {
  it("keeps an ordinary import on the ordinary preview/commit routes", () => {
    const wire = wireMapping(BASE);
    // The ordinary routes refuse these keys as unknown; empty choices must not
    // travel at all, or a plain import would 422.
    expect("item_key" in wire).toBe(false);
    expect("object_keys" in wire).toBe(false);
    expect("grain" in wire).toBe(false);
  });

  it("carries the item identity, object columns and shared-event grain chosen", () => {
    const wire = wireMapping({
      ...BASE,
      item_key: "item",
      grain: "ShipmentNo",
      object_keys: { OrderNo: "order" },
    });
    expect(wire.item_key).toBe("item");
    expect(wire.grain).toBe("ShipmentNo");
    expect(wire.object_keys).toEqual({ OrderNo: "order" });
  });
});

describe("dispositionSummary (DATA-1)", () => {
  it("names only the dispositions the file produced, in a stable order", () => {
    expect(
      dispositionSummary({
        eligible: 3,
        late: 1,
        duplicate: 0,
        ambiguous: 0,
        cancellation: 0,
        unknown: 0,
        quarantined: 0,
        excluded: 2,
      }),
    ).toBe("3 eligible · 1 late · 2 excluded");
  });

  it("says nothing rather than inventing a disposition", () => {
    expect(dispositionSummary({})).toBe("");
  });
});
