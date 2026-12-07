import { describe, expect, it } from "vitest";
import { buildDocument, documentMarkdown, factsFrom, localSelection } from "../../src/domain/documents";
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
