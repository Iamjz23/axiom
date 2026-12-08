#!/usr/bin/env node
/**
 * The pack fixture check is part of the gate, so it gets a contract test: a check
 * that cannot fail is not a check. Each case builds a fixture tree in a temp
 * directory and points the script at it with AXIOM_PACKS_ROOT.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const script = join(root, "infra", "ci", "packs.mjs");

const COMPLETE = {
  id: "ap-exception",
  version: 1,
  industry: "Finance operations",
  decision: "Release or hold an invoice exception?",
  unit: "invoice exception",
  releaseOwner: "AP lead",
  stopCondition: "Any unapproved release stops the redesign.",
  limitations: "Amounts are not modeled.",
};

function run(tree) {
  const dir = mkdtempSync(join(tmpdir(), "axiom-packs-"));
  for (const [packId, manifest] of Object.entries(tree)) {
    const target = join(dir, packId);
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
  }
  let status = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [script, "--check"], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, AXIOM_PACKS_ROOT: dir },
    });
  } catch (error) {
    status = error.status ?? 1;
    stderr = String(error.stderr ?? "");
  }
  return { status, stderr };
}

test("a complete fixture tree passes", () => {
  const { status } = run({ "ap-exception": COMPLETE });
  assert.equal(status, 0);
});

test("an empty tree fails", () => {
  const { status, stderr } = run({});
  assert.notEqual(status, 0);
  assert.match(stderr, /no pack fixtures exist/);
});

test("a manifest missing a required field fails and names it", () => {
  const { status, stderr } = run({ "ap-exception": { ...COMPLETE, releaseOwner: undefined } });
  assert.notEqual(status, 0);
  assert.match(stderr, /missing releaseOwner/);
});

test("a manifest whose id does not match its directory fails", () => {
  const { status, stderr } = run({ "ap-exception": { ...COMPLETE, id: "something-else" } });
  assert.notEqual(status, 0);
  assert.match(stderr, /manifest id is something-else/);
});

test("a manifest with no stop condition fails", () => {
  const { status, stderr } = run({ "ap-exception": { ...COMPLETE, stopCondition: "" } });
  assert.notEqual(status, 0);
  assert.match(stderr, /no stop condition/);
});
