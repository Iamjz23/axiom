import { describe, expect, it } from "vitest";
import { buildDocument, documentMarkdown, factsFrom } from "../../src/domain/documents";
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

  it("prints every claim with its reviewer decision", () => {
    const doc = buildDocument("interview", facts);
    const claims = doc.sections.find((section) => section.heading === "Claims and review decisions");
    expect(claims?.body).toContain("Proof approval (assumed)");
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
