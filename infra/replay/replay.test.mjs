#!/usr/bin/env node
/**
 * The local replay contract (handbook M1.3).
 *
 * The runner is only useful if it is deterministic, bounded, and the same
 * implementation the browser uses. These tests drive the built artifact
 * directly and through the CLI, so a stale or missing bundle fails the gate
 * rather than silently downgrading every freeze to "historical".
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { evaluateRun } from "../../web/replay-dist/replay.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const artifact = join(root, "web", "replay-dist", "replay.mjs");
const runner = join(here, "run.mjs");

const empty = () => ({ schema_version: 1, nodes: [], edges: [] });

test("the replay bundle is built", () => {
  assert.ok(existsSync(artifact), "run the web build before the replay contract test");
});

test("an empty pair is evaluated without a crash and without a verdict", () => {
  const output = evaluateRun({ baseline: empty(), candidate: empty() });
  assert.equal(output.comparable, false);
  assert.ok(Array.isArray(output.rows) && output.rows.length > 0);
  assert.ok(output.verdict.length > 0);
  assert.equal(output.currency, "CAD");
});

test("the same input produces the same output twice", () => {
  const request = { baseline: empty(), candidate: empty() };
  assert.deepEqual(evaluateRun(request), evaluateRun(request));
});

test("the CLI and the direct call agree", () => {
  const directory = mkdtempSync(join(tmpdir(), "axiom-replay-"));
  const requestPath = join(directory, "request.json");
  writeFileSync(requestPath, JSON.stringify({ baseline: empty(), candidate: empty() }), "utf8");
  const cli = JSON.parse(
    execFileSync(process.execPath, [runner, requestPath], { cwd: root, encoding: "utf8" }),
  );
  assert.deepEqual(cli, evaluateRun({ baseline: empty(), candidate: empty() }));
});

test("a request without both graphs is refused by the CLI", () => {
  const directory = mkdtempSync(join(tmpdir(), "axiom-replay-"));
  const requestPath = join(directory, "request.json");
  writeFileSync(requestPath, JSON.stringify({ baseline: empty() }), "utf8");
  let status = 0;
  try {
    execFileSync(process.execPath, [runner, requestPath], { cwd: root, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    status = error.status ?? 1;
  }
  assert.equal(status, 2);
});
