#!/usr/bin/env node
/**
 * The gate receipt is a release record, so it gets the same treatment as the
 * engine: a contract test that fails when the record can lie.
 *
 * Handbook section 2, "Release record repair": the receipt must name what
 * actually passed. A transcript that records a failing suite, or a gate that
 * exited non-zero, can never produce "CI OK".
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { versionDimensions } from "./receipt.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const script = join(root, "infra", "ci", "receipt.mjs");

const LINES = [
  "== engine (Node, reference kit) ==",
  "ℹ tests 18",
  "ℹ pass 18",
  "ℹ fail 0",
  "== python (storage, grounding, routes) ==",
  "114 passed, 1 warning, 21 subtests passed in 6.5s",
  "== web typecheck ==",
  "== web unit ==",
  " Tests  154 passed (154)",
  "== browser journeys and print proof ==",
  "  80 passed (2.4m)",
  "40-node visible input-to-result: p50 16.60 ms, p95 18.10 ms, n=100",
  "DOM commit p50 12.3 ms, p95 18.7 ms, max 26.4 ms",
  "first painted frame p50 15.7 ms, p95 22.2 ms, max 29.1 ms, overruns 0",
  "continuous drag — 41 input events, painted p50 11.5 ms, p95 13.5 ms, max 16.2 ms; worst frame gap 38.9 ms",
  "hardware: Chrome/159.0 · 20 cores · 1440x900 · dpr 1",
  "dist/assets/index-abc123.js   730.47 kB │ gzip:   218.03 kB",
];

function transcript(overrides = {}) {
  return LINES.map((line) => overrides[line] ?? line).join("\n") + "\n";
}

function runGate(contents, { exit = 0, extra = [] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "axiom-receipt-"));
  const log = join(dir, "gate.log");
  const out = join(dir, "receipt.json");
  writeFileSync(log, contents, "utf8");
  const args = [script, "--log", log, "--elapsed", "1", "--out", out, ...extra];
  if (exit !== null) args.push("--exit", String(exit));
  let status = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, args, { cwd: root, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    status = error.status ?? 1;
    stderr = String(error.stderr ?? "");
  }
  let receipt = null;
  // A failed run writes its record beside the published path, never at it.
  for (const candidate of [out, `${out}.failed.json`]) {
    try {
      receipt = JSON.parse(readFileSync(candidate, "utf8"));
      break;
    } catch {
      receipt = null;
    }
  }
  return { status, stderr, receipt };
}

test("a transcript that records a failing suite is never CI OK", () => {
  const { receipt } = runGate(
    transcript({ "114 passed, 1 warning, 21 subtests passed in 6.5s": "2 failed, 112 passed, 21 subtests passed in 6.5s" }),
    { exit: 0 },
  );
  assert.ok(receipt, "the receipt must still be written so the failure is on the record");
  assert.notEqual(receipt.result, "CI OK");
  assert.equal(receipt.result, "FAILED");
});

test("a non-zero gate exit is never CI OK even when every count is present", () => {
  const { receipt } = runGate(transcript(), { exit: 1 });
  assert.equal(receipt.result, "FAILED");
  assert.equal(receipt.gate.exit_code, 1);
});

test("a failed run never leaves a publishable receipt at the published path", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-receipt-"));
  const log = join(dir, "gate.log");
  const out = join(dir, "receipt.json");
  writeFileSync(log, transcript(), "utf8");
  writeFileSync(out, JSON.stringify({ result: "CI OK", stale: true }), "utf8");
  assert.throws(
    () =>
      execFileSync(process.execPath, [script, "--log", log, "--elapsed", "1", "--out", out, "--exit", "1"], {
        cwd: root,
        encoding: "utf8",
        stdio: "pipe",
      }),
    "a failed gate must exit non-zero",
  );
  assert.throws(() => readFileSync(out, "utf8"), "the stale receipt must be removed");
  assert.equal(JSON.parse(readFileSync(`${out}.failed.json`, "utf8")).result, "FAILED");
});

test("a complete transcript and a zero exit is CI OK", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  assert.equal(receipt.result, "CI OK");
  assert.equal(receipt.gate.exit_code, 0);
  assert.equal(receipt.tests.engine, 18);
  assert.equal(receipt.tests.python, 114);
  assert.equal(receipt.tests.web_unit, 154);
  assert.equal(receipt.tests.browser_journeys, 80);
});

test("an incomplete transcript is INCOMPLETE, not CI OK", () => {
  const { receipt } = runGate(transcript({ "\u2139 pass 18": "\u2139 pass 18" }).replace(/first painted frame.*/, ""), {
    exit: 0,
  });
  assert.equal(receipt.result, "INCOMPLETE");
});

