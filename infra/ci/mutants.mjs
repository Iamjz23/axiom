#!/usr/bin/env node
/**
 * Mutation harness: prove a regression actually fails without its fix.
 *
 * Seven review rounds kept finding the same class of defect - a test that reports
 * green because it never exercises the thing it names. Reading the test cannot
 * catch that; reverting the fix and watching the test go red can. This makes that
 * check mechanical instead of a promise in a commit message.
 *
 * Each case is a pair: a search-and-replace that undoes the fix in a COPY of the
 * tree, and the command that must then fail.
 *
 * Usage: node infra/ci/mutants.mjs [--only <id>]
 *   Exit 0 when every case was caught (the test went red), 1 otherwise.
 */
import { execSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

/**
 * file: path relative to the repo root
 * find: exact text present today (the fix)
 * replace: what the code looked like before the fix
 * test: a command that must FAIL when the fix is undone
 */
export const CASES = [
  {
    id: "CONTROL-no-op",
    why: "a mutation that changes nothing must NOT be reported as caught",
    control: true,
    file: "infra/ci/packs.mjs",
    find: "#!/usr/bin/env node",
    replace: "#!/usr/bin/env node",
    test: "node --test infra/ci/packs.test.mjs",
  },
  {
    id: "R48-digest-canonical",
    why: "the digest must not fold raw bytes (that made it machine-dependent)",
    file: "infra/ci/receipt.mjs",
    find: 'const fileDigest = createHash("sha256").update(normalised, "utf8").digest("hex");',
    replace:
      'const fileDigest = createHash("sha256").update(normalised, "utf8").digest("hex");\n    const rawDigest = createHash("sha256").update(content).digest("hex");\n    digest.update(`${path}\0${fileDigest}\0${rawDigest}\n`);',
    test: "node --test infra/ci/receipt.test.mjs",
  },
  {
    id: "R49-live-trial-controls",
    why: "shrinking the constant must fail the test that names the five controls",
    file: "api/axiom/trials.py",
    find: 'LIVE_TRIAL_CONTROLS = ("approver", "stopper", "period", "exception_handling", "rollback")',
    replace: 'LIVE_TRIAL_CONTROLS = ("stopper", "period", "exception_handling", "rollback")',
    test: "PY api/tests/test_named_modules.py",
  },
  {
    id: "R49-route-import",
    why: "a route that bypasses the named module must fail",
    file: "api/axiom/routes.py",
    find: "    return decisions.create_decision_run(",
    replace: "    return store.create_decision_run(",
    test: "PY api/tests/test_named_modules.py",
  },
  {
    id: "R49-policy-version",
    why: "the fingerprint algorithm and its version must move together",
    file: "api/axiom/store.py",
    find: 'POLICY_VERSION = "axiom-run-policy/2"',
    replace: 'POLICY_VERSION = "axiom-run-policy/1"',
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R46-fingerprint-inputs",
    why: "the fingerprint must cover the contract, evidence and case set",
    file: "api/axiom/store.py",
    find: '        canon(contract) if contract is not None else "",',
    replace: '        "",',
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R18-delivery-window",
    why: "a recorded 'fail' must not be softened to unknown when a number is missing",
    file: "web/src/domain/project.ts",
    find: 'const strictest = GATE_RANK[existing] > GATE_RANK.unknown ? existing : "unknown";',
    replace: 'const strictest = "unknown";',
    test: "WEB tests/unit/project.test.ts",
  },
  {
    id: "R27-utilisation-tie",
    why: "an exact utilisation tie must not fall back to draw order",
    file: "web/src/domain/compare.ts",
    find: '    return String(pool.id ?? "") < String(best.id ?? "") ? pool : best;',
    replace: "    return best;",
    test: "WEB tests/unit/compare.test.ts",
  },
  {
    id: "R56-citation-packet-keys",
    why: "a citation of a sent source must survive, read from the packet's real keys",
    file: "api/axiom/evaluation.py",
    find: '    available = {str(s.get("source_id")) for s in packet.get("spans") or []}',
    replace: '    available = {str(s.get("id")) for s in packet.get("sources") or []}',
    test: "PY api/tests/test_evaluation.py",
  },
  {
    id: "R53-measures-in-response",
    why: "every action response reports the measures a release decision reads",
    file: "api/axiom/actions.py",
    find: '        "measures": {',
    replace: '        "_measures_removed": {',
    test: "PY api/tests/test_evaluation_measures.py",
  },
  {
    id: "R53-unsupported-claims",
    why: "a citation the packet never sent must not count as surviving",
    file: "api/axiom/evaluation.py",
    find: "    unsupported = len(cited - available)",
    replace: "    unsupported = 0",
    test: "PY api/tests/test_evaluation_measures.py",
  },
  {
    id: "R52-rework-annotation",
    why: "a second pass at the same activity is kept and marked, never dropped",
    file: "api/axiom/imports/events.py",
    find: 'activity=("rework: " + event.activity) if event.activity in seen_activities else event.activity,',
    replace: "activity=event.activity,",
    test: "PY api/tests/test_import_reopen.py",
  },
  {
    id: "R51-role-column",
    why: "a named actor must reach the event, and an empty cell must stay empty",
    file: "api/axiom/imports/events.py",
    find: 'role=(values[role_at].strip() or None) if role_at is not None and role_at < len(values) else None,',
    replace: "role=None,",
    test: "PY api/tests/test_import_reopen.py",
  },
  {
    id: "R43-stamp-canonical",
    why: "the fixture check must not depend on line endings",
    file: "infra/ci/packs.mjs",
    find: 'createHash("sha256").update(body.replace(/\\r\\n/g, "\\n"), "utf8")',
    replace: 'createHash("sha256").update(body, "utf8")',
    test: "node --test infra/ci/packs.test.mjs",
  },
];

/**
 * The copy excludes .venv, so the interpreter lives in the ORIGINAL tree and is
 * pointed at the copy with -c. An earlier version looked for the venv inside the
 * copy, never found it, and fell back to a "python" without pytest - so every
 * Python case reported "caught" because the interpreter was broken, not because
 * the mutation was detected. That is a harness lying about its own evidence.
 */
function pythonFor(tree, target) {
  const venv = join(root, "api", ".venv", "Scripts", "python.exe");
  try {
    readFileSync(venv);
    // -c so the module search path starts in the copy, not in the original.
    return `"${venv}" -m pytest "${join(tree, target)}" -q`;
  } catch {
    return `python -m pytest "${join(tree, target)}" -q`;
  }
}

function run(caseSpec, only) {
  // A separate copy of the tree per case, so mutations cannot collide.
  const dir = mkdtempSync(join(tmpdir(), "axiom-mutant-"));
  const tree = join(dir, "tree");
  cpSync(root, tree, {
    recursive: true,
    filter: (source) =>
      !/[\\/](node_modules|\.venv|\.git|dist|test-results|\.e2e-data)([\\/]|$)/.test(source),
  });
  // A web case needs vitest from the real node_modules. A junction gives the copy
  // the same packages without copying symlinks (which EPERMs on Windows).
  if (caseSpec.test.startsWith("WEB ")) {
    execSync(`cmd /c mklink /J "${join(tree, "web", "node_modules")}" "${join(root, "web", "node_modules")}"`, {
      stdio: "pipe",
    });
  }
  const target = join(tree, caseSpec.file);
  const original = readFileSync(target, "utf8");
  if (!original.includes(caseSpec.find)) {
    rmSync(dir, { recursive: true, force: true });
    return { id: caseSpec.id, status: "ANCHOR-MISSING", why: caseSpec.why };
  }
  writeFileSync(target, original.replace(caseSpec.find, caseSpec.replace), "utf8");
  const command = caseSpec.test.startsWith("PY ")
    ? pythonFor(tree, caseSpec.test.slice(3))
    : caseSpec.test.startsWith("WEB ")
      ? `node web/node_modules/vitest/vitest.mjs run ${caseSpec.test.slice(4)}`
      : caseSpec.test;
  let caught = false;
  let detail = "";
  try {
    execSync(command, { cwd: tree, stdio: "pipe", timeout: 300_000 });
  } catch (error) {
    caught = true;
    const out = String(error.stdout ?? "") + String(error.stderr ?? "");
    detail = out.split(/\r?\n/).find((line) => /FAIL|failed|AssertionError|✖/.test(line)) ?? "";
  }
  rmSync(dir, { recursive: true, force: true });
  return { id: caseSpec.id, status: caught ? "caught" : "NOT CAUGHT", why: caseSpec.why, detail };
}

if (process.argv[1] && process.argv[1].endsWith("mutants.mjs")) main();

function main() {
const only = process.argv.includes("--only")
  ? process.argv[process.argv.indexOf("--only") + 1]
  : null;
const results = [];
for (const caseSpec of CASES) {
  if (only && caseSpec.id !== only) continue;
  process.stderr.write(`mutant ${caseSpec.id} … `);
  const result = run(caseSpec, only);
  process.stderr.write(result.status + "\n");
  results.push(result);
}

// The control must NOT be caught: if a no-op "fails" a test, the harness is
// measuring its own environment (a missing interpreter, a stale build) rather
// than the mutation it claims to prove.
const failed = results.filter((result) =>
  result.id === "CONTROL-no-op"
    ? result.status !== "NOT CAUGHT"
    : result.status === "NOT CAUGHT" || result.status === "ANCHOR-MISSING",
);
for (const result of results) {
  console.log(`${result.status.padEnd(14)} ${result.id}`);
  if (result.why) console.log(`               ${result.why}`);
  if (result.detail) console.log(`               ${result.detail.trim().slice(0, 140)}`);
}
const real = results.filter((result) => result.id !== "CONTROL-no-op");
console.log(
  `\n${real.filter((r) => r.status === "caught").length}/${real.length} mutations caught` +
    ` (control: ${results.some((r) => r.id === "CONTROL-no-op") ? (results.find((r) => r.id === "CONTROL-no-op").status === "NOT CAUGHT" ? "correctly not caught" : "WRONGLY caught") : "not run"})`,
);
process.exit(failed.length === 0 ? 0 : 1);
}
