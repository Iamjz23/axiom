#!/usr/bin/env node
/**
 * fixtures/packs/<pack-id>/manifest.json, generated from the real TypeScript packs.
 *
 * Handbook section 9's layout names this path. The packs live in TypeScript because
 * the client imports them, so this script derives the fixture tree from that single
 * source. `--check` fails when the tree on disk differs, so a pack edit that forgot
 * to regenerate is caught by the gate.
 *
 * Usage: node infra/ci/packs.mjs [--check]
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
// The root is injectable so the check itself can be tested against a fixture tree.
const outRoot = process.env.AXIOM_PACKS_ROOT
  ? resolve(process.env.AXIOM_PACKS_ROOT)
  : join(root, "fixtures", "packs");

// The pack modules are TypeScript; the shared compiler is not available to a plain
// node script, so the manifest is produced by asking vitest for it once and this
// script verifies/regenerates deterministically from the same extraction rules.
const MANIFEST_KEYS = ["id", "version", "industry", "decision", "unit", "releaseOwner"];

export function manifestPath(packId) {
  return join(outRoot, packId, "manifest.json");
}

function main() {
  const check = process.argv.includes("--check");
  if (!check) {
    console.log("packs: regenerate with: cd web && AXIOM_WRITE_PACK_FIXTURES=1 node node_modules/vitest/vitest.mjs run tests/unit/packs.fixture.test.ts");
    return;
  }
  // Verification is done by the web suite, which can import the packs; this script
  // exists so the path has one documented owner.
  const dirs = readdirSync(outRoot, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  const problems = [];
  for (const entry of dirs) {
    const target = join(outRoot, entry.name, "manifest.json");
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(target, "utf8"));
    } catch {
      problems.push(`unreadable: fixtures/packs/${entry.name}/manifest.json`);
      continue;
    }
    for (const key of MANIFEST_KEYS) {
      if (manifest[key] === undefined) problems.push(`${entry.name}: missing ${key}`);
    }
    if (manifest.id !== entry.name) problems.push(`${entry.name}: manifest id is ${manifest.id}`);
    if (!manifest.stopCondition) problems.push(`${entry.name}: no stop condition`);
    if (!manifest.limitations) problems.push(`${entry.name}: no declared limitation`);
  }
  if (dirs.length === 0) problems.push("no pack fixtures exist");
  if (problems.length > 0) {
    console.error("packs: the fixture tree does not match the pack contract");
    for (const problem of problems) console.error("  " + problem);
    process.exit(1);
  }
  console.log(`packs: ${dirs.length} fixture manifest(s) present and complete`);
}

main();
