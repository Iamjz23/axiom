import { describe, expect, it } from "vitest";
import { sideOf } from "../../src/domain/compare";
import { candidateCases, evaluateCandidate } from "../../src/domain/evaluateCandidate";
import { instantiatePack, packById } from "../../src/domain/packs";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { ROUTE_PRESETS } from "../../src/state/blueprint";

function side(name: string, nodes = seedNodes, units = 10) {
  return sideOf({ name, nodes, edges: seedEdges, requestedUnits: units });
}

const contract = {
  metric: "weekly_contribution_delta" as const,
  owner: "Shop owner",
  stopRule: "Stop if a label is misprinted.",
  sampleAccess: "available" as const,
  requiredConditions: ["proof_approved"],
};

const reviewed = [{ decisive: true, reviewed: true }];

function evaluate(overrides: Partial<Parameters<typeof evaluateCandidate>[0]> = {}) {
  return evaluateCandidate({
    contract,
    baseline: side("Baseline"),
    candidate: side("Baseline copy"),
    cases: [10],
    claims: reviewed,
    baselineRev: 3,
    candidateRev: 0,
    ...overrides,
  });
}

describe("candidate evaluation", () => {
  it("refuses Ready for typed estimates with no saved comparison", () => {
    const verdict = evaluate({ baseline: null, candidate: null });
    expect(verdict.verdict).toBe("check_first");
    expect(verdict.reasons.join(" ")).toContain("No saved baseline and candidate comparison");
    expect(verdict.question).toContain("Which single field");
  });

  it("is Check first when the metric is unknown on one side", () => {
    const unpriced = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    );
    const verdict = evaluate({
      baseline: side("Baseline"),
      candidate: side("Unpriced", unpriced),
    });
    expect(verdict.verdict).toBe("check_first");
    expect(verdict.reasons.join(" ")).toContain("contribution is unknown");
    expect(verdict.question).toContain("price");
  });

  it("parks a candidate that fails a required condition", () => {
    const failed = seedNodes.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, gates: [{ id: "proof_approved", state: "fail" as const }] } }
        : node,
    );
    const verdict = evaluate({ candidate: side("Failed gate", failed) });
    expect(verdict.verdict).toBe("parked");
    expect(verdict.reasons.join(" ")).toContain("proof_approved");
  });

  it("parks a candidate with no upside and holds a candidate that loses on one case", () => {
    const worse = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, unitCents: 3700 } } : node,
    );
    expect(evaluate({ candidate: side("Costlier", worse) }).verdict).toBe("parked");

    // Cheaper AND less batched: wins at ten units, loses at six.
    const mixed = seedNodes.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, ...ROUTE_PRESETS.pooled, unitCents: 2100 } }
        : node.id === "demand"
          ? { ...node, data: { ...node.data, promisedDays: 5 } }
          : node,
    );
    const verdict = evaluate({
      baseline: side("Individual", seedNodes, 10),
      candidate: side("Pooled", mixed, 10),
      cases: [6, 10],
      contract: { ...contract, metric: "weekly_contribution_delta" },
    });
    expect(verdict.rows.length).toBe(2);
    expect(["check_first", "parked"]).toContain(verdict.verdict);
  });

  it("is Ready only when every case wins, the claims are reviewed and an owner can stop it", () => {
    const cheaper = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, unitCents: 2000 } } : node,
    );
    const ready = evaluate({
      baseline: side("Baseline", seedNodes, 6),
      candidate: side("Cheaper", cheaper, 6),
      cases: [6, 8],
    });
    expect(ready.verdict).toBe("ready");
    expect(ready.reasons.join(" ")).toContain("Every tested case improves");

    const unreviewed = evaluate({
      baseline: side("Baseline", seedNodes, 6),
      candidate: side("Cheaper", cheaper, 6),
      cases: [6, 8],
      claims: [{ decisive: true, reviewed: false }],
    });
    expect(unreviewed.verdict).toBe("check_first");
    expect(unreviewed.reasons.join(" ")).toContain("decisive claim(s)");

    const noOwner = evaluate({
      baseline: side("Baseline", seedNodes, 6),
      candidate: side("Cheaper", cheaper, 6),
      cases: [6, 8],
      contract: { ...contract, owner: "" },
    });
    expect(noOwner.verdict).toBe("check_first");
    expect(noOwner.question).toContain("Who can run and stop");
  });

  it("measures review minutes at a common number of completions", () => {
    // The candidate does less work per case, so it completes more; the released
    // minutes must be read at the smaller common output, not at its own total.
    const faster = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 600 } } : node,
    );
    const verdict = evaluate({
      contract: { ...contract, metric: "review_minutes_released" },
      baseline: side("Baseline", seedNodes, 10),
      candidate: side("Faster", faster, 10),
      cases: [10],
    });
    expect(verdict.verdict).toBe("ready");
    expect(verdict.rows[0].delta).toBeGreaterThan(0);
    // Both are read at the eight orders the baseline can actually complete.
    expect(verdict.rows[0].baseline).toBe(96);
    expect(verdict.rows[0].candidate).toBe(80);
    expect(verdict.rows[0].delta).toBe(16);
  });

  it("reads a named pool on both sides and never substitutes another", () => {
    // Handbook M1.1: "A requested named pool must resolve on both sides at the
    // same number of completions." The old selector fell back to the binding
    // pool, so an absent "specialist" still produced a plausible 36 minutes.
    const faster = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 600 } } : node,
    );
    const named = evaluate({
      contract: { ...contract, metric: "review_minutes_released", pool: "operator" },
      baseline: side("Baseline", seedNodes, 10),
      candidate: side("Faster", faster, 10),
      cases: [10],
    });
    expect(named.verdict).toBe("ready");
    expect(named.rows[0]).toMatchObject({ baseline: 96, candidate: 80, delta: 16 });

    const missing = evaluate({
      contract: { ...contract, metric: "review_minutes_released", pool: "specialist" },
      baseline: side("Baseline", seedNodes, 10),
      candidate: side("Faster", faster, 10),
      cases: [10],
    });
    expect(missing.verdict).toBe("check_first");
    // The metric row exists and its value is unknown; no other pool answers.
    expect(missing.rows).toEqual([{ units: 10, baseline: null, candidate: null, delta: null }]);
    expect(missing.reasons.join(" ")).toContain("specialist");
    expect(missing.reasons.join(" ")).toContain("not substituted");
  });

  it("refuses Ready when a mandatory condition is absent rather than failed", () => {
    // Intersecting failed gate ids let an absent mandatory condition escape the
    // check: the candidate was Ready with a gate that was never recorded.
    const faster = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 600 } } : node,
    );
    const absent = evaluate({
      contract: {
        ...contract,
        metric: "review_minutes_released",
        requiredConditions: ["additional_approval"],
      },
      baseline: side("Baseline", seedNodes, 10),
      candidate: side("Faster", faster, 10),
      cases: [10],
    });
    expect(absent.verdict).toBe("check_first");
    expect(absent.reasons.join(" ")).toContain("additional_approval");
    expect(absent.rows).toEqual([]);
    expect(absent.question).toContain("record that condition");
  });

  it("will not claim a delta for incomparable revisions", () => {
    const usd = seedNodes.map((node) =>
      node.id === "score" ? { ...node, data: { ...node.data, currency: "USD" as const } } : node,
    );
    const verdict = evaluate({ candidate: side("USD fork", usd, 10) });
    expect(verdict.verdict).toBe("check_first");
    expect(verdict.reasons.join(" ")).toContain("currencies differ");
  });

  it("reads scenario volumes from the stored case strings", () => {
    expect(candidateCases({ low: "8", base: "12", high: "12" })).toEqual([8, 12]);
    expect(candidateCases({ low: "", base: null, high: "nope" })).toEqual([]);
  });
});
describe("the selector on a throughput contract", () => {
  /**
   * Handbook section 9, "Ranking and falsification": the AP prefill route loses
   * on throughput at 42 reviewer minutes, ties at 45 and wins at 48, and an
   * unknown required approval suppresses Ready. Every number here is the
   * handbook's own hand calculation, read through the case engine.
   */
  const pack = packById("ap-exception")!;

  function apSides(reviewerMinutes: number, approval: "pass" | "unknown" = "pass") {
    const seed = instantiatePack(pack);
    const withPool = seed.nodes.map((node) =>
      node.id === "ap-reviewer-pool"
        ? { ...node, data: { ...node.data, availableSeconds: reviewerMinutes * 60 } }
        : node,
    );
    const candidateNodes = withPool.map((node) =>
      node.id === "ap-match"
        ? { ...node, data: { ...node.data, activeSeconds: 4 * 60 } }
        : node.id === "ap-release"
          ? {
              ...node,
              data: {
                ...node.data,
                activeSeconds: 3 * 60,
                gates: node.data.gates?.map((gate) => gate.id === "authorized_release"
                  ? { ...gate, state: approval } : gate),
              },
            }
          : node,
    );
    const sideFor = (name: string, nodes: typeof seed.nodes) =>
      sideOf({ name, nodes, edges: seed.edges, requestedUnits: 20 });
    return { baseline: sideFor("Baseline", withPool), candidate: sideFor("Prefilled", candidateNodes) };
  }

  const throughputContract = {
    metric: "throughput" as const,
    owner: "AP lead",
    stopRule: "Any unapproved release stops the trial.",
    sampleAccess: "available" as const,
    requiredConditions: ["authorized_release"],
  };

  function verdictAt(reviewerMinutes: number, approval: "pass" | "unknown" = "pass") {
    const sides = apSides(reviewerMinutes, approval);
    return evaluateCandidate({
      contract: throughputContract,
      ...sides,
      cases: [20],
      claims: [],
      baselineRev: 1,
      candidateRev: 2,
    });
  }

  it("loses at 42, ties at 45 and wins at 48 reviewer minutes", () => {
    const loses = verdictAt(42);
    expect(loses.rows[0]).toMatchObject({ units: 20, baseline: 15, candidate: 14, delta: -1 });
    expect(loses.verdict).toBe("parked");
    expect(loses.reasons.join(" ")).toContain("No upside");

    const ties = verdictAt(45);
    expect(ties.rows[0]).toMatchObject({ baseline: 15, candidate: 15, delta: 0 });
    expect(ties.verdict).toBe("parked");

    const wins = verdictAt(48);
    expect(wins.rows[0]).toMatchObject({ baseline: 15, candidate: 16, delta: 1 });
    expect(wins.verdict).toBe("ready");
    expect(wins.reasons.join(" ")).toContain("completed units");
  });

  it("does not promote a faster fork that dropped the release condition", () => {
    const { baseline, candidate } = apSides(48);
    const changed = structuredClone(candidate.nodes);
    const step = changed.find((n) => n.id === "ap-release")!;
    expect(step.data.gates?.[0].condition).toBe("an authorized reviewer releases the exception");
    delete step.data.gates![0].condition;
    const result = evaluate({ contract: throughputContract, baseline, cases: [20],
      candidate: sideOf({ name: "Dropping policy", nodes: changed, edges: candidate.edges, requestedUnits: 20 }) });
    expect(result.verdict).toBe("check_first");
    expect(result.rows).toEqual([]);
  });

  it("suppresses Ready when the required approval is unknown", () => {
    const held = verdictAt(48, "unknown");
    expect(held.verdict).toBe("check_first");
    expect(held.rows[0].delta).toBeNull();
    expect(held.reasons.join(" ")).toContain("unknown");
    expect(held.question).toContain("required condition");
  });

  describe("confidence of the inputs is its own axis", () => {
  // Handbook 9 item 5: "Add confidence of inputs as a separate axis from outcome
  // sign." The same arithmetic can rest on measured fields or on asserted ones,
  // and the verdict must not be the only thing the operator sees.
  const fields = (supported: boolean) => [
    { label: "reviewer minutes", supported },
    { label: "clerk minutes", supported },
  ];

  it("reports a measured set when every named input is supported", () => {
    const verdict = evaluateCandidate({
      ...apSides(48),
      contract: throughputContract,
      cases: [20],
      claims: [],
      baselineRev: 1,
      candidateRev: 2,
      inputFields: fields(true),
    });
    expect(verdict.inputConfidence).toBe("measured");
    expect(verdict.confidenceBasis.assumed).toBe(0);
  });

  it("keeps an assumed win a win but says the inputs are asserted", () => {
    const verdict = evaluateCandidate({
      ...apSides(48),
      contract: throughputContract,
      cases: [20],
      claims: [],
      baselineRev: 1,
      candidateRev: 2,
      inputFields: fields(false),
    });
    // The outcome sign is unchanged; only the confidence axis moves.
    expect(verdict.verdict).toBe(verdictAt(48).verdict);
    expect(verdict.inputConfidence).toBe("assumed");
    // The verdict line stays about the outcome; the axis carries the evidence.
    expect(verdict.reasons.join(" ")).not.toMatch(/asserted, not measured/);
    expect(verdict.confidenceBasis.assumed).toBe(2);
    expect(verdict.confidenceBasis.gaps).toContain("reviewer minutes");
  });

  it("calls a partly supported set mixed and names the gap", () => {
    const verdict = evaluateCandidate({
      ...apSides(48),
      contract: throughputContract,
      cases: [20],
      claims: [],
      baselineRev: 1,
      candidateRev: 2,
      inputFields: [
        { label: "reviewer minutes", supported: true },
        { label: "clerk minutes", supported: false },
      ],
    });
    expect(verdict.inputConfidence).toBe("mixed");
    expect(verdict.confidenceBasis).toEqual({
      supported: 1,
      assumed: 1,
      gaps: ["clerk minutes"],
    });
  });

  it("treats an unnamed input set as assumed rather than as a pass", () => {
    const verdict = evaluateCandidate({
      ...apSides(48),
      contract: throughputContract,
      cases: [20],
      claims: [],
      baselineRev: 1,
      candidateRev: 2,
    });
    expect(verdict.inputConfidence).toBe("assumed");
    expect(verdict.confidenceBasis.gaps.length).toBeGreaterThan(0);
  });
  });
});

