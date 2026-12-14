#!/usr/bin/env node
/**
 * The machine-readable gate receipt (handbook section 2, "Release record repair").
 *
 * The console transcript alone cannot answer "which inputs produced these
 * numbers, and did anything actually fail?". This script reads the gate
 * transcript, records the committed code and the working-input digest, and
 * writes one small JSON file. It is part of the gate: a failed receipt fails the
 * release.
 *
 * The result is decided by evidence, in this order:
 *   1. the exit code the gate itself reports (--exit), which verify.sh passes
 *      through its EXIT trap even when a stage aborts;
 *   2. any failure count in the transcript ("N failed" from any suite);
 *   3. completeness: every count and latency line the receipt promises.
 * "CI OK" requires all three to be clean. A failure is still written to the
 * record, but never to the published path: it goes to <out>.failed.json so a
 * broken run can never be committed as a release.
 *
 * Usage: node infra/ci/receipt.mjs [--log <path>] [--elapsed <seconds>] [--out <path>]
 *                                  --exit <code> [--credentials-present a,b]
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

const logPath = resolve(root, argument("--log", "docs/v4/gate-latest.log"));
const outPath = resolve(root, argument("--out", "docs/v4/gate-receipt.json"));
const failedPath = `${outPath}.failed.json`;
const elapsed = Number(argument("--elapsed", "0"));
const exitArgument = argument("--exit", null);
const credentialsPresent = (argument("--credentials-present", "") || "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);

/** Every credential the gate clears. Recorded so "no hosted key" is evidence. */
const CREDENTIALS = [
  "AXIOM_LIVE_MODEL",
  "OPENCODE_API_KEY",
  "GEMINI_API_KEY",
  "AXIOM_PROVIDER",
  "AXIOM_PROVIDER_KEY",
  "AXIOM_PROVIDER_BASE_URL",
  "AXIOM_PROVIDER_MODEL",
];

/** The only path the receipt excludes from its own dirty check, and it says so. */
const SELF = "docs/v4/gate-receipt.json";

/**
 * The version dimensions a release record must name separately (handbook M0.1).
 *
 * The review found the same build described three ways at once: manifests at
 * 3.0.0, the API at 4.0.0 and the schema at 13 while `__init__.py` still said 1.
 * The receipt now records the release, schema and engine values and their
 * sources, and fails the run when the manifests disagree. Reading is injected so
 * the contract test can prove drift detection without touching the real files.
 */
export function versionDimensions(read) {
  const manifests = {
    "package.json": JSON.parse(read("package.json")).version ?? null,
    "web/package.json": JSON.parse(read("web/package.json")).version ?? null,
    "api/pyproject.toml":
      read("api/pyproject.toml").match(/^version = "([^"]+)"/m)?.[1] ?? null,
  };
  const release = manifests["package.json"];
  const schemaMatch = read("api/axiom/db.py").match(/^SCHEMA_VERSION = (\d+)$/m);
  const engineMatch = read("web/src/engine/simulate.mjs").match(/ENGINE_VERSION = '([^']+)'/);
  const schema = schemaMatch ? Number(schemaMatch[1]) : null;
  const engine = engineMatch ? engineMatch[1] : null;
  const reasons = [];
  const drifted = Object.entries(manifests)
    .filter(([, value]) => value !== release)
    .map(([path]) => path);
  if (drifted.length > 0) {
    reasons.push(
      `release identity drift: ${drifted.join(", ")} disagree with package.json (${release})`,
    );
  }
  if (schema === null) reasons.push("api/axiom/db.py does not declare SCHEMA_VERSION");
  if (engine === null) reasons.push("web/src/engine/simulate.mjs does not declare ENGINE_VERSION");
  return { release, manifests, schema, engine, consistent: reasons.length === 0, reasons };
}

/**
 * Paths that are the working input: everything the gate actually runs against.
 * Include the scripts run directly or imported by tests, and the two recorded
 * baselines consumed by the gate. Exclude narrative docs, generated outputs
 * (including the gate receipt itself), and vendored dependencies.
 */
const INPUT_ROOTS = [
  "web/src",
  "web/tests",
  "web/package.json",
  "web/index.html",
  "web/tsconfig.json",
  "web/vite.config.ts",
  "web/vite.replay.config.ts",
  "api/axiom",
  "api/tests",
  "api/pyproject.toml",
  "api/uv.lock",
  "tests/e2e",
  "fixtures",
  "infra",
  "scripts",
  "schema",
  "skills/axiom-intake",
  "docs/v4/perf-baseline.json",
  "docs/v4/restore-drill-ui.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "playwright.config.ts",
];

