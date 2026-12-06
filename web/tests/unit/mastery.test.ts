import { describe, expect, it } from "vitest";
import { capacityInputs, makeItem, masteryOf, scoreItem } from "../../src/domain/mastery";
import { capacityKey } from "../../src/domain/project";
import { printShop } from "../../src/engine/fixtures.mjs";

// What the engine says the seed route can serve now and with +120 minutes.
const keys = { now: 8, transfer: 18 };

const nodes = [
  {
    id: "print",
    type: "card" as const,
    position: { x: 0, y: 0 },
    data: {
      family: "process" as const,
      title: "Print",
      activeSeconds: 720,
      batchSize: 1,
      owner: "Shop operator",
      artifactOut: "Printed labels",
    },
  },
  {
    id: "pool",
    type: "card" as const,
    position: { x: 0, y: 0 },
    data: { family: "constraint" as const, title: "Pool", availableSeconds: 6000 },
  },
  {
    id: "demand",
    type: "card" as const,
    position: { x: 0, y: 0 },
    data: {
      family: "demand" as const,
      title: "Orders",
      buyerMaxDays: 5,
      unitPriceCents: 4800,
    },
  },
];

const inputs = capacityInputs(nodes, 10, keys)!;

describe("three keyed practice families", () => {
  it("computes capacity from frozen inputs in both phases", () => {
    const mechanism = makeItem(inputs, "mechanism", "capacity_and_bottleneck")!;
    const transfer = makeItem(inputs, "transfer", "capacity_and_bottleneck")!;
    expect(mechanism.expectedA).toBe("8");
    expect(mechanism.expectedB).toBe("operator");
    expect(transfer.expectedA).toBe("18");
    expect(mechanism.fingerprint).toBe(transfer.fingerprint);
    expect(mechanism.variantId).not.toBe(transfer.variantId);
  });

  it("keys the accountable handoff to the owner and output artifact", () => {
    const item = makeItem(inputs, "mechanism", "accountable_handoff")!;
    expect(item.expectedA).toBe("shop operator");
    expect(item.expectedB).toBe("printed labels");
    expect(item.labelA).toBe("Accountable approver");
    const transfer = makeItem(inputs, "transfer", "accountable_handoff")!;
    expect(transfer.expectedA).toBe("named delegate");
  });

  it("keys the missing-input decision to the first absent field", () => {
    const missing = capacityInputs(
      nodes.map((node) =>
        node.id === "demand"
          ? { ...node, data: { ...node.data, buyerMaxDays: null } }
          : node,
      ),
      10,
      keys,
    )!;
    const item = makeItem(missing, "mechanism", "missing_input")!;
    expect(item.expectedA).toBe("buyer maximum days");
    expect(item.expectedB).toBe("hold");
    const transfer = makeItem(missing, "transfer", "missing_input")!;
    expect(transfer.expectedA).toBe("release");
    expect(transfer.expectedB).toBe("keep the approval");
  });

  it("uses the graph's own pool id as the capacity key", () => {
    const reviewerNodes = nodes.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, resourceId: "reviewer" } }
        : node.id === "pool"
          ? { ...node, data: { ...node.data, resourceId: "reviewer" } }
          : node,
    );
    const reviewer = capacityInputs(reviewerNodes, 10, keys)!;
    const item = makeItem(reviewer, "mechanism", "capacity_and_bottleneck")!;
    expect(item.expectedB).toBe("reviewer");
    expect(scoreItem(item, "8", "reviewer").score).toBe(2);
    expect(scoreItem(item, "8", "operator").score).toBe(1);
  });

  it("releases a complete route instead of demanding a hold", () => {
    const complete = capacityInputs(
      nodes.map((node) =>
        node.id === "demand"
          ? { ...node, data: { ...node.data, buyerMaxDays: 5 } }
          : node,
      ),
      10,
      keys,
    )!;
    const item = makeItem(complete, "mechanism", "missing_input")!;
    expect(item.expectedA).toBe("none");
    expect(item.expectedB).toBe("release");
    expect(scoreItem(item, "none", "release").score).toBe(2);
    expect(scoreItem(item, "none", "hold").score).toBe(1);
  });

  it("scores both checks and stays per family", () => {
    const capacity = makeItem(inputs, "mechanism", "capacity_and_bottleneck")!;
    const handoff = makeItem(inputs, "mechanism", "accountable_handoff")!;
    expect(capacity.fingerprint).not.toBe(handoff.fingerprint);

    const pass = (phase: "mechanism" | "transfer") => ({
      phase,
      variant_id: `v-${phase}`,
      input_fingerprint: capacity.fingerprint,
      score: 2,
      assisted: false,
    });
    expect(masteryOf([pass("mechanism")], capacity.fingerprint).green).toBe(false);
    expect(masteryOf([pass("mechanism"), pass("mechanism")], capacity.fingerprint).reason).toContain(
      "transfer still open",
    );
    expect(masteryOf([pass("mechanism"), pass("transfer")], capacity.fingerprint).green).toBe(true);
    expect(
      masteryOf([pass("mechanism"), { ...pass("transfer"), assisted: true }], capacity.fingerprint)
        .green,
    ).toBe(false);
    expect(
      masteryOf([pass("mechanism"), pass("transfer")], "capacity|12|90|10|shop operator|printed labels|none|print")
        .green,
    ).toBe(false);
  });

  it("refuses capacity when the time is unknown", () => {
    const unknown = capacityInputs(
      nodes.map((node) =>
        node.id === "print"
          ? { ...node, data: { ...node.data, activeSeconds: null } }
          : node,
      ),
      10,
      keys,
    )!;
    expect(makeItem(unknown, "mechanism", "capacity_and_bottleneck")).toBeNull();
    expect(makeItem(unknown, "mechanism", "missing_input")).not.toBeNull();
  });

  it("keys the packed-batch route from the engine, not per-order minutes alone", () => {
    const pooled = nodes.map((node) =>
      node.id === "print"
        ? {
            ...node,
            data: { ...node.data, activeSeconds: 480, setupSeconds: 960, batchSize: 10 },
          }
        : node,
    );
    // The naive per-order arithmetic would key 12; the engine serves 10.
    const engine = capacityKey(printShop("pooled", 100), "operator");
    expect(engine).toEqual({
      now: 10,
      transfer: 21,
      binding: "operator",
      bindingTransfer: "operator",
    });
    const item = makeItem(
      capacityInputs(pooled, 10, engine)!,
      "mechanism",
      "capacity_and_bottleneck",
    )!;
    expect(item.expectedA).toBe("10");
    expect(item.question).toContain("16 setup minutes per 10-order batch");
    const transfer = makeItem(
      capacityInputs(pooled, 10, engine)!,
      "transfer",
      "capacity_and_bottleneck",
    )!;
    expect(transfer.expectedA).toBe("21");
  });
});