/**
 * Handbook decision-repair table, row 2 (D-04): the print step shortened from
 * 720 to 360 seconds for six items. Vary ONE thing at a time. Every number is
 * the handbook's own hand calculation: 6 x 720 s = 72 min, 6 x 360 s = 36 min.
 */
describe("F04 oracle: named pool and mandatory condition, one change at a time", () => {
  const halved = seedNodes.map((node) =>
    node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 360 } } : node,
  );
  const minutesContract = (overrides: Record<string, unknown> = {}) => ({
    ...contract,
    metric: "review_minutes_released" as const,
    pool: "operator",
    ...overrides,
  });
  const run = (overrides: Partial<Parameters<typeof evaluateCandidate>[0]> = {}) =>
    evaluateCandidate({
      contract: minutesContract(),
      baseline: side("Baseline", seedNodes, 6),
      candidate: side("Halved", halved, 6),
      cases: [6],
      claims: reviewed,
      baselineRev: 3,
      candidateRev: 0,
      ...overrides,
    });
  const withGate = (state: "pass" | "fail" | "unknown" | null, id = "proof_approved") =>
    halved.map((node) =>
      node.id === "print"
        ? {
            ...node,
            data: {
              ...node.data,
              gates: state === null ? [] : [{ id, state }],
            },
          }
        : node,
    );

  it("a valid operator pool and a passing gate read 72 against 36 minutes", () => {
    const verdict = run();
    expect(verdict.rows).toEqual([{ units: 6, baseline: 72, candidate: 36, delta: 36 }]);
    expect(verdict.verdict).toBe("ready");
    expect(verdict.lowerBounds).toEqual([]);
  });

  it("a missing specialist pool gives unknown minutes, never the operator's 36", () => {
    const verdict = run({ contract: minutesContract({ pool: "specialist" }) });
    expect(verdict.verdict).toBe("check_first");
    // The row is there and its value is unknown on both sides.
    expect(verdict.rows).toEqual([{ units: 6, baseline: null, candidate: null, delta: null }]);
    const text = verdict.reasons.join(" ");
    expect(text).toContain("“specialist”");
    expect(text).toContain("unknown");
    expect(text).toContain("not substituted");
    // No sentence describes savings for a substitute pool.
    expect(text).not.toMatch(/\b36\b|\b72\b|released|saves?\b/i);
    expect(verdict.question).toContain("Which pool holds this work");
  });

  it("a valid pool with an absent mandatory gate is Check first", () => {
    const verdict = run({
      contract: minutesContract({ requiredConditions: ["additional_approval"] }),
    });
    expect(verdict.verdict).toBe("check_first");
    expect(verdict.reasons.join(" ")).toContain("additional_approval");
    expect(verdict.rows).toEqual([]);
  });

  it("a valid pool with an unknown mandatory gate is Check first with no delta", () => {
    const verdict = run({ candidate: side("Halved", withGate("unknown"), 6) });
    expect(verdict.verdict).toBe("check_first");
    expect(verdict.rows.every((row) => row.delta === null)).toBe(true);
    expect(verdict.reasons.join(" ")).toContain("unknown");
  });

  it("a failed mandatory gate parks the candidate", () => {
    const verdict = run({ candidate: side("Halved", withGate("fail"), 6) });
    expect(verdict.verdict).toBe("parked");
    expect(verdict.reasons.join(" ")).toContain("proof_approved");
  });

  it("an incomplete load keeps its lower bound apart from the exact minutes", () => {
    // Six setups of 10 minutes are known; the active time is not. The pool's
    // true load is unknown, but it cannot be less than 60 minutes.
    const incomplete = halved.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, activeSeconds: null, setupSeconds: 600 } }
        : node,
    );
    const verdict = run({ candidate: side("Incomplete", incomplete, 6) });
    expect(verdict.verdict).toBe("check_first");
    // No exact figure is claimed on either side of the row.
    expect(verdict.rows[0]).toMatchObject({ units: 6, candidate: null, delta: null });
    expect(verdict.lowerBounds).toEqual([
      { units: 6, side: "candidate", pool: "operator", minutes: 60 },
    ]);
    const text = verdict.reasons.join(" ");
    expect(text).toContain("Lower bound only, not an exact figure");
    expect(text).toContain("at least 60 min");
  });
});