const SKIP = /(^|\/)(node_modules|dist|replay-dist|__pycache__|\.venv|test-results|\.e2e-data|attachments)(\/|$)/;

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

/** A git problem is a failure with a record, not a crash with none. */
function tryGit(args, fallback) {
  try {
    return { value: git(args), problem: null };
  } catch (error) {
    const detail = error instanceof Error ? (error.stderr?.toString().trim() || error.message) : String(error);
    return { value: fallback, problem: `git ${args.join(" ")} failed: ${detail.split("\n")[0]}` };
  }
}

/** A toolchain probe records "unavailable" instead of failing the receipt. */
function toolVersion(command, args, { shell = false } = {}) {
  try {
    return execFileSync(command, args, { cwd: root, encoding: "utf8", shell, stdio: ["ignore", "pipe", "ignore"] })
      .trim()
      .split(/\r?\n/)[0];
  } catch {
    return "unavailable";
  }
}

function trackedInputs() {
  const listed = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
    .split("\0")
    .filter(Boolean)
    .map((path) => path.split(sep).join("/"))
    .filter((path) => INPUT_ROOTS.some((prefix) => path === prefix || path.startsWith(prefix + "/")))
    .filter((path) => !SKIP.test(path));
  return [...new Set(listed)].sort();
}

/**
 * Every input file must be readable, or the digest would not describe the tree.
 *
 * Exported over an explicit root so the contract test runs THIS function over
 * two real trees. The previous test re-implemented the canonical hash beside the
 * script, which passed even when the shipped function folded raw bytes back in.
 */
export function digestFiles(rootDir, paths) {
  const digest = createHash("sha256");
  const missing = [];
  for (const path of paths) {
    const absolute = join(rootDir, path);
    let content;
    try {
      content = readFileSync(absolute);
    } catch {
      // A tracked path whose file is gone is a real condition (a delete staged
      // but not committed, a checkout mid-flight). Crashing the receipt left the
      // gate with no record at all; naming the file is the honest outcome.
      missing.push(path);
      continue;
    }
    // Hash the file's canonical text: CRLF is a checkout artifact, so a digest
    // taken on a Windows working tree could not be reproduced from the commit it
    // named. Normalising the line endings makes the digest identify the content.
    const normalised = content.toString("utf8").replace(/\r\n/g, "\n");
    // Canonical text only. A raw-byte digest made the record describe the checkout
    // (CRLF here, LF there) instead of the content, so one commit produced several
    // different values and nobody else could reproduce the published one.
    const fileDigest = createHash("sha256").update(normalised, "utf8").digest("hex");
    digest.update(`${path}\0${fileDigest}\n`);
  }
  if (missing.length > 0) {
    // Every missing path is named: a truncated list cannot be acted on.
    throw new DigestProblem(
      `${missing.length} tracked input(s) are not on disk: ${missing.join(", ")}. ` +
        "Commit or restore them, then re-run the gate.",
      missing,
    );
  }
  return digest.digest("hex");
}

function digestOf(paths) {
  return digestFiles(root, paths);
}

// The mutation sweep and release gate must identify the very same inputs.
export function workingInputDigest() {
  return digestOf(trackedInputs());
}

class DigestProblem extends Error {
  constructor(message, missing = []) {
    super(message);
    this.missing = missing;
  }
}

function firstMatch(log, pattern) {
  const match = log.match(pattern);
  return match ? match.slice(1) : null;
}

/**
 * The transcript of one stage, from its "== label ==" header to the next header.
 *
 * Every count used to be read from the first match anywhere in the log. That was
 * safe while the engine stage ran first, but the receipt's own self-test now runs
 * before it and prints "ℹ pass 8", so the receipt recorded 8 engine tests instead
 * of 18 — and its "ℹ fail 0" masked a later "ℹ fail 3". A stage-scoped read is the
 * only version that survives another stage being added.
 */
function stagesIn(log) {
  const lines = log.split(/\r?\n/);
  const stages = [];
  let current = null;
  for (const line of lines) {
    const header = line.trim().match(/^== (.+) ==$/);
    if (header) {
      current = { name: header[1], text: "" };
      stages.push(current);
    } else if (current) {
      current.text += line + "\n";
    }
  }
  return stages;
}