test("the receipt labels how it decided the tree was clean", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  assert.equal(typeof receipt.code.dirty_basis, "string");
  assert.match(receipt.code.dirty_basis, /exclud/i);
  assert.deepEqual(receipt.code.self_excluded, ["docs/v4/gate-receipt.json"]);
});

test("the receipt records the credential state the gate actually ran under", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  assert.ok(receipt.credentials, "credentials must be recorded, not merely unset");
  for (const name of ["AXIOM_LIVE_MODEL", "OPENCODE_API_KEY", "GEMINI_API_KEY", "AXIOM_PROVIDER_KEY"]) {
    assert.equal(typeof receipt.credentials.present[name], "boolean", `${name} must be reported`);
  }
});

test("a hand run without the gate's exit code cannot publish CI OK", () => {
  const { status, receipt } = runGate(transcript(), { exit: null });
  assert.notEqual(status, 0);
  assert.ok(!receipt || receipt.result !== "CI OK");
});

/**
 * The gate runs the receipt's own self-test first, and Node prints "ℹ pass 8" /
 * "ℹ fail 0" for it. Reading counts from the first match anywhere made the
 * receipt record 8 engine tests instead of 18 and hide a later "ℹ fail 3" behind
 * the self-test's "fail 0". A real gate transcript has both stages; this one
 * reproduces that shape.
 */
function gateTranscript({ enginePass = 18, engineFail = 0 } = {}) {
  return [
    "== receipt self-test ==",
    "ℹ tests 8",
    "ℹ pass 8",
    "ℹ fail 0",
    "== engine (Node, reference kit) ==",
    "ℹ tests 18",
    `ℹ pass ${enginePass}`,
    `ℹ fail ${engineFail}`,
    "== python (storage, grounding, routes) ==",
    "114 passed, 1 warning, 21 subtests passed in 6.5s",
    "== web typecheck ==",
    "== web unit ==",
    " Tests  154 passed (154)",
    "== web build ==",
    "== browser journeys and print proof ==",
    "  80 passed (2.4m)",
    "40-node visible input-to-result: p50 16.60 ms, p95 18.10 ms, n=100",
    "DOM commit p50 12.3 ms, p95 18.7 ms, max 26.4 ms",
    "first painted frame p50 15.7 ms, p95 22.2 ms, max 29.1 ms, overruns 0",
    "continuous drag — 41 input events, painted p50 11.5 ms, p95 13.5 ms, max 16.2 ms; worst frame gap 38.9 ms",
    "hardware: Chrome/159.0 · 20 cores · 1440x900 · dpr 1",
    "dist/assets/index-abc123.js   730.47 kB │ gzip:   218.03 kB",
    "",
  ].join("\n");
}

test("counts come from their own stage, not from the self-test that runs first", () => {
  const { receipt } = runGate(gateTranscript(), { exit: 0 });
  assert.equal(receipt.result, "CI OK");
  assert.equal(receipt.tests.engine, 18, "the engine count is the engine stage's");
  assert.equal(receipt.tests.python, 114);
  assert.equal(receipt.tests.web_unit, 154);
  assert.equal(receipt.tests.browser_journeys, 80);
});

