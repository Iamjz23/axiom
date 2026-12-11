import { describe, expect, it } from "vitest";
import {
  buildDocument,
  comparisonFacts,
  documentMarkdown,
  factsFrom,
  heldDocument,
  localSelection,
} from "../../src/domain/documents";
import { permissionsFor } from "../../src/domain/permittedFacts";
import { projectGraph } from "../../src/domain/project";
import { seedEdges, seedNodes } from "../../src/domain/seed";

const projection = projectGraph(seedNodes, seedEdges, 10);
const facts = factsFrom({
  title: "Shelf labels",
  route: "individual",
  requestedUnits: 10,
  nodes: seedNodes,
  projection,
  feeCents: 6000,
  date: "December 5, 2026",
});

describe("document selectors", () => {
  it("prints the same feasible number as the board", () => {
    const doc = buildDocument("interview", facts);
    expect(doc.title).toContain("Interview card");
    expect(doc.sections.find((section) => section.heading === "What I found")?.body).toContain(
      "8 served of 10 requested",
    );
    expect(doc.sections.find((section) => section.heading === "What I found")?.body).toContain(
      "CAD 96",
    );
  });

  it("labels a missing fee and a missing supported claim as gaps", () => {
    const noFee = buildDocument("pilot", { ...facts, feeCents: null });
    expect(noFee.sections.find((section) => section.heading === "Scope and price")?.body).toContain(
      "Fee to agree",
    );
    expect(noFee.sections.find((section) => section.heading === "Open conditions")?.body).toContain(
      "no claim is supported",
    );
  });

  it("withholds money when the price is unknown, rather than inventing it", () => {
    const noPrice = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    );
    const unknown = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: noPrice,
      projection: projectGraph(noPrice, seedEdges, 10),
      feeCents: 6000,
    });
    expect(unknown.unitPrice).toBe("unknown");
    const doc = buildDocument("pilot", unknown);
    expect(doc.sections.find((section) => section.heading === "Open conditions")?.body).toContain(
      "selling price is unknown",
    );
  });

  it("renders both kinds as markdown with the same facts", () => {
    const text = documentMarkdown(buildDocument("pilot", facts));
    expect(text).toContain("# Paid pilot proposal");
    expect(text).toContain("## Scope and price");
    expect(text).toContain("CAD 60");
  });

  it("stamps branch, revision, currency, time basis and evidence cutoff", () => {
    const doc = buildDocument("pilot", facts);
    expect(doc.subtitle).toContain("this branch");
    expect(doc.subtitle).toContain("revision 0");
    expect(doc.subtitle).toContain("one week");
    expect(doc.subtitle).toContain("evidence to no source yet");
    expect(doc.subtitle).toContain("CAD");
    expect(doc.subtitle).toContain("serial-week/1");
  });

  it("uses a deterministic local selection when no model selection exists", () => {
    const selection = localSelection(seedNodes);
    expect(selection.claims).toContain("Proof approval");
    expect(selection.questions.length).toBeGreaterThan(0);
  });

  it("prints every claim with its reviewer decision", () => {
    const doc = buildDocument("interview", facts);
    const claims = doc.sections.find((section) => section.heading === "Claims and review decisions");
    expect(claims?.body).toContain("Proof approval (assumed)");
  });

  it("withholds every dependent field once a restricted record exists", () => {
    const restrictedFacts = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: seedNodes,
      projection,
      feeCents: 6000,
      permissions: permissionsFor(seedNodes, { privateSources: 1, privateLogs: 1 }),
      date: "December 5, 2026",
    });
    const text = JSON.stringify(buildDocument("interview", restrictedFacts).sections);
    // The requested quantity used to leak here while the served count was masked.
    expect(text).not.toContain("10 compatible order");
    expect(text).not.toContain("CAD 48");
    expect(text).not.toContain("CAD 45 / hour");
    expect(text).toContain("withheld");
    // The promise and the buyer deadline belong to the same decision.
    const promiseLine = buildDocument("interview", restrictedFacts).sections.find(
      (section) => section.heading === "What I found",
    )?.body;
    expect(promiseLine).not.toContain("Promise 2 days");
    expect(promiseLine).not.toContain("buyer deadline of 5 days");
    expect(promiseLine).toContain("service promise and the buyer deadline are withheld");

    const pilot = JSON.stringify(buildDocument("pilot", restrictedFacts).sections);
    // The money summary is one decision, not four independent ones.
    expect(pilot).not.toContain("CAD 60");
    expect(pilot).not.toContain("Actual cash: CAD 10");
    expect(pilot).toContain("Every money figure is withheld");
    const claims = buildDocument("interview", restrictedFacts).sections.find(
      (section) => section.heading === "Claims and review decisions",
    );
    expect(claims?.body).toContain("withheld");
    expect(claims?.body).not.toContain("Proof approval");
  });

  it("keeps a claim that traces to a shareable source while numbers stay withheld", () => {
    const publicClaim = seedNodes.map((node) =>
      node.id === "proof-evidence"
        ? { ...node, data: { ...node.data, sourceId: "src_public" } }
        : node,
    );
    const permissions = permissionsFor(publicClaim, {
      sources: [{ id: "src_public", share_scope: "shareable" }],
      privateLogs: 1,
    });
    const restrictedFacts = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: publicClaim,
      projection: projectGraph(publicClaim, seedEdges, 10),
      feeCents: 6000,
      permissions,
      date: "December 5, 2026",
    });
    const doc = buildDocument("interview", restrictedFacts);
    const claims = doc.sections.find((section) => section.heading === "Claims and review decisions");
    expect(claims?.body).toContain("Proof approval (assumed)");
    expect(doc.sections.find((section) => section.heading === "What I found")?.body).toContain(
      "withheld",
    );
  });

  it("withholds a field whose recorded observation is private or gone", () => {
    const logged = seedNodes.map((node) =>
      node.id === "demand"
        ? {
            ...node,
            data: {
              ...node.data,
              fieldMeta: { unitPriceCents: { unit: "cents", claimId: "log_gone" } },
            },
          }
        : node,
    );
    const factsWithLineage = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: logged,
      projection: projectGraph(logged, seedEdges, 10),
      feeCents: 6000,
      permissions: permissionsFor(logged, { logs: [] }),
    });
    expect(factsWithLineage.withheld).toContain("price");
    expect(factsWithLineage.withheld).toContain("contribution");
    const doc = buildDocument("interview", factsWithLineage);
    expect(JSON.stringify(doc.sections)).not.toContain("CAD 48");

    const shared = permissionsFor(logged, {
      logs: [{ id: "log_gone", share_scope: "shareable", node_id: "demand", input_key: "unitPriceCents" }],
    });
    expect(shared.withheld.has("price")).toBe(false);
  });

  it("uses the branch currency for the price and the hourly rate", () => {
    const usd = seedNodes.map((node) =>
      node.id === "score"
        ? { ...node, data: { ...node.data, currency: "USD" as const } }
        : node,
    );
    const priced = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: usd,
      projection: projectGraph(usd, seedEdges, 10),
      feeCents: 6000,
    });
    const doc = buildDocument("interview", priced);
    expect(JSON.stringify(doc.sections)).toContain("USD 48");
    expect(JSON.stringify(doc.sections)).toContain("USD 45 / hour");
    expect(JSON.stringify(doc.sections)).not.toContain("CAD 48");
  });

  it("splits modeled, assumed, fee and actual cash", () => {
    const withCash = seedNodes.map((node) =>
      node.id === "score"
        ? {
            ...node,
            data: {
              ...node.data,
              actualCashCents: 1000,
              assumedBenefitCents: 2000,
              measuredResultCents: 1500,
            },
          }
        : node,
    );
    const cashFacts = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: withCash,
      projection: projectGraph(withCash, seedEdges, 10),
      feeCents: 6000,
    });
    const doc = buildDocument("pilot", cashFacts);
    const section = doc.sections.find((item) => item.heading === "Money in separate fields");
    expect(section?.body).toContain("Actual cash: CAD 10");
    expect(section?.body).toContain("Assumed benefit: CAD 20");
    expect(section?.body).toContain("Measured result: CAD 15");
    expect(section?.body).toContain("Fee: CAD 60");
  });

  it("asks for an edit before printing when the title or page is over budget", () => {
    const doc = buildDocument("interview", { ...facts, titleTooLong: true });
    expect(doc.printPrompt).toContain("Before printing");
    expect(doc.printPrompt).toContain("60 characters");
    expect(doc.wordCount).toBeGreaterThan(0);
  });
});

