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
});
