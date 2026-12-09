#!/usr/bin/env node
/**
 * The mutation harness catches checks that cannot fail, so it gets its own check:
 * every case's anchor must exist in the file it names today. An anchor that has
 * drifted makes the case vacuous while still reporting "caught".
 *
 * The cases are imported, not string-parsed: a regex over source cannot see JS
 * string escapes, which is how the first version of this test mis-read one anchor.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  CASES,
  INTENDED_FAILURE,
  countsIn,
  inLineEndingsOf,
  judgeClean,
  judgeMutated,
  looksLikeSetupError,
} from "./mutants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

test("the harness has a real case list", () => {
  assert.ok(Array.isArray(CASES));
  assert.ok(CASES.length >= 6, `only ${CASES.length} cases`);
  const real = CASES.filter((caseSpec) => !caseSpec.control);
  const controls = CASES.filter((caseSpec) => caseSpec.control);
  // A no-op control per runner family: a broken interpreter, a stale build, a
  // Git-free copy or a broken node_modules junction must show up as a control
  // failure instead of making a real case look caught. The previous single
  // control exercised only the pack suite (handbook F11).
  assert.ok(controls.length >= 3, `only ${controls.length} control case(s)`);
  for (const control of controls) {
    assert.equal(control.find, control.replace, `${control.id} must be a no-op`);
    assert.ok(!control.expect, `${control.id} must not name an intended failure`);
  }
  const controlRunners = new Set(controls.map((control) => control.test.split(" ")[0]));
  assert.ok(controlRunners.size >= 2, "controls must not all exercise one runner");
  assert.ok(real.length >= 6, `only ${real.length} real cases`);
  for (const caseSpec of real) {
    assert.ok(caseSpec.id && caseSpec.file && caseSpec.find && caseSpec.replace && caseSpec.test);
    assert.notEqual(caseSpec.find, caseSpec.replace, `${caseSpec.id}: mutation changes nothing`);
  }
});

test("every anchor exists in the file it names", () => {
  for (const caseSpec of CASES) {
    const text = readFileSync(join(root, caseSpec.file), "utf8");
    const find = inLineEndingsOf(text, caseSpec.find);
    const replace = inLineEndingsOf(text, caseSpec.replace);
    assert.ok(text.includes(find), `${caseSpec.id}: anchor not found in ${caseSpec.file}`);
    // And the mutated form must not already be there, or the case proves nothing.
    assert.ok(
      !text.includes(replace) || replace.includes(find),
      `${caseSpec.id}: the un-fixed form is already present`,
    );
  }
});

test("every case names a test that exists", () => {
  for (const caseSpec of CASES) {
    const spec = caseSpec.test;
    if (spec.startsWith("PY ")) continue;
    const path = spec.startsWith("WEB ")
      ? join("web", spec.slice(4))
      : spec.replace(/^node --test /, "");
    assert.doesNotThrow(
      () => readFileSync(join(root, path), "utf8"),
      `${caseSpec.id}: ${path} does not exist`,
    );
  }
});

/**
 * F11: a failing command is not a caught mutation. The review found the harness
 * counting setup errors (a Git-free copy, a broken interpreter) as proof and a
 * no-op control that only exercised one suite. These tests pin the judgement
 * functions and the CLI's refusal to run nothing.
 */
import { execFileSync } from "node:child_process";

test("a passing target is not a caught mutation", () => {
  const run = { status: 0, timedOut: false, output: "5 passed in 0.21s" };
  assert.equal(judgeClean("pytest", run).ok, true);
  assert.equal(judgeMutated("pytest", { ...run, status: 1, output: "1 failed, 4 passed" }).caught, true);
});

test("the node runner's own summary is read, not any passing word", () => {
  const clean = { status: 0, timedOut: false, output: "\u2139 tests 18\n\u2139 pass 18\n\u2139 fail 0" };
  assert.equal(judgeClean("node", clean).ok, true);
  const caught = judgeMutated("node", {
    status: 1,
    timedOut: false,
    output: [
      "\u2139 tests 18",
      "\u2139 pass 17",
      "\u2139 fail 1",
      "\u2716 the digest is the same (2ms)",
      "AssertionError [ERR_ASSERTION]: the digest must be deterministic",
    ].join("\n"),
  });
  assert.equal(caught.caught, true);
  // The record names the failing test even when the assertion line follows it.
  assert.match(caught.detail, /\u2716 the digest is the same|AssertionError/);
});

