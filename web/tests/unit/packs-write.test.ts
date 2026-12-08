import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { listPacks } from "../../src/domain/packs";

/**
 * Regenerates fixtures/packs/<id>/manifest.json from the real packs. Run with
 * AXIOM_WRITE_PACK_FIXTURES=1; without it this is a no-op assertion so the file
 * can stay in the suite without writing on every run.
 */
describe("pack fixture writer", () => {
  it("writes the manifests when asked", () => {
    if (process.env.AXIOM_WRITE_PACK_FIXTURES !== "1") return;
    const here = dirname(fileURLToPath(import.meta.url));
    const root = resolve(here, "..", "..", "..");
    for (const pack of listPacks()) {
      const target = join(root, "fixtures", "packs", pack.id, "manifest.json");
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(
        target,
        JSON.stringify(
          {
            id: pack.id,
            version: pack.version,
            industry: pack.industry,
            decision: pack.decision,
            beneficiary: pack.beneficiary,
            unit: pack.unit,
            releaseOwner: pack.releaseOwner,
            mainMetric: pack.mainMetric,
            artifact: pack.artifact,
            exception: pack.exception,
            rival: pack.rival,
            reversingObservation: pack.reversingObservation,
            stopCondition: pack.stopCondition,
            limitations: pack.limitations,
            sources: pack.sources.map((source) => ({
              key: source.key,
              title: source.title,
              attribution: source.attribution,
              capturedAt: source.capturedAt,
              allowedUse: source.allowedUse,
            })),
            examples: pack.examples,
            alternatives: pack.alternatives.map((change) => ({
              id: change.id,
              nodeId: change.nodeId,
              field: change.field,
              operator: change.operator,
              owner: change.owner,
              anticipatedFailure: change.anticipatedFailure,
            })),
            note: "Generated from web/src/domain/packs by packs-write.test.ts. Edit the pack, not this file.",
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
    }
  });
});