describe("the disposition memo", () => {
  function apFacts(register: unknown[] | undefined) {
    const nodes = seedNodes.map((node) =>
      node.id === "score"
        ? {
            ...node,
            data: {
              ...node.data,
              title: "Exceptions released",
              currency: "CAD" as const,
              exceptionRegister: register as never,
            },
          }
        : node,
    );
    return factsFrom({
      title: "Invoice exceptions — one week",
      route: "individual",
      requestedUnits: 6,
      nodes,
      projection: projectGraph(nodes, seedEdges, 6),
      feeCents: null,
      date: "2026-12-07",
    });
  }

  const row = (overrides: Record<string, unknown>) => ({
    id: "row-1",
    caseKey: "EXC-2055",
    duplicateCandidate: false,
    receiptReference: "GRN-1180",
    amountMinor: 42_000,
    currency: "CAD",
    path: "standard",
    verifier: "AP clerk",
    decidedAt: "2026-12-01",
    outcome: "released",
    note: "",
    ...overrides,
  });

  it("prints the register's own numbers, the pair and the stop condition", () => {
    const doc = buildDocument(
      "disposition",
      apFacts([
        row({}),
        row({
          id: "row-2",
          caseKey: "EXC-2061",
          duplicateCandidate: true,
          outcome: "held",
          decidedAt: "2026-12-02",
        }),
      ]),
    );
    const body = doc.sections.map((section) => `${section.heading}: ${section.body}`).join("\n");
    expect(doc.title).toContain("Disposition memo");
    expect(body).toContain("2 case(s): 1 released, 1 held, 0 escalated");
    expect(body).toContain("1 duplicate candidate(s)");
    expect(body).toContain("CAD 840");
    expect(body).toContain("EXC-2055 · standard path");
    expect(body).toContain("share one receipt reference");
    expect(body).toContain("No duplicate candidate was released");
    // The held case is not silently dropped: its age is the open question.
    expect(body).toContain("an unresolved case is 5 day(s) old");
  });

  it("refuses to invent a register it was not given", () => {
    const doc = buildDocument("disposition", apFacts(undefined));
    const body = doc.sections.map((section) => section.body).join("\n");
    expect(body).toContain("No exception register is recorded");
    expect(body).toContain("The register itself is missing");
    expect(body).toContain("cannot invent one");
  });

  it("stops on a released duplicate", () => {
    const doc = buildDocument(
      "disposition",
      apFacts([row({ duplicateCandidate: true, outcome: "released" })]),
    );
    const body = doc.sections.map((section) => section.body).join("\n");
    expect(body).toContain("STOP: 1 case(s) flagged as a duplicate were released (EXC-2055)");
    // A released duplicate is not offered as the ordinary example.
    expect(body).toContain("No released, non-duplicate case is on the register");
    // With nothing unresolved and nothing missing, the memo says so plainly.
    expect(body).toContain("Every case names its receipt, amount, verifier");
  });
  // Handbook 5 step 8: "a source quote already marked shareable does not
  // authorize the other columns from its spreadsheet row." A register row is
  // exactly that other column: the modeled figures can be withheld while the
  // memo still prints CAD 840 of invoice value and the verifier's name.
  it("withholds the register's amounts when the branch has restricted evidence", () => {
    const nodes = seedNodes.map((node) =>
      node.id === "score"
        ? {
            ...node,
            data: {
              ...node.data,
              title: "Exceptions released",
              currency: "CAD" as const,
              exceptionRegister: [row({})] as never,
            },
          }
        : node,
    );
    const facts = factsFrom({
      title: "Invoice exceptions — one week",
      route: "individual",
      requestedUnits: 6,
      nodes,
      projection: projectGraph(nodes, seedEdges, 6),
      feeCents: null,
      date: "2026-12-07",
      // One private observation exists for the blueprint, with no field-level
      // lineage yet. Handbook 2 (P1): "Until lineage is complete, withhold every
      // potentially dependent field when restricted evidence exists."
      permissions: permissionsFor(nodes, { privateLogs: 1 }),
    });
    expect(facts.withheld).toContain("contribution");
    const body = buildDocument("disposition", facts)
      .sections.map((section) => section.body)
      .join("\n");
    expect(body).not.toContain("CAD 420");
    expect(body).not.toContain("CAD 840");
    expect(body).toContain("withheld");
  });
  // Handbook 2 (P1): "Until lineage is complete, withhold every potentially
  // dependent field when restricted evidence exists." A private observation
  // whose field-level lineage was never written left every modeled fact
  // visible, because the loop only withheld fields that carry a claimId.
  it("fails closed when a private record has no field lineage", () => {
    // A branch whose only stored inputs are the seeded ones has no fieldMeta at
    // all, so nothing in the loop can name which card a private log produced.
    const noLineage = seedNodes.map((node) => ({ ...node, data: { ...node.data, fieldMeta: {} } }));
    const attached = [
      ...noLineage,
      ...seedNodes
        .filter((node) => node.data.family === "evidence")
        .map((node) => ({
          ...node,
          data: { ...node.data, sourceId: "src-private" },
        })),
    ];
    const permissions = permissionsFor(attached, { privateSources: 1 });
    expect(permissions.withheld.size).toBeGreaterThan(0);
    expect(permissions.reasons.join(" ")).toMatch(/lineage|private/i);
    // The dialogue path passes counts, not rows; both forms must fail closed.
    const factsWithout = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 6,
      nodes: attached,
      projection: projectGraph(attached, seedEdges, 6),
      feeCents: null,
      date: "2026-12-07",
      privateSources: 1,
    });
    expect(factsWithout.withheld.length).toBeGreaterThan(0);
    const facts = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 6,
      nodes: noLineage,
      projection: projectGraph(noLineage, seedEdges, 6),
      feeCents: null,
      date: "2026-12-07",
      permissions: permissionsFor(noLineage, { privateLogs: 1 }),
    });
    expect(facts.withheld.length).toBeGreaterThan(0);
    const body = buildDocument("interview", facts)
      .sections.map((section) => section.body)
      .join("\n");
    expect(body).toContain("withheld");
    expect(body).not.toContain("CAD 72");
  });

  // A deleted source must not become "no restricted evidence".
  it("counts a claim whose named source has disappeared as restricted", () => {
    const orphaned = seedNodes.map((node) =>
      node.id === "print"
        ? {
            ...node,
            data: {
              ...node.data,
              fieldMeta: { activeSeconds: { claimId: "log-vanished" } },
            },
          }
        : node,
    );
    const permissions = permissionsFor(orphaned, { logs: [], sources: [] });
    expect(permissions.withheld.size).toBeGreaterThan(0);
    expect(permissions.reasons.join(" ")).toMatch(/lineage|no longer/i);
  });
  it("withholds the receipt reference and the verifier too, not just the amount", () => {
    // Handbook 5 step 8: "a source quote already marked shareable does not
    // authorize the other columns of its spreadsheet row." The receipt number and
    // the name of the person who verified it identify the record as surely as the
    // amount does, so a restricted memo hides all three.
    const nodes = seedNodes.map((node) =>
      node.id === "score"
        ? {
            ...node,
            data: {
              ...node.data,
              title: "Exceptions released",
              currency: "CAD" as const,
              exceptionRegister: [row({})] as never,
            },
          }
        : node,
    );
    const facts = factsFrom({
      title: "Invoice exceptions — one week",
      route: "individual",
      requestedUnits: 6,
      nodes,
      projection: projectGraph(nodes, seedEdges, 6),
      feeCents: null,
      date: "2026-12-07",
      permissions: permissionsFor(nodes, { privateLogs: 1 }),
    });
    const body = buildDocument("disposition", facts)
      .sections.map((section) => section.body)
      .join("\n");
    expect(body).not.toContain("GRN-1180");
    expect(body).not.toContain("AP clerk");
    expect(body).not.toContain("CAD 420");
    expect(body).toContain("receipt withheld");
    expect(body).toContain("verified by withheld");
  });

  it("still prints all three when nothing is restricted", () => {
    const nodes = seedNodes.map((node) =>
      node.id === "score"
        ? {
            ...node,
            data: {
              ...node.data,
              title: "Exceptions released",
              currency: "CAD" as const,
              exceptionRegister: [row({})] as never,
            },
          }
        : node,
    );
    const body = buildDocument(
      "disposition",
      factsFrom({
        title: "Invoice exceptions — one week",
        route: "individual",
        requestedUnits: 6,
        nodes,
        projection: projectGraph(nodes, seedEdges, 6),
        feeCents: null,
        date: "2026-12-07",
      }),
    )
      .sections.map((section) => section.body)
      .join("\n");
    expect(body).toContain("receipt GRN-1180");
    expect(body).toContain("verified by AP clerk");
    expect(body).toContain("CAD 420");
  });
});

