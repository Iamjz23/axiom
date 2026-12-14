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
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { digestFiles, versionDimensions, withoutAnsi } from "./receipt.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const script = join(root, "infra", "ci", "receipt.mjs");
// Read the schema version from its one source, so a migration does not turn
// this contract test into a stale hard-coded number.
const SCHEMA_VERSION = Number(
  readFileSync(join(root, "api", "axiom", "db.py"), "utf8").match(/^SCHEMA_VERSION = (\d+)$/m)[1],
);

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
  // Handbook M0.1: toolchain recorded beside the digest, never omitted.
  assert.match(receipt.toolchain.node, /^v\d+\./);
  assert.equal(typeof receipt.toolchain.pnpm, "string");
  assert.equal(typeof receipt.toolchain.python, "string");
  assert.ok(!receipt.omissions.some((line) => line.includes("2026-12-07")), "dated claims live in dated records");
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
 *
 * This drives the SHIPPED digestFiles over two real trees. The previous shape
 * re-implemented the canonical hash beside the script, so it passed even when
 * the shipped function folded raw bytes back in — the exact regression the R48
 * mutation was supposed to prove.
 */
test("the shipped digest is the same for a CRLF tree and an LF tree", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-digest-"));
  const crlf = join(dir, "crlf");
  const lf = join(dir, "lf");
  mkdirSync(crlf, { recursive: true });
  mkdirSync(lf, { recursive: true });
  writeFileSync(join(crlf, "file.txt"), "one\r\ntwo\r\n", "utf8");
  writeFileSync(join(lf, "file.txt"), "one\ntwo\n", "utf8");
  assert.equal(digestFiles(crlf, ["file.txt"]), digestFiles(lf, ["file.txt"]));
});

test("the shipped digest is deterministic and content-sensitive", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-digest-"));
  writeFileSync(join(dir, "file.txt"), "one\ntwo\n", "utf8");
  const first = digestFiles(dir, ["file.txt"]);
  assert.equal(first, digestFiles(dir, ["file.txt"]));
  assert.match(first, /^[0-9a-f]{64}$/);
  writeFileSync(join(dir, "file.txt"), "one\ntwo\nthree\n", "utf8");
  assert.notEqual(first, digestFiles(dir, ["file.txt"]));
  // The path is part of the identity: the same bytes under another name are not
  // the same input.
  writeFileSync(join(dir, "other.txt"), "one\ntwo\nthree\n", "utf8");
  assert.notEqual(digestFiles(dir, ["file.txt"]), digestFiles(dir, ["other.txt"]));
});

test("a missing input is named, not silently skipped", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-digest-"));
  assert.throws(() => digestFiles(dir, ["absent.txt"]), /absent\.txt/);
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

test("the digest includes gate scripts and the two machine-readable evidence inputs", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  for (const path of ["scripts", "schema", "skills/axiom-intake", "docs/v4/perf-baseline.json", "docs/v4/restore-drill-ui.json"]) {
    assert.ok(receipt.inputs.scope.includes(path), path + " must enter the digest");
  }
  assert.ok(!receipt.inputs.scope.includes("docs"), "the generated receipt is not its own input");
});

test("the published record carries the version dimensions it checked", () => {
  const { receipt } = runGate(transcript(), { exit: 0 });
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(receipt.versions.release, manifest.version);
  assert.equal(receipt.versions.schema, SCHEMA_VERSION);
  assert.equal(receipt.versions.engine, "serial-week/1");
  assert.equal(receipt.versions.consistent, true);
});

/**
 * M0.2 completeness (review finding). Hardware, bundle and subtest evidence were
 * recorded but not required, so a transcript that never named the browser could
 * still publish CI OK — and the record fell back to a hard-coded
 * {engine:"chromium"} / {tool:"vite"} identity it had not observed.
 */