describe("R1-11: money is compared exactly", () => {
  // 3 units at 2^53 - 1 cents each is above 2^53, where a Number cannot tell two
  // contributions one cent apart. The candidate here saves exactly one cent of
  // fixed weekly cost.
  const priced = (fixedWeeklyCents: number) =>
    seedNodes.map((node) => {
      if (node.id === "demand") {
        return { ...node, data: { ...node.data, requestedUnits: 3, unitPriceCents: 9_007_199_254_740_991 } };
      }
      if (node.data.family === "economics") {
        return { ...node, data: { ...node.data, fixedWeeklyCents } };
      }
      return node;
    });

  it("sees a one-cent improvement above 2^53 instead of a tie", () => {
    const baseline = side("Baseline", priced(1), 3);
    const candidate = side("Candidate", priced(0), 3);
    // The premise: the two contributions really are one cent apart as exact
    // integers, and equal once squeezed through a double.
    const left = BigInt(baseline.contributionCents as string);
    const right = BigInt(candidate.contributionCents as string);
    expect(right - left).toBe(1n);
    expect(left).toBeGreaterThan(2n ** 53n);
    expect(Number(left)).toBe(Number(right));

    const verdict = evaluate({ baseline, candidate, cases: [3] });
    expect(verdict.rows[0].delta).toBe(1);
    expect(verdict.verdict).not.toBe("parked");
    expect(verdict.reasons.join(" ")).not.toContain("No upside");
  });

  it("sees a one-cent loss above 2^53 instead of a tie", () => {
    const baseline = side("Baseline", priced(0), 3);
    const candidate = side("Candidate", priced(1), 3);
    const verdict = evaluate({ baseline, candidate, cases: [3] });
    expect(verdict.rows[0].delta).toBe(-1);
    expect(verdict.verdict).toBe("parked");
  });
});

