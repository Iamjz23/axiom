#!/usr/bin/env node
/**
 * The pack fixture check is part of the gate, so it gets a contract test: a check
 * that cannot fail is not a check. Each case builds a fixture tree plus its stamp
 * in a temp directory and points the script at it with AXIOM_PACKS_ROOT.
 *
 * The check compares each manifest's digest against the stamp the generator wrote,
 * so a deleted pack, an edited manifest and a manifest with no stamp are all
 * caught - the three ways the tree can drift from the packs.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const script = join(root, "infra", "ci", "packs.mjs");

const MANIFEST = {
  id: "ap-exception",
  version: 1,
  industry: "Finance operations",
  decision: "Release or hold an invoice exception?",
  unit: "invoice exception",
  releaseOwner: "AP lead",
  stopCondition: "Any unapproved release stops the redesign.",
  limitations: "Amounts are not modeled.",
};

function manifestText(value) {
  return JSON.stringify(value, null, 2) + "\n";
}

/** Build a tree and a stamp that matches it. */
function tree(manifests, { stamp = true, stampDigests = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "axiom-packs-"));
  const digests = {};
  for (const [packId, value] of Object.entries(manifests)) {
    const target = join(dir, packId);
    mkdirSync(target, { recursive: true });
    const body = manifestText(value);
    writeFileSync(join(target, "manifest.json"), body, "utf8");
    digests[packId] = createHash("sha256").update(body).digest("hex");
  }
  if (stamp) {
    writeFileSync(
      join(dir, "_stamp.json"),
      JSON.stringify({ note: "test", digests: stampDigests ?? digests }, null, 2) + "\n",
      "utf8",
    );
  }
  return dir;
}

function run(dir) {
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

test("a tree that matches its stamp passes", () => {
  const { status, stderr } = run(tree({ "ap-exception": MANIFEST }));
  assert.equal(status, 0, stderr);
});

test("a deleted pack fails", () => {
  const dir = tree({ "ap-exception": MANIFEST, "retail-order": { ...MANIFEST, id: "retail-order" } });
  // Remove a pack but keep the stamp that recorded it.
  rmSync(join(dir, "retail-order", "manifest.json"), { force: true });
  const { status, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /unreadable: fixtures\/packs\/retail-order/);
});

test("a manifest edited without regenerating fails", () => {
  const dir = tree({ "ap-exception": MANIFEST });
  // Edit the file after the stamp was taken.
  writeFileSync(
    join(dir, "ap-exception", "manifest.json"),
    manifestText({ ...MANIFEST, rival: "an edit nobody regenerated" }),
    "utf8",
  );
  const { status, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /stale: fixtures\/packs\/ap-exception/);
});

test("a missing stamp fails", () => {
  const dir = tree({ "ap-exception": MANIFEST }, { stamp: false });
  const { status, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /_stamp\.json is missing/);
});

test("an empty stamp fails", () => {
  const dir = tree({}, { stampDigests: {} });
  const { status, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /records no packs/);
});

test("an unexpected pack directory fails", () => {
  const dir = tree({ "ap-exception": MANIFEST });
  mkdirSync(join(dir, "ghost-pack"), { recursive: true });
  writeFileSync(join(dir, "ghost-pack", "manifest.json"), manifestText({ ...MANIFEST, id: "ghost-pack" }), "utf8");
  const { status, stderr } = run(dir);
  assert.notEqual(status, 0);
  assert.match(stderr, /unexpected pack: fixtures\/packs\/ghost-pack/);
});

test("a manifest written with CRLF still matches its stamp", () => {
  // A Windows checkout writes CRLF. The stamp hashes canonical text, so the same
  // manifest must match whichever line endings the clone produced.
  const dir = tree({ "ap-exception": MANIFEST });
  const target = join(dir, "ap-exception", "manifest.json");
  const crlf = readFileSync(target, "utf8").replace(/\r?\n/g, "\r\n");
  writeFileSync(target, crlf, "utf8");
  assert.ok(readFileSync(target, "utf8").includes("\r\n"), "the fixture really is CRLF");
  const { status, stderr } = run(dir);
  assert.equal(status, 0, stderr);
});