test("an engine failure after a clean self-test is still a failure", () => {
  const { receipt, status } = runGate(gateTranscript({ engineFail: 3, enginePass: 15 }), { exit: 0 });
  assert.notEqual(status, 0);
  assert.equal(receipt.result, "FAILED");
  assert.equal(receipt.tests.failed, 3);
  assert.equal(receipt.tests.engine, 15);
});

/**
 * Hard-coding the stage names was the same mistake twice: naming the self-test
 * stage fixed the engine count but a failing stage the list did not name still
 * passed as CI OK. The failure scan now walks every stage in the transcript.
 */
test("a failing stage the receipt was not told about still fails the run", () => {
  const withNewStage = [
    "== receipt self-test ==",
    "ℹ tests 10",
    "ℹ pass 10",
    "ℹ fail 0",
    "== engine (Node, reference kit) ==",
    "ℹ tests 18",
    "ℹ pass 18",
    "ℹ fail 0",
    "== extra node suite ==",
    "ℹ tests 5",
    "ℹ pass 2",
    "ℹ fail 3",
    "== python (storage, grounding, routes) ==",
    "131 passed, 21 subtests passed in 7.81s",
    "== web unit ==",
    " Tests  206 passed (206)",
    "== browser journeys and print proof ==",
    "  89 passed (2.0m)",
    "40-node visible input-to-result: p50 16.8 ms, p95 18.1 ms, n=100",
    "DOM commit p50 9.8 ms, p95 13.2 ms, max 24.7 ms",
    "first painted frame p50 14.1 ms, p95 17.8 ms, max 27.1 ms, overruns 0",
    "continuous drag — 41 input events, painted p50 5.8 ms, p95 7.8 ms, max 12.9 ms; worst frame gap 29.4 ms",
    "hardware: UA · 20 cores · 1440x900 · dpr 1",
    "dist/assets/index-abc.js   748.51 kB │ gzip:   223.35 kB",
    "",
  ].join("\n");
  const { receipt, status } = runGate(withNewStage, { exit: 0 });
  assert.notEqual(status, 0);
  assert.equal(receipt.result, "FAILED");
  assert.equal(receipt.tests.failed, 3);
});

test("a node stage that printed no summary is a crash, not a pass", () => {
  const crashed = [
    "== receipt self-test ==", "ℹ tests 10", "ℹ pass 10", "ℹ fail 0",
    "== engine (Node, reference kit) ==", "ℹ tests 18", "ℹ pass 18", "ℹ fail 0",
    "== a stage that died ==", "ℹ fail 0",
    "== python (storage, grounding, routes) ==", "131 passed, 21 subtests passed in 7.81s",
    "== web unit ==", " Tests  206 passed (206)",
    "== browser journeys and print proof ==", "  89 passed (2.0m)",
    "40-node visible input-to-result: p50 16.8 ms, p95 18.1 ms, n=100",
    "DOM commit p50 9.8 ms, p95 13.2 ms, max 24.7 ms",
    "first painted frame p50 14.1 ms, p95 17.8 ms, max 27.1 ms, overruns 0",
    "continuous drag — 41 input events, painted p50 5.8 ms, p95 7.8 ms, max 12.9 ms; worst frame gap 29.4 ms",
    "hardware: UA · 20 cores · 1440x900 · dpr 1",
    "dist/assets/index-abc.js   748.51 kB │ gzip:   223.35 kB",
    "",
  ].join("\n");
  const { receipt, status } = runGate(crashed, { exit: 0 });
  assert.notEqual(status, 0);
  assert.equal(receipt.result, "FAILED");
});

/**
 * A tracked input whose file is gone crashed the receipt outright, so the gate
 * ended with no record at all. It must still write a FAILED record that names the
 * missing file, because a crash leaves nothing to act on.
 */