describe("V1.3: exact shortlist, numeric-only history", () => {
  function amount(fixedWeeklyCents: number, price: number | null = 900_719_925_475, unitCents = 0) {
    const nodes = structuredClone(seedNodes);
    Object.assign(nodes[0].data, { requestedUnits: 10_000, unitPriceCents: price });
    Object.assign(nodes[1].data, { activeSeconds: 1, rateCentsPerHour: 0, unitCents });
    nodes[2].data.availableSeconds = 10_000;
    nodes[3].data.fixedWeeklyCents = fixedWeeklyCents;
    return side("Serial", nodes, 10_000);
  }
  const run = (baseline: ReturnType<typeof side>, candidate: ReturnType<typeof side>) =>
    evaluate({ baseline, candidate, cases: [10_000] });

  it.each([false, true])("keeps a one-cent win/loss without persisting rounded endpoints (negative %s)", (negative) => {
    const high = negative ? amount(992, 0, 900_719_925_474) : amount(9007);
    const low = negative ? amount(993, 0, 900_719_925_474) : amount(9008);
    expect(high.contributionCents).toBe(negative ? "-9007199254740992" : "9007199254740993");
    expect(low.contributionCents).toBe(negative ? "-9007199254740993" : "9007199254740992");
    for (const [a, b, delta] of [[low, high, 1], [high, low, -1], [high, high, 0]] as const) {
      const result = run(a, b);
      expect(result.verdict).toBe(delta === 1 ? "ready" : "parked");
      expect(result.rows).toEqual([{ units: 10_000, baseline: null, candidate: null, delta }]);
      expect(result.reasons.join(" ")).toContain(a.contributionCents);
      expect(result.reasons.join(" ")).toContain(b.contributionCents);
      expect(() => JSON.stringify(result)).not.toThrow();
    }
  });
  it("distinguishes an unsafe delta from an unknown contribution, including explicit zero", () => {
    const high = amount(9007), zero = amount(0, 0), missing = amount(0, null);
    const win = run(zero, high), loss = run(high, zero);
    expect(win.verdict).toBe("ready");
    expect(loss.verdict).toBe("parked");
    expect(win.rows[0]).toMatchObject({ baseline: 0, candidate: null, delta: null });
    expect(loss.rows[0]).toMatchObject({ baseline: null, candidate: 0, delta: null });
    expect(win.reasons.join(" ")).toContain("+9007199254740993");
    expect(loss.reasons.join(" ")).toContain("-9007199254740993");
    const unresolved = run(zero, missing);
    expect(unresolved.verdict).toBe("check_first");
    expect(unresolved.rows).toEqual([{ units: 10_000, baseline: 0, candidate: null, delta: null }]);
    expect(unresolved.reasons.join(" ")).toMatch(/unknown/i);
  });
  it("subtracts ticks before converting a one-tick saving to minutes", () => {
    const short = structuredClone(seedNodes), long = structuredClone(seedNodes);
    short[1].data.activeSeconds = long[1].data.activeSeconds = 1;
    long[1].data.reworkBps = 1;
    const result = evaluate({ contract: { ...contract, metric: "review_minutes_released" },
      baseline: side("Long", long, 1), candidate: side("Short", short, 1), cases: [1] });
    expect(result.verdict).toBe("ready");
    expect(result.rows[0].delta).toBe(1 / 600_000);
  });
  it("a candidate's test owner does not establish a missing or changed decision owner", () => {
    const unknown = structuredClone(seedNodes), cheap = structuredClone(seedNodes);
    unknown[0].data.decisionOwner = cheap[0].data.decisionOwner = "\u0085\ufeff";
    cheap[1].data.unitCents = 0;
    const both = evaluate({ baseline: side("A", unknown), candidate: side("B", cheap) });
    expect(both.rows[0].delta).toBeGreaterThan(0);
    expect(both.verdict).toBe("check_first");
    expect(both.question).toMatch(/owner|decision/i);
    cheap[0].data.decisionOwner = "Another owner";
    const changed = evaluate({ candidate: side("B", cheap) });
    expect(changed.verdict).toBe("check_first");
    expect(changed.rows).toEqual([]);
  });
});