/**
 * Drift D-22 / handbook M1.2: "Screen reader and export report the same limits."
 * The Markdown a reader downloads carries the sweep's coverage interval, the
 * count of requested values it left out, and every limit the screen lists.
 */
describe("the comparison's sweep travels into the Markdown", () => {
  const faster = seedNodes.map((node) =>
    node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 360 } } : node,
  );
  const baselineSide = (requestedUnits: number) => ({
    name: "Baseline",
    nodes: seedNodes,
    edges: seedEdges,
    requestedUnits,
  });
  const candidateSide = (requestedUnits: number, nodes = faster) => ({
    name: "Faster print",
    nodes,
    edges: seedEdges,
    requestedUnits,
  });
  const factsWith = (comparison: ReturnType<typeof comparisonFacts>) =>
    factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 6,
      nodes: seedNodes,
      projection: projectGraph(seedNodes, seedEdges, 6),
      feeCents: 6000,
      date: "December 5, 2026",
      comparison,
    });

  it("states the coverage interval, the omitted count and the limits", () => {
    // 9,995 + 10 exceeds the model's 10,000-unit domain: five requested values
    // are not tested, and the sweep says so rather than implying full coverage.
    const comparison = comparisonFacts({
      baseline: baselineSide(9995),
      candidate: candidateSide(9995),
    });
    const text = documentMarkdown(buildDocument("pilot", factsWith(comparison)));
    expect(text).toContain("## Sensitivity of the comparison");
    expect(text).toContain("Coverage: tested 9985–10000 of the requested 9985–10005 requested units.");
    expect(text).toContain("Omitted: 5 requested value(s) were not tested.");
    expect(text).toMatch(/Limits: .*Values above 10000 requested units are outside what this model accepts/);
    expect(text).toContain("Baseline against Faster print.");
  });

  it("reports a fully covered range as zero omitted and no limit", () => {
    const comparison = comparisonFacts({ baseline: baselineSide(6), candidate: candidateSide(6) });
    const interview = documentMarkdown(buildDocument("interview", factsWith(comparison)));
    expect(interview).toContain("Coverage: tested 0–16 of the requested 0–16 requested units.");
    expect(interview).toContain("Omitted: 0 requested value(s) were not tested.");
    expect(interview).toMatch(/Limits: /);
    // The same section sits before the open conditions in both document kinds.
    const doc = buildDocument("interview", factsWith(comparison));
    const headings = doc.sections.map((section) => section.heading);
    expect(headings.indexOf("Sensitivity of the comparison")).toBe(
      headings.indexOf("Open conditions") - 1,
    );
  });

  it("reports no preference for a pair that is not comparable", () => {
    const usd = seedNodes.map((node) =>
      node.id === "score" ? { ...node, data: { ...node.data, currency: "USD" as const } } : node,
    );
    const comparison = comparisonFacts({
      baseline: baselineSide(6),
      candidate: candidateSide(6, usd as typeof faster),
    });
    const text = documentMarkdown(buildDocument("disposition", factsWith(comparison)));
    expect(text).toContain("Eligibility: the pair is not comparable, so no preference is reported.");
    expect(text).toContain("The currencies differ.");
    expect(text).toMatch(/The two sides are not comparable between 0 and 16/);
  });

  it("is withheld with the other modeled quantities, never printed beside them", () => {
    const comparison = comparisonFacts({ baseline: baselineSide(6), candidate: candidateSide(6) });
    const withheld = buildDocument("pilot", { ...factsWith(comparison), withheld: ["served"] });
    const section = withheld.sections.find(
      (entry) => entry.heading === "Sensitivity of the comparison",
    );
    expect(section?.body).toContain("Withheld with the other modeled quantities");
    expect(documentMarkdown(withheld)).not.toContain("Coverage: tested");
  });

  it("says when the baseline could not be read, and adds nothing without a pair", () => {
    const unavailable = comparisonFacts({
      baseline: null,
      candidate: candidateSide(6),
      unavailable: "the baseline branch could not be read.",
    });
    const text = documentMarkdown(buildDocument("pilot", factsWith(unavailable)));
    expect(text).toContain("No sensitivity is reported: the baseline branch could not be read.");

    expect(comparisonFacts({ baseline: null, candidate: candidateSide(6) })).toBeNull();
    const plain = documentMarkdown(buildDocument("pilot", facts));
    expect(plain).not.toContain("Sensitivity of the comparison");
  });
});

