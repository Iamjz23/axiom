import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { buyerWorkload } from "../../src/engine/simulate.mjs";
import { studioTemplate } from "../../src/domain/studioTemplates";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload } from "../../src/domain/snapshot";
import { BuyerImpact } from "../../src/panels/BuyerImpact";

function setup() {
  const example = studioTemplate({ template: "service", prompt: "", lens: "client_pitch" });
  const { nodes, edges } = fromGraphPayload(example.graph);
  return { board: projectProbe(nodes, edges, 160), example };
}

describe("Buyer impact", () => {
  it("uses exact requested work, not just cases served, and never derives a cash amount", () => {
    const { board } = setup();
    const { result, scenario } = board.derived.projection;
    const pool = result!.requested.pools[0];
    expect(buyerWorkload(pool, 72000, scenario)).toEqual({ extraCover: 1n, reworkTicks: 142080000n });
    expect(buyerWorkload({ ...pool, availableSeconds: 1, usedTicks: "10001" }, 72000, null).extraCover).toBe(1n);
    expect(buyerWorkload({ ...pool, usedTicks: null }, 72000, null).extraCover).toBeNull();
    expect(buyerWorkload(pool, undefined, scenario).extraCover).toBeNull();
    expect(buyerWorkload({ demandSeconds: 1800, availableSeconds: 600 }, 600, null))
      .toEqual({ extraCover: 2n, reworkTicks: null });
    expect(buyerWorkload({ demandSeconds: 1800, availableSeconds: null }, 600, null).extraCover).toBeNull();
    expect(buyerWorkload({ demandSeconds: 1800, availableSeconds: 1800 }, 600, null).extraCover).toBe(0n);
  });
  it("keeps disputed labor and unverified elapsed time unknown, and preserves a quoted 0 days", () => {
    const { board, example } = setup();
    const demand = board.nodes.find((n) => n.id === "demand")!;
    demand.data.elapsedDays = 0;
    demand.data.provenance = { ...demand.data.provenance, requestedUnits: "disputed", elapsedDays: "observed" };
    const { container, rerender } = render(<BuyerImpact board={board} meta={example} />);
    expect([...container.querySelectorAll("dd")].map((cell) => cell.textContent)).toEqual(["Unknown", "Unknown", "Unknown"]);
    rerender(<BuyerImpact board={board} meta={{ ...example, confidence: { demand: {
      elapsedDays: { kind: "quoted", source_label: "Receipt", source_id: "s1" },
    } } }} />);
    expect(container).toHaveTextContent("0 days · quoted");
    expect(container).not.toHaveTextContent("Receipt");
  });
});