describe("V1.3: bounded scenarios preserve the actual decision", () => {
  it("will not turn a failed buyer window into a win by avoiding every loss-making order", () => {
    const current = structuredClone(seedNodes), refused = structuredClone(seedNodes);
    current[0].data.unitPriceCents = refused[0].data.unitPriceCents = 0;
    refused[0].data.promisedDays = 6;
    const result = evaluate({ baseline: side("A", current), candidate: side("B", refused) });
    expect(result.verdict).toBe("parked");
    expect(result.reasons.join(" ")).toContain("delivery_window");
    expect(result.rows).toEqual([]);
  });
  it("does not silently round an invalid demand or emit out-of-contract numeric rows", () => {
    expect(candidateCases({ low: "1.4", base: "1e3", high: "10001" })).toEqual([]);
    for (const units of [-1, 1.5, 10_001, Number.MAX_VALUE]) {
      const result = evaluate({ cases: [units] });
      expect(result.verdict).toBe("check_first");
      expect(result.rows).toEqual([]);
    }
  });
  it("keeps the safe small scenario visible when a large scenario needs exact text", () => {
    const sides = (fixed: number) => {
      const nodes = structuredClone(seedNodes);
      Object.assign(nodes[0].data, { requestedUnits: 10000, unitPriceCents: 900719925475 });
      Object.assign(nodes[1].data, { activeSeconds: 1, rateCentsPerHour: 0, unitCents: 0 });
      nodes[2].data.availableSeconds = 10000;
      nodes[3].data.fixedWeeklyCents = fixed;
      return side("Serial", nodes, 10000);
    };
    const result = evaluate({ baseline: sides(9008), candidate: sides(9007), cases: [1, 10000] });
    expect(result.reasons.join(" ")).toMatch(/900719916467.*900719916468.*9007199254740993/);
  });
});
