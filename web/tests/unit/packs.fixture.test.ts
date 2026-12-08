import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listPacks } from "../../src/domain/packs";

/**
 * Handbook section 9's suggested layout names `fixtures/packs/<pack-id>/` holding
 * "manifest, source attribution, ordinary/exception examples". The packs live in
 * TypeScript because the client imports them, so this suite writes the named
 * fixture tree from the real package - the single source - and then asserts the
 * tree on disk matches. A pack edit that forgets to regenerate fails here.
 *
 * Run with AXIOM_WRITE_PACK_FIXTURES=1 to regenerate.
 */
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..", "..");

function manifestOf(pack: ReturnType<typeof listPacks>[number]) {
  return {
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
    note: "Generated from web/src/domain/packs by packs.fixture.test.ts. Edit the pack, not this file.",
  };
}

describe("the pack fixture tree", () => {
  it("matches the packs on disk", () => {
    const write = process.env.AXIOM_WRITE_PACK_FIXTURES === "1";
    const problems: string[] = [];
    for (const pack of listPacks()) {
      const target = join(root, "fixtures", "packs", pack.id, "manifest.json");
      const body = JSON.stringify(manifestOf(pack), null, 2) + "\n";
      if (write) {
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, body, "utf8");
        continue;
      }
      let onDisk = "";
      try {
        onDisk = readFileSyncSafe(target);
      } catch {
        problems.push(`missing: fixtures/packs/${pack.id}/manifest.json`);
        continue;
      }
      if (onDisk !== body) problems.push(`stale: fixtures/packs/${pack.id}/manifest.json`);
    }
    expect(problems).toEqual([]);
  });
});

function readFileSyncSafe(path: string): string {
  // Imported lazily so the write pass above does not need it.
  const { readFileSync } = require("node:fs") as typeof import("node:fs");
  return readFileSync(path, "utf8");
}