test("a transcript with no browser identity is INCOMPLETE, not CI OK", () => {
  const withoutHardware = gateTranscript().replace(/^hardware:.*\n/m, "");
  const { receipt } = runGate(withoutHardware, { exit: 0 });
  assert.equal(receipt.result, "INCOMPLETE");
  assert.equal(receipt.browser, null);
  assert.match(receipt.reasons.join(" "), /missing one of the counts/);
});

test("a transcript with no build line is INCOMPLETE and records no bundle", () => {
  const withoutBundle = gateTranscript().replace(/^dist\/assets\/index-.*\n/m, "");
  const { receipt } = runGate(withoutBundle, { exit: 0 });
  assert.equal(receipt.result, "INCOMPLETE");
  assert.equal(receipt.build, null);
});

test("a bundle above 1,000 kB still publishes its comma-grouped size", () => {
  const big = transcript({
    "dist/assets/index-abc123.js   730.47 kB │ gzip:   218.03 kB":
      "dist/assets/index-abc123.js   1,210.33 kB │ gzip:   353.84 kB",
  });
  const { receipt } = runGate(big, { exit: 0 });
  assert.equal(receipt.result, "CI OK");
  assert.deepEqual(receipt.build, {
    tool: "vite",
    bundle_kb: 1210.33,
    bundle_gzip_kb: 353.84,
  });
});

test("a transcript with no subtest count is INCOMPLETE", () => {
  const withoutSubtests = gateTranscript().replace(/, 21 subtests passed/g, "");
  const { receipt } = runGate(withoutSubtests, { exit: 0 });
  assert.equal(receipt.result, "INCOMPLETE");
  assert.equal(receipt.tests.python_subtests, null);
});

/**
 * A Git problem used to crash the receipt before any record existed, which is
 * the one outcome a release record must never produce. It is now a FAILED
 * record with the named reason and an unavailable digest.
 */
test("a tree without Git is a FAILED record, not a crash", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-nogit-"));
  const write = (relative, body) => {
    const full = join(dir, relative);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body, "utf8");
  };
  write("infra/ci/receipt.mjs", readFileSync(script, "utf8"));
  write("package.json", JSON.stringify({ version: "4.0.0" }));
  write("web/package.json", JSON.stringify({ version: "4.0.0" }));
  write("api/pyproject.toml", '[project]\nversion = "4.0.0"\n');
  write("api/axiom/db.py", "SCHEMA_VERSION = 13\n");
  write("web/src/engine/simulate.mjs", "export const ENGINE_VERSION = 'serial-week/1';\n");
  const log = join(dir, "gate.log");
  const out = join(dir, "receipt.json");
  writeFileSync(log, gateTranscript(), "utf8");
  let status = 0;
  try {
    execFileSync(
      process.execPath,
      [join(dir, "infra", "ci", "receipt.mjs"), "--log", log, "--exit", "0", "--elapsed", "1", "--out", out],
      { cwd: dir, encoding: "utf8", stdio: "pipe" },
    );
  } catch (error) {
    status = error.status ?? 1;
  }
  assert.notEqual(status, 0);
  const receipt = JSON.parse(readFileSync(`${out}.failed.json`, "utf8"));
  assert.equal(receipt.result, "FAILED");
  assert.equal(receipt.inputs.digest_sha256, "unavailable");
  assert.match(receipt.reasons.join(" "), /git/i);
});

test("colour codes in a passing transcript do not hide its counts", () => {
  const coloured = "\u001b[2m      Tests \u001b[22m \u001b[1m\u001b[32m487 passed\u001b[39m\u001b[22m\u001b[90m (487)\u001b[39m";
  assert.match(withoutAnsi(coloured), /Tests\s+(\d+) passed \(\d+\)/);
  const bundle = "\u001b[2mdist/\u001b[22m\u001b[36massets/index-CHBcqm2G.js   \u001b[39m\u001b[1m\u001b[33m877.98 kB\u001b[39m\u001b[22m\u001b[2m │ gzip: 260.17 kB\u001b[22m";
  assert.match(withoutAnsi(bundle), /dist\/assets\/index-[\w-]+\.js\s+([\d.]+) kB │ gzip:\s+([\d.]+) kB/);
});
