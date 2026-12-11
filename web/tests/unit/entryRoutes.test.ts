import { describe, expect, it } from "vitest";
import { ENTRY_ROUTES, packsForRoute, routeSpec } from "../../src/domain/entryRoutes";
import { listPacks } from "../../src/domain/packs";

/**
 * Handbook section 3, "Three entry points": a role, an operation that is going
 * wrong, and a business opportunity ask for different first inputs and offer
 * different catalogues, so "profit" never becomes the default purpose.
 */
describe("entry routes", () => {
  it("gives each route its own first prompt", () => {
    expect(ENTRY_ROUTES.map((entry) => entry.id)).toEqual(["role", "operation", "business"]);
    expect(routeSpec("role").prompt).toContain("dated posting");
    expect(routeSpec("operation").prompt).toContain("delayed, rejected or reworked");
    expect(routeSpec("business").prompt).toContain("paying party");
    expect(new Set(ENTRY_ROUTES.map((entry) => entry.prompt)).size).toBe(3);
  });

  it("leads with internal service for an operation and priced work for a business", () => {
    const packs = listPacks();
    const operation = packsForRoute("operation", packs);
    const business = packsForRoute("business", packs);
    // Nothing is hidden: both routes keep the whole catalogue.
    expect(operation).toHaveLength(packs.length);
    expect(business).toHaveLength(packs.length);
    // The split is the lead, not a filter.
    const firstInternal = operation.findIndex((pack) => pack.mainMetric.kind !== "contribution");
    const lastInternal = operation.map((pack) => pack.mainMetric.kind !== "contribution").lastIndexOf(true);
    expect(firstInternal).toBe(0);
    expect(lastInternal).toBeLessThan(operation.length - 1);
    expect(business[0].mainMetric.kind).toBe("contribution");
    expect(business.at(-1)?.mainMetric.kind).not.toBe("contribution");
    // Both flagships are present in either order, so "profit" is never the only purpose.
    expect(operation.map((pack) => pack.id)).toEqual(expect.arrayContaining(["ap-exception", "retail-order"]));
    expect(business.map((pack) => pack.id)).toEqual(expect.arrayContaining(["ap-exception", "retail-order"]));
  });

  it("keeps the whole catalogue for a role, and falls back safely", () => {
    const packs = listPacks();
    expect(packsForRoute("role", packs)).toEqual(packs);
    expect(routeSpec("nonsense" as never).id).toBe("role");
  });
});
