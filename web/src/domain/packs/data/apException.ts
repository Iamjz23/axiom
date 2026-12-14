import type { ScenarioPack } from "../manifest";

/**
 * Internal invoice exception · "Release or hold this exception?"
 *
 * Handbook 7.7 and the worked two-pool exercise in section 7: 20 eligible
 * exceptions, 120 clerk minutes, 42 reviewer minutes, 8 clerk minutes and 2
 * reviewer minutes per case. The baseline therefore completes 15 cases, the
 * prefilled-evidence variant completes 14, and the reviewer crosses the
 * baseline at 48 minutes. Those three numbers are the pack's golden fixture.
 *
 * No selling price exists: an internal function funds the work, so the result
 * is throughput and occupied minutes, never a contribution.
 */
export const apExceptionPack: ScenarioPack = {
  id: "ap-exception",
  idPrefix: "ap",
  version: 1,
  title: "Invoice exceptions — one week",
  industry: "Finance operations",
  decision: "Release or hold an invoice exception?",
  beneficiary: "Finance function",
  unit: "invoice exception",
  paidWhen: null,
  releaseOwner: "AP lead",
  artifact: "a dated disposition memo for the exception",
  exception: "EXC-2061: a duplicate-flag exception sharing receipt GRN-1180 with EXC-2055, held for the AP lead.",
  rival: "The hold is caused by an inaccurate supplier reference, not by the missing receipt.",
  reversingObservation:
    "Reviewer minutes available before the weekly cutoff stay at 42 while receipts arrive complete; then the prefilled route cannot win on throughput.",
  stopCondition:
    "Any unapproved release or unresolved matching discrepancy stops the redesign; a confirmed duplicate must never be released.",
  limitations:
    "Invoice amounts, currencies and any cash effect are not modeled. The case measures released exceptions per week and reviewer minutes; releasing a confirmed duplicate remains a stop condition, not a modeled cost.",
  mainMetric: { kind: "throughput", unit: "exception", period: "week" },
  graph: {
    schema_version: 1,
    nodes: [
      {
        id: "demand",
        type: "card",
        position: { x: 40, y: 40 },
        data: {
          family: "demand",
          title: "Invoice exceptions",
          subtitle: "duplicate-flag exceptions in one week",
          requestedUnits: 20,
          unitLabel: "exception",
          decisionOwner: "AP lead",
          unitPriceCents: null,
          promisedDays: null,
          buyerMaxDays: null,
          cohort: "duplicate-flag exceptions arriving before the weekly cutoff",
          actor: "Suppliers and internal budget owners",
          tag: "Unstructured Intake",
          detail: "One invoice exception adjudicated with a documented disposition.",
        },
      },
      {
        id: "match",
        type: "card",
        position: { x: 380, y: 300 },
        data: {
          family: "process",
          title: "Match receipt",
          actor: "AP clerk",
          tag: "Rule Check",
          artifactIn: "Invoice and purchase order",
          artifactOut: "Matched evidence pack",
          owner: "AP clerk",
          resourceId: "clerk",
          batchSize: 1,
          activeSeconds: 480,
          setupSeconds: 0,
          rateCentsPerHour: 4500,
          reworkBps: 0,
          unitCents: 0,
          repeatCents: 0,
          setupCents: 0,
          gates: [
            {
              id: "duplicate_checked",
              state: "pass",
              reviewer: "AP clerk",
              condition: "the invoice is checked against open purchase orders and receipts",
            },
          ],
        },
      },
      {
        id: "release",
        type: "card",
        position: { x: 700, y: 300 },
        data: {
          family: "process",
          title: "Release exception",
          actor: "AP reviewer",
          tag: "Human Liability",
          artifactIn: "Matched evidence pack",
          artifactOut: "Disposition memo",
          owner: "AP reviewer",
          resourceId: "reviewer",
          batchSize: 1,
          activeSeconds: 120,
          setupSeconds: 0,
          rateCentsPerHour: 5200,
          reworkBps: 0,
          unitCents: 0,
          repeatCents: 0,
          setupCents: 0,
          gates: [
            {
              id: "authorized_release",
              state: "pass",
              reviewer: "AP lead",
              condition: "an authorized reviewer releases the exception",
            },
          ],
        },
      },
      {
        id: "clerk-pool",
        type: "card",
        position: { x: 380, y: 40 },
        data: {
          family: "constraint",
          title: "Clerk minutes",
          resourceId: "clerk",
          resourceLabel: "clerk minutes this week",
          availableSeconds: 7200,
          detail: "One hundred and twenty clerk minutes, shared by every matching step.",
        },
      },
      {
        id: "reviewer-pool",
        type: "card",
        position: { x: 700, y: 40 },
        data: {
          family: "constraint",
          title: "Reviewer minutes",
          resourceId: "reviewer",
          resourceLabel: "reviewer minutes this week",
          availableSeconds: 2520,
          detail: "Forty-two reviewer minutes, the pool that binds the prefilled route.",
        },
      },
      {
        id: "score",
        type: "card",
        position: { x: 1020, y: 40 },
        data: {
          family: "economics",
          title: "Exceptions released",
          subtitle: "no selling price is known",
          currency: "CAD",
          perspective: "finance function",
          fixedWeeklyCents: null,
          // The register the disposition memo prints. Synthetic, and the
          // ambiguous pair shares one receipt on purpose.
          exceptionRegister: [
            {
              id: "case-exc-2055",
              caseKey: "EXC-2055",
              duplicateCandidate: false,
              receiptReference: "GRN-1180",
              amountMinor: 42_000,
              currency: "CAD",
              path: "standard",
              verifier: "AP clerk",
              decidedAt: "2026-12-01",
              outcome: "released",
              note: "Matched to the receipt on first pass.",
            },
            {
              id: "case-exc-2061",
              caseKey: "EXC-2061",
              duplicateCandidate: true,
              receiptReference: "GRN-1180",
              amountMinor: 42_000,
              currency: "CAD",
              path: "exception",
              verifier: "AP lead",
              decidedAt: "2026-12-02",
              outcome: "held",
              note: "Same receipt as EXC-2055: which invoice does it match?",
            },
            {
              id: "case-exc-2074",
              caseKey: "EXC-2074",
              duplicateCandidate: true,
              receiptReference: "GRN-1219",
              amountMinor: 18_500,
              currency: "CAD",
              path: "exception",
              verifier: "AP lead",
              decidedAt: "2026-12-04",
              outcome: "escalated",
              note: "Second submission of the same invoice; escalated to the AP lead.",
            },
            {
              id: "case-exc-2088",
              caseKey: "EXC-2088",
              duplicateCandidate: false,
              receiptReference: "GRN-1244",
              amountMinor: 9_900,
              currency: "CAD",
              path: "standard",
              verifier: "AP clerk",
              decidedAt: "2026-12-05",
              outcome: "released",
              note: "Clean match; released inside the cutoff.",
            },
          ],
        },
      },
      {
        id: "evidence-policy",
        type: "card",
        position: { x: 40, y: 300 },
        data: {
          family: "evidence",
          title: "Release policy",
          quote:
            "A release needs a matched receipt and a reviewer with release authority; a duplicate flag stays a hold until it is resolved.",
          sourceTitle: "Training fixture (synthetic)",
          review: "assumed",
          subject: "release condition",
          period: "current policy",
          units: "exceptions",
          eligibility: "duplicate-flag exceptions",
          direction: "requires matched receipt and authority",
        },
      },
      {
        id: "action-hold",
        type: "card",
        position: { x: 700, y: 560 },
        data: {
          family: "action",
          title: "Challenge the hold",
          verb: "Challenge",
          detail: "Is the missing receipt the cause, or an out-of-date supplier reference?",
        },
      },
    ],
    edges: [
      {
        id: "flow-demand-match",
        source: "demand",
        target: "match",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
      {
        id: "flow-match-release",
        source: "match",
        target: "release",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
      {
        id: "flow-release-score",
        source: "release",
        target: "score",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
      {
        id: "pool-match",
        source: "clerk-pool",
        target: "match",
        sourceHandle: "resource_out",
        targetHandle: "resource_in",
        relation: "uses_resource",
      },
      {
        id: "pool-release",
        source: "reviewer-pool",
        target: "release",
        sourceHandle: "resource_out",
        targetHandle: "resource_in",
        relation: "uses_resource",
      },
      {
        id: "evidence-match",
        source: "evidence-policy",
        target: "match",
        sourceHandle: "evidence_out",
        targetHandle: "evidence_in",
        relation: "attaches_evidence",
      },
      {
        id: "action-release",
        source: "action-hold",
        target: "release",
        sourceHandle: "action_out",
        targetHandle: "action_in",
        relation: "targets",
      },
    ],
  },
  sources: [
    {
      key: "ap-release-policy",
      title: "Release policy (synthetic)",
      attribution: "AXIOM training fixture (synthetic); no real ledger or supplier was inspected",
      capturedAt: "2026-12-06",
      allowedUse: "synthetic",
      text:
        "A release needs a matched receipt and a reviewer with release authority. " +
        "A duplicate flag stays a hold until the pair is resolved; a missing receipt and an " +
        "inaccurate supplier reference look identical to the requester.",
    },
  ],
  examples: [
    {
      key: "exc-2041",
      kind: "ordinary",
      unit: "invoice exception",
      outcome: "receipt matched on the first pass and the reviewer released it in two minutes",
    },
    {
      key: "exc-2055",
      kind: "exception",
      unit: "invoice exception",
      outcome: "duplicate flagged, receipt missing, held for the AP lead",
    },
    {
      key: "exc-2066",
      kind: "held-out",
      unit: "invoice exception",
      outcome: "outcome withheld for the transfer item",
    },
  ],
  // D-32: the optional human path beside the machine-assisted route. It is not
  // modelled as a branch edit; it is the price the reviewer pays when the draft
  // is missing, wrong or refused by the issuer's policy.
  manualFallback: {
    id: "ap-manual-fallback",
    label: "Reviewer redoes the release by hand",
    nodeId: "release",
    owner: "AP reviewer",
    seconds: 120,
    condition: "the machine draft is missing, wrong, or the issuer forbids machine-assisted release",
    detail:
      "Optional: the reviewer releases from the matched evidence pack at the original two minutes. Keep it wherever the local policy forbids machine release or a draft fails the check; the machine never releases on its own.",
  },
  // D-32: "about 20%" is an assumption with a small-cohort integer count. Four
  // of twenty is 20%, but three (15%) and five (25%) are equally compatible at
  // this cohort size, and the register's rows are illustrations, not a sample.
  assumedShares: [
    {
      id: "duplicate-share",
      label: "Duplicate-flag share",
      numerator: 4,
      denominator: 20,
      observedIn: "the exception register (four illustrative rows, not a population)",
      detail:
        "The numerator and denominator are an assumption for a small cohort, not an observed mix. At twenty cases, three of twenty (15%) and five of twenty (25%) are equally compatible with 'about 20%', and each changes how many cases the redesign must afford.",
    },
  ],
  alternatives: [
    {
      id: "prefill-evidence",
      nodeId: "match",
      field: "activeSeconds",
      operation: "set",
      value: 240,
      expectedType: "number",
      owner: "AP clerk",
      operator: "collect_earlier",
      requiredConditions: ["duplicate_checked"],
      supportingClaimIds: ["evidence-policy"],
      anticipatedFailure:
        "Applied alone the faster match moves the bottleneck to the reviewer; only with the added review time counted does the pair complete 14 cases at 42 reviewer minutes, one fewer than the baseline.",
    },
    {
      id: "added-review",
      nodeId: "release",
      field: "activeSeconds",
      operation: "set",
      value: 180,
      expectedType: "number",
      owner: "AP reviewer",
      operator: "assist_and_review",
      requiredConditions: ["authorized_release"],
      supportingClaimIds: ["evidence-policy"],
      anticipatedFailure:
        "The route only wins once reviewer availability reaches 48 minutes; at 45 to 47 minutes the two routes tie.",
    },
  ],
};