describe("R1-3: the export drawer holds until the sharing state is read", () => {
  it("carries no card, number or claim while the envelope is pending or unreadable", () => {
    const real = documentMarkdown(buildDocument("pilot", facts));
    expect(real).toContain("CAD");
    for (const failed of [false, true]) {
      const held = heldDocument("pilot", failed);
      expect(held.held).toBe(true);
      expect(held.sections).toEqual([]);
      const text = documentMarkdown(held);
      for (const node of seedNodes) {
        const title = node.data.title;
        if (title && title.length > 3) expect(text).not.toContain(title);
      }
      expect(text).not.toMatch(/\d/);
      expect(held.title).toBe(failed ? "Preview withheld" : "Checking the sharing state");
    }
  });
});
/**
 * W7b / D-69: the destination artifacts. Each page carries the sections its
 * audience needs, says which parts are assumptions, and keeps the claim classes
 * apart; the permission decision still withholds every modeled quantity.
 */
describe("W7b destination artifacts", () => {
  const briefs = {
    pilot: {
      exclusions: "Excludes urgent same-day orders and returns",
      ordinaryCase: "EXC-2055, the last ordinary release",
      heldCase: "EXC-2061, held for a missing receipt",
      approver: "Financial controller",
      timeBound: "one paid session inside 14 days",
      declineAsk: "Decline in writing by 19 December 2026 and the offer closes",
    },
    product: {
      version: "ap-exception/3",
      reviewedBy: "Independent reviewer",
      reviewedOn: "2026-12-08",
      applicability: "AP invoice exceptions with a receipt per invoice",
      operatorRole: "AP lead owns the envelope and may refuse a case",
      localMeasurements: "Measure receipt-match minutes on the buyer's own cases",
      unsupportedCases: "Refuses invoices with no purchase order",
      setupEffort: "Two days of setup with the buyer's clerk",
      failureModes: "A missing receipt stops the queue; the stop is visible in the hold column",
      overrides: "Local field rename, pinned to the version",
    },
    interview: {
      postingTitle: "AP analyst",
      postingDated: "2026-12-01",
      publication: "employer site",
      sample: "A redacted exception packet with no customer names",
      explanation: "I explain which pool binds and what would reverse it",
      adverseCase: "The duplicate release, which the model must hold",
      employerQuestion: "Which exception would you never automate?",
      priorAchievement: "I reconciled two years of freight invoices at a previous employer",
    },
  };
  const withBriefs = (overrides: Record<string, unknown> = {}) =>
    seedNodes.map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, destinationBriefs: briefs, ...overrides } }
        : node,
    );
  const withFacts = (extra: Partial<Parameters<typeof factsFrom>[0]> = {}) => {
    const nodes = withBriefs();
    const base = {
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes,
      projection: projectGraph(nodes, seedEdges, 10),
      feeCents: 6000,
      date: "December 5, 2026",
    };
    return factsFrom({ ...base, ...extra });
  };

  it("prints the vertical-product envelope, owner, measurements, refusals, effort, failures and version", () => {
    const doc = buildDocument("product", withFacts());
    const body = doc.sections.map((section) => `${section.heading}: ${section.body}`).join("\n");
    expect(doc.title).toContain("Vertical product template");
    for (const heading of [
      "Template, version and permission review",
      "Applicability envelope",
      "Operator role",
      "Local measurements",
      "Unsupported cases",
      "Setup effort",
      "Failure modes",
      "Deployments and paying accounts",
      "What is assumed",
    ]) {
      expect(doc.sections.map((section) => section.heading)).toContain(heading);
    }
    expect(body).toContain("Template version ap-exception/3");
    expect(body).toContain("Reviewed by Independent reviewer on 2026-12-08");
    expect(body).toContain("AP invoice exceptions with a receipt per invoice");
    expect(body).toContain("AP lead owns the envelope");
    expect(body).toContain("Measure receipt-match minutes");
    expect(body).toContain("Refuses invoices with no purchase order");
    expect(body).toContain("Two days of setup");
    expect(body).toContain("A missing receipt stops the queue");
    // It must never present a forked demo as a paying account.
    expect(body).toContain("A fork, demo or rehearsal is not a paying account");
    expect(body).toContain("post-artifact log");
    // And it must say which parts are assumptions.
    expect(body).toContain("Assumptions are named as assumptions");
    expect(body).toContain("this branch's model");
  });

  it("names every empty template field as a gap instead of inventing one", () => {
    const nodes = withBriefs({ destinationBriefs: { ...briefs, product: {} } });
    const doc = buildDocument(
      "product",
      factsFrom({
        title: "Shelf labels",
        route: "individual",
        requestedUnits: 10,
        nodes,
        projection: projectGraph(nodes, seedEdges, 10),
        feeCents: 6000,
      }),
    );
    const body = doc.sections.map((section) => section.body).join("\n");
    expect(body).toContain("No template version is stated");
    expect(body).toContain("The applicability envelope is not written");
    expect(body).toContain("No operator role is named");
    expect(body).toContain("No local measurement is named");
    expect(body).toContain("No unsupported case is listed");
    expect(body).toContain("Setup effort is not measured");
    expect(body).toContain("No failure mode is named");
    expect(body).toContain("Assumed or missing on this copy");
  });

  it("carries the permission review the page was composed from", () => {
    const doc = buildDocument(
      "product",
      withFacts({
        permissionReview: {
          policy: "policy/7",
          fingerprint: "abcdef1234567890",
          generation: "gen-3",
          restricted: false,
        },
      }),
    );
    const section = doc.sections.find((item) => item.heading === "Template, version and permission review");
    expect(section?.body).toContain("Permission review: policy policy/7");
    expect(section?.body).toContain("generation gen-3");
    expect(section?.body).toContain("abcdef123456");
  });

  it("prints the dated posting, sample, unaided explanation, adverse case and employer question", () => {
    const doc = buildDocument("interview", withFacts());
    const body = doc.sections.map((section) => `${section.heading}: ${section.body}`).join("\n");
    for (const heading of [
      "The dated posting and the sample",
      "Unaided three-minute explanation",
      "An adverse case",
      "One question for the employer",
      "Simulated recommendation and prior achievement",
      "What this page does not claim",
    ]) {
      expect(doc.sections.map((section) => section.heading)).toContain(heading);
    }
    expect(body).toContain("AP analyst (employer site) · dated 2026-12-01");
    expect(body).toContain("A redacted exception packet with no customer names");
    expect(body).toContain("I explain which pool binds");
    expect(body).toContain("The duplicate release, which the model must hold");
    expect(body).toContain("Which exception would you never automate?");
    // A simulated recommendation is not a prior achievement.
    expect(body).toContain("Simulated recommendation: the recommendation on this page is built from the model");
    expect(body).toContain("Prior achievement:");
    expect(body).toContain("the app did not produce it");
    // No job outcome is attributed from temporal order.
    expect(body).toContain("Never attribute a job outcome to this app");
    expect(body).toContain("their order is not evidence");
    const claims = doc.sections.find((section) => section.heading === "Claims and review decisions");
    expect(claims?.body).toContain("Proof approval (assumed)");
  });

  it("prints an undated posting as a named gap", () => {
    const nodes = withBriefs({ destinationBriefs: { ...briefs, interview: { ...briefs.interview, postingTitle: "", sample: "" } } });
    const doc = buildDocument(
      "interview",
      factsFrom({
        title: "Shelf labels",
        route: "individual",
        requestedUnits: 10,
        nodes,
        projection: projectGraph(nodes, seedEdges, 10),
        feeCents: 6000,
      }),
    );
    const body = doc.sections.map((section) => section.body).join("\n");
    expect(body).toContain("No dated posting is recorded");
    expect(body).toContain("No anonymized work sample is described");
  });

  it("asks for a time-bounded paid pilot or a clear decline, with both cases", () => {
    const doc = buildDocument("pilot", withFacts());
    const body = doc.sections.map((section) => `${section.heading}: ${section.body}`).join("\n");
    expect(doc.sections.map((section) => section.heading)).toContain(
      "An ordinary case and a held case",
    );
    expect(doc.sections.map((section) => section.heading)).toContain(
      "Responsible approver and time bound",
    );
    expect(body).toContain("Ordinary case: EXC-2055, the last ordinary release");
    expect(body).toContain("Held case: EXC-2061, held for a missing receipt");
    expect(body).toContain("Responsible approver: Financial controller");
    expect(body).toContain("one paid session inside 14 days");
    expect(body).toContain("Decline in writing by 19 December 2026");
    expect(body).toContain("Baseline exclusions: Excludes urgent same-day orders");
    expect(body).toContain("a silence is not an acceptance");
  });

  it("gives each audience only its slice of the one reviewed selection", () => {
    const factsWithSelection = { ...withFacts(), selection: { claims: ["Proof approval"], questions: ["Who releases it?"] } };
    const interview = buildDocument("interview", factsWithSelection);
    const pilot = buildDocument("pilot", factsWithSelection);
    const product = buildDocument("product", factsWithSelection);
    expect(interview.sections.find((section) => section.heading === "Selected evidence and questions")?.body).toContain(
      "Who releases it?",
    );
    expect(pilot.sections.find((section) => section.heading === "Reviewed facts for this buyer")?.body).toContain(
      "Proof approval",
    );
    expect(pilot.sections.map((section) => section.heading)).not.toContain("Selected evidence and questions");
    expect(product.sections.find((section) => section.heading === "Reviewed facts this template carries")?.body).toContain(
      "Proof approval",
    );
    expect(product.sections.map((section) => section.heading)).not.toContain("Selected evidence and questions");
  });

  it("withholds the modeled result and the facts on the product page too", () => {
    const restrictedNodes = withBriefs();
    const restricted = factsFrom({
      title: "Shelf labels",
      route: "individual",
      requestedUnits: 10,
      nodes: restrictedNodes,
      projection: projectGraph(restrictedNodes, seedEdges, 10),
      feeCents: 6000,
      permissions: permissionsFor(restrictedNodes, { privateSources: 1, privateLogs: 1 }),
      date: "December 5, 2026",
    });
    const body = buildDocument("product", restricted)
      .sections.map((section) => section.body)
      .join("\n");
    expect(body).not.toContain("8 served of 10 requested");
    expect(body).not.toContain("CAD 96");
    expect(body).toContain("withheld");
  });
});
