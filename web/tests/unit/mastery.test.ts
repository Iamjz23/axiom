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
    // The condition changed, so the expected action changes with it.
    expect(transfer.expectedA).toBe("hold and verify authority");
    expect(transfer.expectedB).toBe("keep the approval");
    expect(item.expectedA).toBe("shop operator");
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
    // Near transfer: the decision stays "release", but the learner must name the
    // field that changed, or two memorised words pass every variant.
    expect(transfer.expectedA).toBe("release; buyer maximum days supplied");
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
    // The transfer half of a complete route still has to explain the release.
    const completeTransfer = makeItem(complete, "transfer", "missing_input")!;
    expect(completeTransfer.expectedA).toBe("release; none supplied");
    expect(scoreItem(completeTransfer, "release; none supplied", "keep the approval").score).toBe(2);
    expect(scoreItem(completeTransfer, "release", "keep the approval").score).toBeLessThan(2);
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

  it("keeps the handoff and missing-input keys on the step, not the capacity step", () => {
    const twoStep = [
      ...nodes.map((node) =>
        node.id === "print"
          ? {
              ...node,
              data: {
                ...node.data,
                activeSeconds: null,
                owner: "Clerk",
                artifactOut: "Case key",
              },
            }
          : node,
      ),
      {
        id: "review",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Review",
          activeSeconds: 480,
          batchSize: 1,
          owner: "Reviewer",
          artifactOut: "Accepted packet",
          resourceId: "operator",
        },
      },
    ];
    const two = capacityInputs(twoStep, 10, keys)!;
    expect(two.nodeId).toBe("print");
    expect(two.capacityNodeId).toBe("review");
    expect(two.perOrderMinutes).toBe(8);
    expect(two.missingField).toBe("active time");
    const capacity = makeItem(two, "mechanism", "capacity_and_bottleneck")!;
    expect(capacity.expectedA).toBe("8");
    const handoff = makeItem(two, "mechanism", "accountable_handoff")!;
    expect(handoff.question).toContain("Print");
    expect(handoff.expectedA).toBe("clerk");
    const missing = makeItem(two, "mechanism", "missing_input")!;
    expect(missing.expectedA).toBe("active time");
    expect(missing.expectedB).toBe("hold");
  });

  it("does not choose a zero-time step as the capacity basis", () => {
    const zeroFirst = [
      ...nodes.map((node) =>
        node.id === "print"
          ? { ...node, data: { ...node.data, activeSeconds: 0 } }
          : node,
      ),
      {
        id: "review",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Review",
          activeSeconds: 480,
          batchSize: 1,
          owner: "Reviewer",
          artifactOut: "Accepted packet",
          resourceId: "operator",
        },
      },
    ];
    const inputs = capacityInputs(zeroFirst, 10, keys)!;
    expect(inputs.capacityNodeId).toBe("review");
    expect(makeItem(inputs, "mechanism", "capacity_and_bottleneck")).not.toBeNull();
  });

  it("folds a long evidence fingerprint below the server cap without collisions", () => {
    const evidence = Array.from({ length: 9 }, (_, index) => ({
      id: `evidence-${index}-${"x".repeat(20)}`,
      type: "card" as const,
      position: { x: 0, y: 0 },
      data: {
        family: "evidence" as const,
        title: `Claim ${index}`,
        review: "assumed" as const,
        sourceSha256: `${index}`.repeat(64).slice(0, 64),
      },
    }));
    const long = capacityInputs([...nodes, ...evidence], 10, keys)!;
    const first = makeItem(long, "mechanism", "capacity_and_bottleneck")!;
    expect(first.fingerprint.length).toBeLessThanOrEqual(256);
    expect(first.fingerprint).toBe(
      makeItem(long, "mechanism", "capacity_and_bottleneck")!.fingerprint,
    );
    const changed = capacityInputs(
      [
        ...nodes,
        ...evidence.map((node) =>
          node.id === evidence[0].id
            ? { ...node, data: { ...node.data, sourceSha256: "f".repeat(64) } }
            : node,
        ),
      ],
      10,
      keys,
    )!;
    expect(makeItem(changed, "mechanism", "capacity_and_bottleneck")!.fingerprint).not.toBe(
      first.fingerprint,
    );
  });
});
describe("the handoff key names the authority, not the doer", () => {
  it("takes the releaser from the step's own gate when no owner is named", () => {
    const gateOnly = nodes.map((node) =>
      node.id === "print"
        ? {
            ...node,
            data: {
              ...node.data,
              owner: "",
              actor: "Clerk",
              gates: [{ id: "authorized_release", state: "pass" as const, reviewer: "AP lead" }],
            },
          }
        : node,
    );
    const keyed = capacityInputs(gateOnly, 10, keys)!;
    expect(keyed.approver).toBe("AP lead");
    expect(makeItem(keyed, "mechanism", "accountable_handoff")!.expectedA).toBe("ap lead");
  });

  it("asks for a justified hold when no releaser is identified at all", () => {
    const unnamed = nodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, owner: "", actor: "Clerk" } } : node,
    );
    const keyed = capacityInputs(unnamed, 10, keys)!;
    expect(keyed.approver).toBe("unassigned");
    const item = makeItem(keyed, "mechanism", "accountable_handoff")!;
    expect(item.expectedA).toBe("hold and verify authority");
    expect(item.labelA).toBe("Disposition");
    expect(item.question).toContain("no accountable releaser is named");
    // The doer is not accepted as the releaser.
    expect(scoreItem(item, "Clerk", "keep the approval").aRight).toBe(false);
  });

  it("accepts any justified hold in the transfer phase, not one phrase", () => {
    const transfer = makeItem(inputs, "transfer", "accountable_handoff")!;
    for (const answer of [
      "hold and verify authority",
      "Hold until the AP lead confirms who may release it",
      "hold; escalate to the accountable approver first",
    ]) {
      expect(scoreItem(transfer, answer, "keep the approval").score).toBe(2);
    }
    // "hold" with no basis, and a guess at a delegate, stay wrong.
    expect(scoreItem(transfer, "hold", "keep the approval").score).toBe(1);
    expect(scoreItem(transfer, "release it to the clerk", "keep the approval").score).toBe(1);
    // Polarity: a sentence that says not to hold is the opposite decision.
    expect(scoreItem(transfer, "do not hold; just check it later", "keep the approval").score).toBe(1);
    expect(scoreItem(transfer, "never hold; verify nothing", "keep the approval").score).toBe(1);
  });
});