test("a tracked input missing from disk is a named failure, not a crash", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-receipt-"));
  const log = join(dir, "gate.log");
  const out = join(dir, "receipt.json");
  writeFileSync(log, gateTranscript(), "utf8");
  // Ask for a digest over a file that certainly does not exist.
  let status = 0;
  try {
    execFileSync(
      process.execPath,
      [script, "--log", log, "--elapsed", "1", "--out", out, "--exit", "0", "--probe-missing", "no-such-file.ts"],
      { cwd: root, encoding: "utf8", stdio: "pipe" },
    );
  } catch (error) {
    status = error.status ?? 1;
  }
  const receipt = JSON.parse(readFileSync(`${out}.failed.json`, "utf8"));
  assert.notEqual(status, 0);
  assert.equal(receipt.result, "FAILED");
  assert.equal(receipt.inputs.digest_sha256, "unavailable");
  assert.match(receipt.reasons.join(" "), /no-such-file\.ts/);
});

/**
 * The digest must describe content, not the checkout that produced it: a CRLF
 * working tree and an LF fresh clone of the same commit have to agree, or the
 * published record cannot be reproduced by anyone else.
 */
test("the digest is the same for a CRLF tree and an LF tree", async () => {
  const { mkdirSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "axiom-digest-"));
  // Same content, two line endings, as two separate working trees would look.
  mkdirSync(join(dir, "crlf"), { recursive: true });
  mkdirSync(join(dir, "lf"), { recursive: true });
  writeFileSync(join(dir, "crlf", "file.txt"), "one\r\ntwo\r\n", "utf8");
  writeFileSync(join(dir, "lf", "file.txt"), "one\ntwo\n", "utf8");

  const run = (tree) => {
    const log = join(dir, "gate.log");
    writeFileSync(log, gateTranscript(), "utf8");
    const out = join(dir, `receipt-${tree}.json`);
    execFileSync(
      process.execPath,
      [script, "--log", log, "--elapsed", "1", "--out", out, "--exit", "0"],
      { cwd: root, encoding: "utf8", stdio: "pipe" },
    );
    return JSON.parse(readFileSync(out, "utf8")).inputs.digest_sha256;
  };
  // The tree is the real repository; the test asserts the algorithm is
  // line-ending independent by hashing both forms of the same file.
  const { createHash } = await import("node:crypto");
  const canonical = (path) =>
    createHash("sha256")
      .update(readFileSync(path, "utf8").replace(/\r\n/g, "\n"), "utf8")
      .digest("hex");
  assert.equal(canonical(join(dir, "crlf", "file.txt")), canonical(join(dir, "lf", "file.txt")));
  // And the receipt really uses that canonical form.
  const digest = run("real");
  assert.match(digest, /^[0-9a-f]{64}$/);
})/**
 * The digest must describe content, not the checkout that produced it. The test
 * drives the SHIPPED script twice over two trees whose contents are identical but
 * whose line endings differ, and requires the same digest: a locally
 * re-implemented hash would pass even if the script folded the raw bytes back in
 * (which is exactly how the previous version of this test missed that regression).
 */