test("a vitest failure is counted from its summary line", () => {
  const clean = { status: 0, timedOut: false, output: " Tests  6 passed (6)" };
  assert.equal(judgeClean("vitest", clean).ok, true);
  const caught = judgeMutated("vitest", {
    status: 1,
    timedOut: false,
    output: " Tests  1 failed | 5 passed (6)\n FAIL  tests/unit/x.test.ts > names the rule",
  });
  assert.equal(caught.caught, true);
  assert.equal(countsIn("vitest", caught.detail).failed, 1);
});

test("a git-free copy is a setup error, never a caught mutation", () => {
  // The exact shape the review found being credited as R48's proof.
  const run = {
    status: 1,
    timedOut: false,
    output: "fatal: not a git repository (or any of the parent directories): .git\n2 failed, 12 passed",
  };
  assert.equal(looksLikeSetupError(run.output), true);
  assert.equal(judgeMutated("pytest", run).caught, false);
  assert.match(judgeMutated("pytest", run).reason, /setup error/);
});

test("a non-zero exit with no failing test is not evidence", () => {
  const run = { status: 1, timedOut: false, output: "Something went wrong\n" };
  assert.equal(judgeMutated("node", run).caught, false);
  assert.match(judgeMutated("node", run).reason, /no failing test/);
});

test("a target that never ran cannot be a clean control", () => {
  const run = { status: 5, timedOut: false, output: "no tests ran in 0.01s" };
  assert.equal(judgeClean("pytest", run).ok, false);
  assert.match(judgeClean("pytest", run).reason, /could not run/);
});

test("a timeout is an infrastructure failure in both directions", () => {
  const run = { status: null, timedOut: true, output: "" };
  assert.equal(judgeClean("node", run).ok, false);
  assert.equal(judgeMutated("node", run).caught, false);
});

test("an unknown mutation id is rejected instead of running nothing", () => {
  let status = 0;
  let stderr = "";
  try {
    execFileSync(process.execPath, [join(root, "infra", "ci", "mutants.mjs"), "--only", "NO-SUCH-CASE"], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    status = error.status ?? 1;
    stderr = String(error.stderr ?? "");
  }
  assert.equal(status, 2);
  assert.match(stderr, /no case named NO-SUCH-CASE/);
});

/**
 * F11: "require the intended assertion to change". A count of failed tests is
 * satisfied by a load error or by a different test; the case must name the
 * assertion its regression owns.
 */
test("every real case names the assertion it must break", () => {
  for (const caseSpec of CASES.filter((entry) => !entry.control)) {
    assert.ok(caseSpec.expect, `${caseSpec.id} names no intended failure`);
    assert.equal(
      INTENDED_FAILURE[caseSpec.id],
      caseSpec.expect,
      `${caseSpec.id} is missing from INTENDED_FAILURE`,
    );
  }
  const ids = new Set(CASES.map((entry) => entry.id));
  for (const id of Object.keys(INTENDED_FAILURE)) {
    assert.ok(ids.has(id), `INTENDED_FAILURE names an unknown case ${id}`);
  }
});

test("a different failing test is not a caught mutation", () => {
  const run = {
    status: 1,
    timedOut: false,
    output: "✖ a different test entirely (2ms)\nℹ pass 4\nℹ fail 1",
  };
  const verdict = judgeMutated("node", run, "the digest is the same");
  assert.equal(verdict.caught, false);
  assert.match(verdict.reason, /different test failed/);
});

test("a syntax error reports a failing test but is not a caught mutation", () => {
  const run = {
    status: 1,
    timedOut: false,
    output: "SyntaxError: Unexpected token\nℹ pass 0\nℹ fail 1",
  };
  assert.equal(judgeMutated("node", run, "anything").caught, false);
});

test("a multi-line anchor matches a CRLF checkout as well as an LF one", () => {
  const lf = "a\n  b\n";
  const crlf = "a\r\n  b\r\n";
  assert.equal(inLineEndingsOf(lf, "a\n  b"), "a\n  b");
  assert.equal(inLineEndingsOf(crlf, "a\n  b"), "a\r\n  b");
  assert.ok(crlf.includes(inLineEndingsOf(crlf, "a\n  b")));
});
