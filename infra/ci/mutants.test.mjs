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
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  CASES,
  INTENDED_FAILURE,
  countsIn,
  expectedFailureOf,
  failingTestName,
  fixtureOf,
  inLineEndingsOf,
  judgeClean,
  judgeMutated,
  looksLikeSetupError,
  receiptEntry,
} from "./mutants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

// V2.3 supersedes browser persistence, not the obligation to keep the exact
// retry in the active project. Reconstruct only the three fields changed
// from V1 (09a1f41b); the target and named assertion must remain identical.
const pasteId = "W8f2-pending-source-not-persisted";
const priorV1 = CASES.map(rule => rule.id === pasteId ? {
    ...rule,
    why: "a source whose write failed is kept on this device under the project id, so a reload keeps the recoverable text",
    find: "        savePendingSource(pending);",
    replace: "        void pending;",
  } : rule);
test("V2 pins the private paste lifetime without reclassifying lost retries", () => {
  const hash = createHash("sha256").update(JSON.stringify(CASES)).digest("hex");
  assert.equal(hash, "307514b71535c5cd407a2c3f900b8639ab6a5ea5d4820a664e346d7d6ce39351");
  const paste = CASES.find(rule => rule.id === pasteId);
  const old = priorV1.find(rule => rule.id === pasteId);
  assert.equal(paste.test, "WEB tests/unit/startMode.test.ts");
  assert.equal(paste.expect, "keeps the text under the project id and says the exact sentence");
  assert.equal(old.expect, paste.expect);
  assert.equal(old.test, paste.test);
  assert.match(paste.find, /pendingSource: Object\.freeze\(pending\)/);
  assert.match(paste.replace, /pendingSource: null/);
  const source = readFileSync(join(root, paste.file), "utf8");
  assert.equal(source.split(paste.find).length - 1, 1);
  assert.equal(readFileSync(join(root, fixtureOf(paste).test_target), "utf8").split(paste.expect).length - 1, 1);
});

// V1 moves seven exact fault injection sites, not their subjects, test names
// or required evidence. Reverse only those source coordinates to authenticate
// the full 8898a8ba rule set as well as both earlier prefix manifests.
const priorCoordinates = new Map([
  ["M1.1-absent-gate", {find:"  const absentConditions = contract.requiredConditions.filter((id) => !gateStates.has(id));"}],
  ["R49-policy-version", {"find":"POLICY_VERSION = \"axiom-run-policy/4\"","replace":"POLICY_VERSION = \"axiom-run-policy/3\""}],
  ["R1-1-routed-eligibility", {"find":"      ...contractTermsOf(baseline.nodes, baselineCurrency),","replace":"      ...contractTermsOf(candidate.nodes, baselineCurrency),"}],
  ["R1-11-exact-contribution", {"find":"    return Number(BigInt(right) - BigInt(left));","replace":"    return Number(right) - Number(left);"}],
  ["R1-17-term-whitespace-web", {"file":"web/src/domain/compare.ts"}],
  ["V42-handout-contract", {"file":"api/axiom/walk_snapshot.py","find":"d.qualityFloor, d.outcomeDefinition, d.buyerMaxDays, d.committedLoad, d.currency,","replace":"d.qualityFloor, d.outcomeDefinition, d.committedLoad, d.currency,"}],
  ["V43F-pair-authority", {"file":"api/axiom/walk_snapshot.py","find":"economics[0].perspective, sequence, approvals)","replace":"economics[0].perspective, sequence)"}],
]);
const prior43 = priorV1.map(rule => ({ ...rule, ...priorCoordinates.get(rule.id) }));
test("V1 preserves the 308 faults and three controls across reviewed coordinate changes", () => {
  const sha = cases => createHash("sha256").update(JSON.stringify(cases)).digest("hex");
  assert.equal(sha(prior43), "c6ce4b7b496bb014bc9be6d71139e7bb9c600058634d7e2c29d144b7a55f24b0");
  assert.equal(sha(priorV1), "e2a428fa3152cb6393e07550424109779f41b6b87d95912da7a898b720f587ac");
  for (const [id, coords] of priorCoordinates) {
    const row = CASES.find(r => r.id === id);
    assert.ok(row && !row.control && row.expect && row.find !== row.replace, id);
    const source = readFileSync(join(root, row.file), "utf8");
    assert.equal(source.split(inLineEndingsOf(source, row.find)).length - 1, 1, id);
    for (const field of Object.keys(coords)) assert.notEqual(row[field], coords[field], id);
  }
});