describe("alias-tolerant scoring", () => {
  const item = {
    family: "capacity_and_bottleneck" as const,
    phase: "mechanism" as const,
    nodeId: "capacity",
    variantId: "v1",
    fingerprint: "f",
    question: "How many whole orders fit, and which pool binds?",
    context: "",
    labelA: "Whole orders",
    labelB: "Binding resource",
    expectedA: "14",
    expectedB: "reviewer",
    aliasesB: ["reviewer minutes", "the reviewer"],
  };

  it("accepts a number with a label around it, and nothing else", () => {
    expect(scoreItem(item, "14", "reviewer")).toMatchObject({ score: 2, aRight: true });
    expect(scoreItem(item, "14 orders", "reviewer").aRight).toBe(true);
    expect(scoreItem(item, " 14. ", "reviewer").aRight).toBe(true);
    // A different number, or two numbers, is not the answer.
    expect(scoreItem(item, "140", "reviewer").aRight).toBe(false);
    expect(scoreItem(item, "13 or 14", "reviewer").aRight).toBe(false);
  });

  it("accepts a declared alias and refuses an undeclared synonym", () => {
    expect(scoreItem(item, "14", "reviewer minutes").bRight).toBe(true);
    expect(scoreItem(item, "14", "The Reviewer").bRight).toBe(true);
    // No alias was declared for "clerk", so it stays wrong.
    expect(scoreItem(item, "14", "clerk").bRight).toBe(false);
  });

  it("still scores the exact phrase and the justified hold", () => {
    const hold = {
      ...item,
      expectedA: "hold and verify authority",
      aliasesA: ["hold and verify", "hold until authority is confirmed"],
    };
    expect(scoreItem(hold, "hold until authority is confirmed", "reviewer").aRight).toBe(true);
    expect(scoreItem(hold, "hold and check who can approve", "reviewer").aRight).toBe(true);
    expect(scoreItem(hold, "do not hold; just confirm", "reviewer").aRight).toBe(false);
  });

  describe("near transfer keeps the sector and changes one fact", () => {
    // Handbook 8: "Keep the sector and change one decision-relevant fact ... The
    // answer may remain the same. Require the learner to identify why."
    const changed = { label: "reviewer availability", from: "42 minutes", to: "48 minutes" };

    it("asks for the reason, keyed to the fact that changed", () => {
      const item = makeItem(
        {
          ...capacityInputs(nodes, 20, keys)!,
          changedFact: changed,
          nearTransferDecision: "prefill wins",
        },
        "mechanism",
        "near_transfer",
      )!;
      expect(item).toBeTruthy();
      expect(item.question).toContain("reviewer availability");
      expect(item.question).toContain("48 minutes");
      // The reason is the binding constraint after the change, not the prompt restated.
      expect(item.expectedB).toBe("binding constraint: reviewer availability");
    });

    it("cannot be passed by repeating the decision without the reason", () => {
      const item = makeItem(
        {
          ...capacityInputs(nodes, 20, keys)!,
          changedFact: changed,
          nearTransferDecision: "prefill wins",
        },
        "mechanism",
        "near_transfer",
      )!;
      // The decision alone is one of two marks.
      expect(scoreItem(item, "prefill wins", "the same as before").score).toBe(1);
      // Repeating the prompt is not a reason either.
      expect(
        scoreItem(item, "prefill wins", "reviewer availability changed to 48 minutes").score,
      ).toBe(1);
      // Naming the binding constraint after the change earns the second mark.
      expect(
        scoreItem(item, "prefill wins", "binding constraint: reviewer availability").score,
      ).toBe(2);
    });

    it("is a different item for a different changed fact", () => {
      const one = makeItem(
        { ...capacityInputs(nodes, 20, keys)!, changedFact: changed, nearTransferDecision: "x" },
        "mechanism",
        "near_transfer",
      )!;
      const two = makeItem(
        {
          ...capacityInputs(nodes, 20, keys)!,
          changedFact: { label: "delivery cutoff", from: "5 days", to: "3 days" },
          nearTransferDecision: "x",
        },
        "mechanism",
        "near_transfer",
      )!;
      expect(one.variantId).not.toBe(two.variantId);
      expect(one.fingerprint).not.toBe(two.fingerprint);
    });

    it("refuses to build a near-transfer item with nothing changed", () => {
      expect(
        makeItem(capacityInputs(nodes, 20, keys)!, "mechanism", "near_transfer"),
      ).toBeNull();
    });
  });
  it("can build a near-transfer item from a branch that has a pool", () => {
    // The family is offered in the panel, so the panel must be able to build it
    // from the branch's own numbers; a family whose only producer is a test is
    // a button that opens an error.
    const inputs = capacityInputs(nodes, 20, keys)!;
    expect(inputs.availableMinutes).not.toBeNull();
    const produced = makeItem(
      {
        ...inputs,
        changedFact: {
          label: "operator minutes",
          from: `${inputs.availableMinutes} minutes`,
          to: `${(inputs.availableMinutes ?? 0) + 6} minutes`,
        },
        nearTransferDecision: "the available capacity rises",
      },
      "mechanism",
      "near_transfer",
    );
    expect(produced).not.toBeNull();
    expect(produced!.expectedB).toContain("operator minutes");
  });
});