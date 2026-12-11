import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listPacks } from "../../src/domain/packs";

/**
 * Regenerates fixtures/packs/<id>/manifest.json from the real packs. Run with
 * AXIOM_WRITE_PACK_FIXTURES=1; without it this is a no-op assertion so the file
 * can stay in the suite without writing on every run.
 */
describe("pack fixture writer", () => {
  it("writes the manifests when asked, and its stamp covers every pack", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const root = resolve(here, "..", "..", "..");
    if (process.env.AXIOM_WRITE_PACK_FIXTURES !== "1") {
      // Without the switch this does not write, but it still asserts the property
      // the gate depends on: every registered pack has a stamp entry.
      const stamp = JSON.parse(
        readFileSync(join(root, "fixtures", "packs", "_stamp.json"), "utf8"),
      ) as { digests: Record<string, string> };
      expect(Object.keys(stamp.digests).sort()).toEqual(listPacks().map((pack) => pack.id).sort());
      return;
    }
    const digests = new Map<string, string>();
    for (const pack of listPacks()) {
      const target = join(root, "fixtures", "packs", pack.id, "manifest.json");
      mkdirSync(dirname(target), { recursive: true });
      const body =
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
        ) + "\n";
      writeFileSync(target, body, "utf8");
      // The stamp lets the gate prove the tree matches the packs without importing
      // TypeScript: one hash per manifest, and the full set of ids.
      // Canonical line endings: a Windows checkout writes CRLF, and the stamp
      // must describe the content, not the platform that produced it.
      digests.set(
        pack.id,
        createHash("sha256").update(body.replace(/\r\n/g, "\n"), "utf8").digest("hex"),
      );
    }
    writeFileSync(
      join(root, "fixtures", "packs", "_stamp.json"),
      JSON.stringify({ note: "Generated with the manifests. Checked by infra/ci/packs.mjs.", digests: Object.fromEntries([...digests].sort()) }, null, 2) + "\n",
      "utf8",
    );
  });
});