function stageOf(log, label) {
  // The first stage with that name, which is the one the gate runs once.
  const found = stagesIn(log).find((stage) => stage.name === label);
  return found ? found.text : "";
}

function numbers(match) {
  return match ? match.map((value) => Number(value)) : null;
}

/** Every "N failed" the transcript contains, attributed to the line it came from. */
function failuresIn(log) {
  const failures = [];
  for (const line of log.split(/\r?\n/)) {
    // The receipt's own diagnostics are not results; a self-test that prints a
    // failure must not be read back as one.
    if (line.trimStart().startsWith("gate receipt:")) continue;
    const match = line.match(/(\d+) failed/);
    if (match && Number(match[1]) > 0) failures.push({ count: Number(match[1]), line: line.trim() });
  }
  // Every stage is read from its own tail. Hard-coding the stage names was the
  // same mistake twice: adding a stage (the self-test) broke the engine count,
  // and a failing stage the list did not name passed as CI OK. The stage list is
  // derived from the transcript, so a new stage is covered the moment it appears.
  for (const stage of stagesIn(log)) {
    // Only Node's runner prints "ℹ ..." lines; other stages use pytest or
    // Playwright summaries and are judged by their own failure counts.
    const nodeStyle = /^ℹ (tests|pass|fail) \d+$/m.test(stage.text);
    if (!nodeStyle) continue;
    const failed = firstMatch(stage.text, /^ℹ fail (\d+)$/m);
    if (failed && Number(failed[0]) > 0) {
      failures.push({ count: Number(failed[0]), line: `${stage.name}: ${failed[0]} failed` });
      continue;
    }
    // A Node stage that printed no summary at all means the runner crashed
    // before it could report, which is not a pass.
    if (!/^ℹ tests \d+$/m.test(stage.text) || !/^ℹ pass \d+$/m.test(stage.text)) {
      failures.push({ count: 1, line: `${stage.name}: the test runner printed no complete summary` });
    }
  }
  return failures;
}

/**
 * Terminal colour codes split the summary lines the counts are read from
 * ("Tests  487 passed" arrives with SGR codes between the words), so a gate that
 * passed in a colour-capable shell published no receipt. They are removed first.
 */