test("4.2 extends the 278 original checks and three unchanged negative controls", () => {
  // Pin the historical rules AND their exact targets. Changing an anchor or
  // intended assertion requires a reviewed rebase, not just a new total.
  const prior = prior43.slice(0, 281);
  assert.equal(createHash("sha256").update(JSON.stringify(prior)).digest("hex"),
    "31ed0e1a99d74caf23b315e4badd78bfbbaf885918f6f5162126505dc19db97f");
  assert.deepEqual(prior.filter((item) => item.control).map((item) => item.id), [
    "CONTROL-no-op", "CONTROL-no-op-receipt", "CONTROL-no-op-web",
  ]);
  const added = CASES.slice(281);
  assert.equal(new Set(CASES.map((item) => item.id)).size, CASES.length);
  for (const id of [
    "V42-practice-early-key",
    "V42-equal-count-different-case",
    "V42-partial-partner-debit",
    "V42-retry-shared-budget",
    "V42-save-ack-stale",
    "V42-handout-contract",
    "V42-handout-self-compare",
    "V42-pin-scope-race",
    "V42-partial-target-optimum",
    "V42-transfer-chronology",
    "V42-transfer-independence",
    "V42-operator-withdrawal",
    "V42-ack-parent-revision",
    "V42-same-name-board",
  ]) {
    const item = added.find((row) => row.id === id);
    assert.ok(item && !item.control && item.expect, id + " must name a real failure");
    const source = readFileSync(join(root, item.file), "utf8");
    assert.equal(source.split(inLineEndingsOf(source, item.find)).length - 1, 1, id + " must be unambiguous");
  }
});

test("4.3 extends the prior 292 faults with nine disclosure and seven case checks", () => {
  // Only the AP early-key anchor moved: review is now assigned before
  // serialization. Preserve its premature coach, target and intended failure.
  const prior = prior43.slice(0, 295);
  assert.equal(createHash("sha256").update(JSON.stringify(prior)).digest("hex"),
    "65088424a611db72466938471223cac27b49e57bf118be93523aa315034d217f");
  const added = CASES.slice(295);
  assert.deepEqual(added.map((row) => row.id), [
    "V43F-queued-scope",
    "V43F-quantity-laundering",
    "V43F-foreign-observation",
    "V43F-clipped-intent",
    "V43F-pair-authority",
    "V43F-retroactive-rule",
    "V43F-intervention-credit",
    "V43F-actual-cut",
    "V43F-threshold-attribution",
    "V43G-case-source",
    "V43G-case-history",
    "V43G-case-egress",
    "V43G-case-bytes",
    "V43G-exact-floor",
    "V43G-notice-offset",
    "V43G-handoff-account",
  ]);
  for (const entry of added) {
    assert.ok(!entry.control && entry.expect, entry.id + " must name the regression");
    assert.notEqual(entry.find, entry.replace, entry.id + " must change a rule");
    const source = readFileSync(join(root, entry.file), "utf8");
    assert.equal(source.split(inLineEndingsOf(source, entry.find)).length - 1, 1, entry.id + " must be unique");
    const target = readFileSync(join(root, fixtureOf(entry).test_target), "utf8");
    assert.equal(target.split(entry.expect).length - 1, 1, entry.id + " must name one exact assertion");
  }
});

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
 * F-01 exposed the same class from the other side: an intended name that drifted
 * from the test's real name turned a genuine catch into "a different test failed".
 * Every intended name must appear in the test source it names.
 */
test("every intended test name appears in the file it names", () => {
  for (const caseSpec of CASES.filter((entry) => !entry.control)) {
    const spec = caseSpec.test;
    const path = spec.startsWith("PY ")
      ? spec.slice(3)
      : spec.startsWith("WEB ")
        ? join("web", spec.slice(4))
        : spec.replace(/^node --test /, "");
    const source = readFileSync(join(root, path), "utf8");
    assert.ok(
      source.includes(caseSpec.expect),
      `${caseSpec.id}: the intended test "${caseSpec.expect}" is not in ${path}`,
    );
  }
});