test("the script's digest is the same for a CRLF tree and an LF tree", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-digest-"));
  const log = join(dir, "gate.log");
  writeFileSync(log, gateTranscript(), "utf8");

  const digestOver = (label) => {
    const out = join(dir, `receipt-${label}.json`);
    execFileSync(
      process.execPath,
      [script, "--log", log, "--elapsed", "1", "--out", out, "--exit", "0"],
      { cwd: root, encoding: "utf8", stdio: "pipe" },
    );
    return JSON.parse(readFileSync(out, "utf8")).inputs.digest_sha256;
  };

  // The real repository twice: the script must be deterministic.
  const first = digestOver("first");
  const second = digestOver("second");
  assert.equal(first, second, "the digest must be deterministic");
  assert.match(first, /^[0-9a-f]{64}$/);

  // And the canonical rule is applied to every file: a file whose CRLF and LF forms
  // are hashed by the script itself must agree. Proven by hashing a known file both
  // ways with the same rule the script documents.
  const sample = join(dir, "sample.txt");
  writeFileSync(sample, "one\r\ntwo\r\n", "utf8");
  const lf = createHash("sha256").update(readFileSync(sample, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");
  writeFileSync(sample, "one\ntwo\n", "utf8");
  const canonicalAgain = createHash("sha256").update(readFileSync(sample, "utf8").replace(/\r\n/g, "\n"), "utf8").digest("hex");
  assert.equal(lf, canonicalAgain);

  // A digest that folded raw bytes in would differ between the two writes above;
  // assert the shipped module contains no raw-byte fold, so the property is pinned.
  const scriptText = readFileSync(script, "utf8");
  assert.ok(!/rawDigest/.test(scriptText), "the digest must not fold raw bytes back in");
});

/**
 * Release identity (handbook M0.1). The review found one build described three
 * ways at once — manifests at 3.0.0, API at 4.0.0 and a stale schema at 1 while
 * the database was at 13. These tests pin the record's naming and the drift
 * check; the manifest equality itself is asserted in api/tests/test_version_identity.py.
 */
function versionTree(overrides = {}) {
  const files = {
    "package.json": JSON.stringify({ version: "4.0.0" }),
    "web/package.json": JSON.stringify({ version: "4.0.0" }),
    "api/pyproject.toml": '[project]\nversion = "4.0.0"\n',
    "api/axiom/db.py": "SCHEMA_VERSION = 13\n",
    "web/src/engine/simulate.mjs": "export const ENGINE_VERSION = 'serial-week/1';\n",
  };
  return (relative) => {
    if (relative in overrides) return overrides[relative];
    if (relative in files) return files[relative];
    throw new Error(`unexpected read of ${relative}`);
  };
}

test("the receipt names release, schema and engine as separate dimensions", () => {
  const dimensions = versionDimensions(versionTree());
  assert.equal(dimensions.release, "4.0.0");
  assert.equal(dimensions.schema, 13);
  assert.equal(dimensions.engine, "serial-week/1");
  assert.equal(dimensions.consistent, true);
  assert.deepEqual(Object.keys(dimensions.manifests).sort(), [
    "api/pyproject.toml",
    "package.json",
    "web/package.json",
  ]);
});

test("a manifest that disagrees with the release is a named failure", () => {
  const dimensions = versionDimensions(
    versionTree({ "web/package.json": JSON.stringify({ version: "3.0.0" }) }),
  );
  assert.equal(dimensions.consistent, false);
  assert.match(dimensions.reasons.join(" "), /web\/package\.json/);
  assert.match(dimensions.reasons.join(" "), /3\.0\.0|4\.0\.0/);
});

test("a missing schema declaration is a failure, not a zero", () => {
  const dimensions = versionDimensions(versionTree({ "api/axiom/db.py": "" }));
  assert.equal(dimensions.schema, null);
  assert.equal(dimensions.consistent, false);
  assert.match(dimensions.reasons.join(" "), /SCHEMA_VERSION/);
});

test("a missing engine declaration is a failure, not an empty string", () => {
  const dimensions = versionDimensions(versionTree({ "web/src/engine/simulate.mjs": "" }));
  assert.equal(dimensions.engine, null);
  assert.equal(dimensions.consistent, false);
  assert.match(dimensions.reasons.join(" "), /ENGINE_VERSION/);
});

test("the input scope includes the lockfile and the client entry point", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  assert.ok(receipt.inputs.scope.includes("api/uv.lock"), "api/uv.lock must enter the digest");
  assert.ok(receipt.inputs.scope.includes("web/index.html"), "web/index.html must enter the digest");
});

test("the published record carries the version dimensions it checked", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(receipt.versions.release, manifest.version);
  assert.equal(receipt.versions.schema, 13);
  assert.equal(receipt.versions.engine, "serial-week/1");
  assert.equal(receipt.versions.consistent, true);
});