export function withoutAnsi(text) {
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

function main() {
  const log = withoutAnsi(readFileSync(logPath, "utf8"));
  const exitCode = exitArgument === null ? null : Number(exitArgument);
  const gitProblems = [];
  const statusResult = tryGit(["status", "--porcelain"], "");
  if (statusResult.problem) gitProblems.push(statusResult.problem);
  const changed = (statusResult.value ? statusResult.value.split("\n").filter(Boolean) : []).filter(
    (line) => !line.includes(SELF),
  );
  let inputs = [];
  try {
    inputs = trackedInputs();
  } catch (error) {
    // Without the file list the digest describes nothing, so it cannot certify
    // the tree. The record still names why.
    gitProblems.push(
      `git ls-files failed: ${error instanceof Error ? String(error.stderr ?? error.message).split("\n")[0] : String(error)}`,
    );
  }
  // A test hook: a path that certainly is not there, so the failure path has a
  // contract test instead of only being reachable by accident.
  const probeMissing = argument("--probe-missing", null);
  if (probeMissing) inputs.push(probeMissing);
  let digest;
  let digestProblem = null;
  let missingInputs = [];
  try {
    digest = gitProblems.length > 0 ? "unavailable" : digestOf(inputs);
  } catch (error) {
    if (!(error instanceof DigestProblem)) throw error;
    // Still write a record, so a broken tree leaves evidence instead of a crash.
    digestProblem = error.message;
    missingInputs = error.missing;
    digest = "unavailable";
  }

  let versions;
  try {
    versions = versionDimensions((relative) => readFileSync(join(root, relative), "utf8"));
  } catch (error) {
    versions = {
      release: null,
      manifests: {},
      schema: null,
      engine: null,
      consistent: false,
      reasons: [
        `the version dimensions could not be read: ${error instanceof Error ? error.message : String(error)}`,
      ],
    };
  }

  // Each count is read from the stage that prints it, never from the log at
  // large: the receipt self-test runs first and would otherwise answer for the
  // engine, and its own "fail 0" masked a later engine failure.
  const engineStage = stageOf(log, "engine (Node, reference kit)");
  const pythonStage = stageOf(log, "python (storage, grounding, routes)");
  const unitStage = stageOf(log, "web unit");
  const browserStage = stageOf(log, "browser journeys and print proof");
  const engine = firstMatch(engineStage, /^ℹ pass (\d+)$/m);
  const python = firstMatch(
    pythonStage,
    /(?<!failed, )(\d+) passed(?:, \d+ warnings?)?(?:, (\d+) subtests? passed)?/,
  );
  const subtests = pythonStage.match(/(\d+) subtests? passed/);
  const unit = firstMatch(unitStage, /Tests\s+(\d+) passed \(\d+\)/);
  const journeys = firstMatch(browserStage, /^\s+(\d+) passed \(/m);
  const visible = numbers(
    firstMatch(log, /40-node visible input-to-result: p50 ([\d.]+) ms, p95 ([\d.]+) ms, n=(\d+)/),
  );
  const dom = numbers(firstMatch(log, /DOM commit p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms/));
  const paint = numbers(
    firstMatch(
      log,
      /first painted frame p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms, overruns (\d+)/,
    ),
  );
  const drag = numbers(
    firstMatch(
      log,
      /continuous drag — (\d+) input events, painted p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms; worst frame gap ([\d.]+) ms/,
    ),
  );
  const hardware = firstMatch(log, /hardware: (.+?) · (\d+) cores · (\S+) · dpr ([\d.]+)/);
  // Vite groups thousands with commas once the bundle passes 1,000 kB.
  const bundle = firstMatch(log, /dist\/assets\/index-[\w-]+\.js\s+([\d,.]+) kB │ gzip:\s+([\d,.]+) kB/);
  const failures = failuresIn(log);

  // Every count, identity line and latency line the receipt promises must be in
  // the transcript. Hardware and bundle were optional, so a record could publish
  // CI OK while naming neither the browser nor the build it measured.
  const complete =
    Boolean(engine) &&
    Boolean(python) &&
    Boolean(subtests) &&
    Boolean(unit) &&
    Boolean(journeys) &&
    Boolean(visible) &&
    Boolean(dom) &&
    Boolean(paint) &&
    Boolean(drag) &&
    Boolean(hardware) &&
    Boolean(bundle);

  // The result is decided by evidence, never by the presence of counts alone.
  let result;
  const reasons = [];
  if (exitCode === null) {
    result = "UNVERIFIED";
    reasons.push("the gate did not report an exit code; a hand run cannot publish a release record");
  } else if (exitCode !== 0) {
    result = "FAILED";
    reasons.push(`the gate exited ${exitCode}`);
  }
  if (failures.length > 0) {
    result = "FAILED";
    reasons.push(...failures.map((failure) => `${failure.count} failed: ${failure.line}`));
  }
  if (digestProblem) {
    // The tree cannot be identified, so the record cannot certify it.
    result = "FAILED";
    reasons.push(digestProblem);
  }
  if (gitProblems.length > 0) {
    // A repository the script cannot read cannot identify a commit or a tree.
    result = "FAILED";
    reasons.push(...gitProblems);
  }
  if (!versions.consistent) {
    // A record that names three different releases does not identify a build.
    result = "FAILED";
    reasons.push(...versions.reasons);
  }
  if (result === undefined) {
    result = complete ? "CI OK" : "INCOMPLETE";
    if (!complete) reasons.push("the transcript is missing one of the counts the receipt records");
  }

  const receipt = {
    receipt_version: 2,
    generated_at: new Date().toISOString(),
    command: "bash infra/ci/verify.sh",
    result,
    reasons,
    gate: { exit_code: exitCode, log: relative(root, logPath).split(sep).join("/") },
    elapsed_seconds: elapsed,
    versions,
    // Handbook M0.1: the toolchain is recorded alongside the input digest.
    toolchain: {
      node: process.version,
      // corepack is a .cmd shim on Windows, so it needs a shell; python is a real
      // executable addressed by an absolute path, so it must not go through cmd.
      pnpm:
        process.platform === "win32"
          ? toolVersion("corepack pnpm --version", [], { shell: true })
          : toolVersion("corepack", ["pnpm", "--version"]),
      python: toolVersion(
        join(root, "api", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"),
        ["--version"],
      ),
    },
    code: {
      branch: tryGit(["rev-parse", "--abbrev-ref", "HEAD"], "unavailable").value,
      commit: tryGit(["rev-parse", "HEAD"], "unavailable").value,
      dirty: changed.length > 0,
      changed_files: changed.length,
      dirty_basis: "git status --porcelain, excluding the receipt this script writes",
      self_excluded: [SELF],
    },
    credentials: {
      // Recorded, not merely unset: the gate clears these before any stage runs.
      present: Object.fromEntries(CREDENTIALS.map((name) => [name, credentialsPresent.includes(name)])),
      cleared: CREDENTIALS,
      note: "Absent means the gate cleared it before the first stage; a present key would mean a hosted call was possible.",
    },
    inputs: {
      digest_sha256: digest,
      missing: missingInputs,
      file_count: inputs.length,
      scope: INPUT_ROOTS,
      note: "Sorted path + canonical-content digest (line endings normalised to LF) over the tracked and untracked working input, excluding generated and vendored files. Normalising is what lets a fresh clone recompute it.",
    },
    tests: {
      engine: engine ? Number(engine[0]) : null,
      python: python ? Number(python[0]) : null,
      python_subtests: subtests ? Number(subtests[1]) : null,
      web_unit: unit ? Number(unit[0]) : null,
      browser_journeys: journeys ? Number(journeys[0]) : null,
      failed: failures.reduce((total, failure) => total + failure.count, 0),
    },
    // Never fabricate an identity: an absent line records null and the run is
    // INCOMPLETE, so a record cannot claim a build or browser it did not see.
    build: bundle
      ? {
        tool: "vite",
        bundle_kb: Number(String(bundle[0]).replace(/,/g, "")),
        bundle_gzip_kb: Number(String(bundle[1]).replace(/,/g, "")),
      }
      : null,
    browser: hardware
      ? {
          engine: "chromium",
          user_agent: hardware[0],
          cores: Number(hardware[1]),
          viewport: hardware[2],
          device_pixel_ratio: Number(hardware[3]),
        }
      : null,
    latency: {
      marked_edits: visible ? { n: visible[2], p50_ms: visible[0], p95_ms: visible[1] } : null,
      traced_edits_compare_open: dom
        ? {
            dom_commit: { p50_ms: dom[0], p95_ms: dom[1], max_ms: dom[2] },
            first_painted_frame: paint
              ? { p50_ms: paint[0], p95_ms: paint[1], max_ms: paint[2], overruns: paint[3] }
              : null,
          }
        : null,
      continuous_drag: drag
        ? {
            input_events: drag[0],
            painted: { p50_ms: drag[1], p95_ms: drag[2], max_ms: drag[3] },
            worst_frame_gap_ms: drag[4],
          }
        : null,
    },
    omissions: [
      "The public UCI workbook is not in this repository; fixtures/imports reproduces the 536365 basket shape and its export is checked elsewhere.",
      "No hosted model is exercised in the gate; the fixture adapter and the offline provider are what it measures. Earlier operator-reported live smokes are dated records in docs/v4/LIVE-PROVIDER.md, not gate evidence.",
      "M7.1 assessments (schema 21) and the M8.3 restore/rollback drill are exercised by this gate. The field studies (M7.2/M7.3) and operator/buyer evidence (M8.1/M8.2) need real participants and are not measurable by this gate.",
      "Field trials append typed observations (schema 19); an independent review and a superseding corrected version are modeled and tested. A live trial's outcome remains an operator self-report until a separate receipt exists.",
      "A live trial's recorded outcome is an operator self-report until a separate receipt and review exist (handbook PROOF-2).",
    ],
  };

  mkdirSync(dirname(outPath), { recursive: true });
  // Temp + rename, so a half-written receipt can never be read or committed.
  const target = result === "CI OK" ? outPath : failedPath;
  const temporary = `${target}.tmp`;
  writeFileSync(temporary, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  renameSync(temporary, target);
  if (result !== "CI OK") {
    // A failed run must never leave a publishable receipt behind.
    rmSync(outPath, { force: true });
    console.error(`gate receipt: ${receipt.result} — ${reasons.join("; ") || "see the transcript"}`);
    console.error(`gate receipt: failure written to ${relative(root, target)}`);
    process.exit(1);
  }
  console.log(
    `gate receipt: ${relative(root, outPath)} · ${receipt.code.commit.slice(0, 12)} · dirty=${receipt.code.dirty} · ${receipt.inputs.file_count} inputs · digest ${digest.slice(0, 16)}…`,
  );
}

if (process.argv[1] && process.argv[1].endsWith("receipt.mjs")) main();