/**
 * F11: a failing command is not a caught mutation. The review found the harness
 * counting setup errors (a Git-free copy, a broken interpreter) as proof and a
 * no-op control that only exercised one suite. These tests pin the judgement
 * functions and the CLI's refusal to run nothing.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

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

test("the intended test among several failing tests is credited", () => {
  // One mutation can break a shared message used by more than one regression;
  // the intended test must appear among the FAILING names, regardless of order.
  const pytest = {
    status: 1,
    timedOut: false,
    output: [
      "FAILED api/tests/test_x.py::test_other_control - AssertionError",
      "FAILED api/tests/test_x.py::test_intended - AssertionError",
      "2 failed in 0.30s",
    ].join("\n"),
  };
  assert.equal(judgeMutated("pytest", pytest, "test_intended").caught, true);

  const node = {
    status: 1,
    timedOut: false,
    output: [
      "\u2716 other control (2ms)",
      "\u2716 intended test (2ms)",
      "\u2139 tests 2",
      "\u2139 pass 0",
      "\u2139 fail 2",
    ].join("\n"),
  };
  assert.equal(judgeMutated("node", node, "intended test").caught, true);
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

/**
 * F-01: the intended test may print as a PASS line. Credit must come from the
 * runner's own failing-test name, so a different failure cannot borrow it. All
 * three runners print passing tests in their default output.
 */
test("a passing intended test does not credit another test's failure", () => {
  const node = {
    status: 1,
    timedOut: false,
    output: [
      "\u2714 intended test (1ms)",
      "\u2716 different test (2ms)",
      "\u2139 tests 2",
      "\u2139 pass 1",
      "\u2139 fail 1",
    ].join("\n"),
  };
  const nodeVerdict = judgeMutated("node", node, "intended test");
  assert.equal(nodeVerdict.caught, false);
  assert.match(nodeVerdict.reason, /different test failed/);

  const pytest = {
    status: 1,
    timedOut: false,
    output: [
      "PASSED api/tests/test_x.py::test_intended",
      "FAILED api/tests/test_x.py::test_different - AssertionError",
      "1 failed, 1 passed in 0.20s",
    ].join("\n"),
  };
  assert.equal(judgeMutated("pytest", pytest, "test_intended").caught, false);

  const vitest = {
    status: 1,
    timedOut: false,
    output: [
      " \u2713 tests/unit/x.test.ts > intended test",
      " FAIL  tests/unit/x.test.ts > different test",
      " Tests  1 failed | 1 passed (2)",
    ].join("\n"),
  };
  assert.equal(judgeMutated("vitest", vitest, "intended test").caught, false);
});

test("a null parsed failing name is not a caught mutation", () => {
  const run = {
    status: 1,
    timedOut: false,
    output: "\u2139 tests 2\n\u2139 pass 1\n\u2139 fail 1\nprocess exited with an error",
  };
  assert.equal(failingTestName("node", run.output), null);
  const verdict = judgeMutated("node", run, "intended test");
  assert.equal(verdict.caught, false);
  assert.match(verdict.reason, /named no failing test/);
});

test("the parsed failing name still credits a real catch for every runner", () => {
  const node = {
    status: 1,
    timedOut: false,
    output: "\u2714 another test\n\u2716 intended test (1ms)\n\u2139 fail 1",
  };
  assert.equal(judgeMutated("node", node, "intended test").caught, true);
  const pytest = {
    status: 1,
    timedOut: false,
    output: "FAILED api/tests/test_x.py::test_intended - AssertionError\n1 failed, 1 passed",
  };
  assert.equal(judgeMutated("pytest", pytest, "test_intended").caught, true);
  const vitest = {
    status: 1,
    timedOut: false,
    output: " FAIL  tests/unit/x.test.ts > intended test\n Tests  1 failed (1)",
  };
  assert.equal(judgeMutated("vitest", vitest, "intended test").caught, true);
});

test("a receipt observation does not set names_the_intended_test from a passing line", () => {
  const caseSpec = CASES.find((entry) => entry.id === "R48-digest-canonical");
  const run = {
    status: 1,
    timedOut: false,
    output: [
      "\u2714 the shipped digest is the same for a CRLF tree and an LF tree (1ms)",
      "\u2716 a different test entirely (2ms)",
      "\u2139 fail 1",
    ].join("\n"),
  };
  const verdict = judgeMutated("node", run, caseSpec.expect);
  assert.equal(verdict.caught, false);
  const entry = receiptEntry(caseSpec, { status: "NOT CAUGHT", detail: verdict.reason, run });
  assert.equal(entry.observed.failing_test, "a different test entirely");
  assert.equal(entry.observed.names_the_intended_test, false);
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
/**
 * D-18: a receipt entry is not the word "caught". It carries the policy the
 * mutation removes, the file and test target it edits, the intended test, the
 * expected failure and what the runner actually reported.
 */
test("a receipt entry records the policy, fixture, intended test and expected failure", () => {
  const caseSpec = CASES.find((entry) => entry.id === "R49-policy-version");
  const output = [
    "FAILED api/tests/test_decision_runs.py::test_the_policy_version_names_the_fingerprint_algorithm - AssertionError",
    "1 failed, 5 passed in 0.21s",
  ].join("\n");
  const entry = receiptEntry(caseSpec, {
    status: "caught",
    detail: "FAILED api/tests/test_decision_runs.py::test_the_policy_version_names_the_fingerprint_algorithm",
    run: { status: 1, timedOut: false, output },
    clean: "6 passed",
    restored: "6 passed",
  });
  assert.equal(entry.id, "R49-policy-version");
  assert.equal(entry.status, "caught");
  assert.equal(entry.policy, caseSpec.why);
  assert.deepEqual(entry.fixture, {
    mutation_file: "api/axiom/store.py",
    test_target: "api/tests/test_decision_runs.py",
  });
  assert.equal(entry.intended_test, INTENDED_FAILURE["R49-policy-version"]);
  assert.match(entry.expected_failure, /makes the named test fail/);
  assert.match(entry.expected_failure, /axiom-run-policy\/4|fingerprint algorithm/);
  assert.equal(entry.observed.names_the_intended_test, true);
  assert.equal(
    entry.observed.failing_test,
    "api/tests/test_decision_runs.py::test_the_policy_version_names_the_fingerprint_algorithm",
  );
  assert.equal(entry.observed.counts.failed, 1);
  assert.equal(entry.observed.counts.passed, 5);
  assert.equal(entry.observed.exit, 1);
  assert.equal(entry.observed.timed_out, false);
});

test("a receipt entry for a miss records the test that actually failed", () => {
  const caseSpec = CASES.find((entry) => entry.id === "R49-policy-version");
  const output = [
    "FAILED api/tests/test_decision_runs.py::test_a_retry_after_a_later_save_returns_the_recorded_run - AssertionError",
    "1 failed, 5 passed in 0.21s",
  ].join("\n");
  const run = { status: 1, timedOut: false, output };
  const verdict = judgeMutated("pytest", run, caseSpec.expect);
  assert.equal(verdict.caught, false);
  const entry = receiptEntry(caseSpec, { status: "NOT CAUGHT", detail: verdict.reason, run });
  assert.equal(entry.observed.names_the_intended_test, false);
  assert.equal(
    entry.observed.failing_test,
    "api/tests/test_decision_runs.py::test_a_retry_after_a_later_save_returns_the_recorded_run",
  );
  assert.match(entry.detail, /different test failed/);
});

test("every case can be written as a receipt entry with its own policy and fixture", () => {
  for (const caseSpec of CASES) {
    const entry = receiptEntry(caseSpec, { status: "caught" });
    assert.ok(entry.policy && entry.policy.length > 10, caseSpec.id + " has no policy sentence");
    assert.ok(entry.fixture.mutation_file, caseSpec.id + " names no mutation file");
    assert.ok(entry.fixture.test_target, caseSpec.id + " names no test target");
    assert.ok(entry.expected_failure.length > 10, caseSpec.id + " has no expected failure");
    assert.equal(entry.observed, null, caseSpec.id + " invented an observation");
    if (caseSpec.control) {
      assert.equal(entry.intended_test, null, caseSpec.id + " is a control with an intended test");
      assert.match(entry.expected_failure, /never caught/);
    } else {
      assert.equal(entry.intended_test, INTENDED_FAILURE[caseSpec.id], caseSpec.id);
    }
  }
});

test("the three runners' failing test names are parsed from their own output", () => {
  assert.equal(
    failingTestName("pytest", "FAILED api/tests/test_x.py::test_y - AssertionError\n1 failed, 2 passed"),
    "api/tests/test_x.py::test_y",
  );
  assert.equal(
    failingTestName("pytest", "_______________ test_alone _______________\n1 failed"),
    "test_alone",
  );
  assert.equal(
    failingTestName("vitest", " FAIL  tests/unit/x.test.ts > names the rule\n Tests  1 failed | 5 passed (6)"),
    "tests/unit/x.test.ts > names the rule",
  );
  assert.equal(failingTestName("node", "\u2716 the digest is the same (2ms)\n\u2139 fail 1"), "the digest is the same");
  assert.equal(failingTestName("node", "not ok 3 - the digest is the same"), "the digest is the same");
  assert.equal(failingTestName("pytest", "no tests ran in 0.01s"), null);
});


test("a receipt names the intended failing test even if a different failure appears first", () => {
  const spec = CASES.find((c) => c.id === "R49-policy-version");
  const output = "FAILED x.py::test_other\nFAILED x.py::" + spec.expect + "\n2 failed";
  const entry = receiptEntry(spec, { status: "caught", run: { status: 1, output } });
  assert.equal(entry.observed.failing_test, "x.py::" + spec.expect);
});

test("shard merge requires one clean input and actual intended failure evidence, not status text", () => {
  const dir = mkdtempSync(join(tmpdir(), "axiom-merge-check-"));
  try {
    const cases = CASES.map((spec) => {
      const item = receiptEntry(spec, { status: spec.control ? "NOT CAUGHT" : "caught" });
      // Synthetic self-test data only. No shard is used outside this temporary tree.
      return { ...item, clean: "1 passed", restored: spec.control ? null : "1 passed",
        observed: { failing_test: spec.expect ?? null, failure_line: spec.control ? "" : "1 failed",
          counts: { passed: spec.control ? 1 : 0, failed: spec.control ? 0 : 1 },
          names_the_intended_test: !spec.control, exit: spec.control ? 0 : 1, timed_out: false } };
    });
    const pristine = [cases.filter((_, i) => i % 2), cases.filter((_, i) => !(i % 2))]
      .map((entries) => ({ commit: "1".repeat(40), input_digest_sha256: "2".repeat(64),
        dirty: false, cases: entries }));
    function attempt(name, change) {
      const [a, b] = structuredClone(pristine);
      change(b, b.cases.find((c) => c.status === "caught"), b.cases[0]);
      const left = join(dir, "a.json"), right = join(dir, "b.json"), out = join(dir, name+".json");
      writeFileSync(left, JSON.stringify(a));
      writeFileSync(right, JSON.stringify(b));
      const result = spawnSync(process.execPath,
        [join(here, "merge-mutation-receipts.mjs"), "--out", out, left, right], { encoding: "utf8" });
      if (name === "consistent") {
        assert.equal(result.status, 0, result.stderr);
        const merged = JSON.parse(readFileSync(out, "utf8"));
        assert.equal(merged.caught, cases.filter((item) => item.status === "caught").length);
      } else {
        assert.equal(result.status, 1, name + " must be rejected");
        assert.equal(existsSync(out), false, name + " must not be published");
      }
    }
    attempt("consistent", () => {});
    attempt("mixedCommit", (b) => { b.commit = "3".repeat(40); });
    attempt("mixedInputs", (b) => { b.input_digest_sha256 = "4".repeat(64); });
    attempt("missingDigest", (b) => { delete b.input_digest_sha256; });
    attempt("dirty", (b) => { b.dirty = true; });
    attempt("missing", (b, c) => { delete c.observed; });
    attempt("unrelated", (b, c) => { c.observed.failing_test = "unrelated"; });
    attempt("noFailure", (b, c) => { c.observed.counts.failed = 0; });
    attempt("noRestore", (b, c) => { c.restored = null; });
    attempt("badControl", (b, c, control) => { control.observed.exit = 1; });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI writes the extended entry, not a bare status", () => {
  const directory = mkdtempSync(join(tmpdir(), "axiom-mutants-receipt-"));
  const receiptPath = join(directory, "receipt.json");
  try {
    execFileSync(
      process.execPath,
      [join(root, "infra", "ci", "mutants.mjs"), "--only", "CONTROL-no-op", "--json", receiptPath],
      { cwd: root, encoding: "utf8", stdio: "pipe" },
    );
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8"));
    assert.equal(receipt.real, 0);
    assert.equal(receipt.cases.length, 1);
    const entry = receipt.cases[0];
    assert.equal(entry.id, "CONTROL-no-op");
    assert.ok(entry.policy, "the receipt has no policy sentence");
    assert.equal(entry.fixture.mutation_file, "infra/ci/packs.mjs");
    assert.equal(entry.expected_failure, expectedFailureOf({ ...CASES[0], control: true }));
    // A no-op control is never credited. It normally reports NOT CAUGHT with a
    // passing baseline; a tree another worker is mid-edit can make the baseline
    // fail, which is recorded as BASELINE-FAILED and is still not a catch.
    assert.notEqual(entry.status, "caught");
    assert.ok(entry.observed, "the control recorded no observation");
    assert.equal(entry.observed.names_the_intended_test, false);
    assert.ok(entry.observed.counts, "the control recorded no counts");
    assert.ok(receipt.contract.per_case.includes("observed.failing_test"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
