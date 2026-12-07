#!/usr/bin/env node
/**
 * The machine-readable gate receipt (handbook section 2, "Release record repair").
 *
 * The console transcript alone cannot answer "which inputs produced these
 * numbers?". This script reads the gate transcript, records the committed code
 * and the working-input digest, and writes one small JSON file. It is part of
 * the gate: a failed receipt fails the release.
 *
 * Usage: node infra/ci/receipt.mjs [--log <path>] [--elapsed <seconds>] [--out <path>]
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const logPath = resolve(root, argument("--log", "docs/v4/gate-latest.log"));
const outPath = resolve(root, argument("--out", "docs/v4/gate-receipt.json"));
const elapsed = Number(argument("--elapsed", "0"));

/**
 * Paths that are the working input: everything the gate actually runs against.
 * Documentation is deliberately excluded, so writing up a result cannot change
 * the digest of the tree that produced it. Anything generated or vendored is
 * excluded too.
 */
const INPUT_ROOTS = [
  "web/src",
  "web/tests",
  "web/package.json",
  "web/tsconfig.json",
  "web/vite.config.ts",
  "api/axiom",
  "api/tests",
  "api/pyproject.toml",
  "tests/e2e",
  "fixtures",
  "infra",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "playwright.config.ts",
];

const SKIP = /(^|\/)(node_modules|dist|__pycache__|\.venv|test-results|\.e2e-data|attachments)(\/|$)/;

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function trackedInputs() {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(Boolean)
    .map((path) => path.split(sep).join("/"))
    .filter((path) => INPUT_ROOTS.some((prefix) => path === prefix || path.startsWith(prefix + "/")))
    .filter((path) => !SKIP.test(path));
  return [...new Set(listed)].sort();
}

function digestOf(paths) {
  const digest = createHash("sha256");
  for (const path of paths) {
    const absolute = join(root, path);
    const fileDigest = createHash("sha256").update(readFileSync(absolute)).digest("hex");
    digest.update(`${path}\0${fileDigest}\n`);
  }
  return digest.digest("hex");
}

function firstMatch(log, pattern) {
  const match = log.match(pattern);
  return match ? match.slice(1) : null;
}

function numbers(match) {
  return match ? match.map((value) => Number(value)) : null;
}

function main() {
  const log = readFileSync(logPath, "utf8");
  const status = git(["status", "--porcelain"]);
  // The receipt is written by this script, so it is always about to change. It
  // is not an input to the gate and is excluded from its own dirty check;
  // everything else must be committed for dirty to be false.
  const changed = (status ? status.split("\n").filter(Boolean) : []).filter(
    (line) => !line.includes("docs/v4/gate-receipt.json"),
  );
  const inputs = trackedInputs();
  const digest = digestOf(inputs);

  const engine = firstMatch(log, /^\u2139 pass (\d+)$/m);
  const python = firstMatch(log, /(\d+) passed(?:, \d+ warnings?)?(?:, (\d+) subtests? passed)?/);
  const subtests = log.match(/(\d+) subtests? passed/);
  const unit = firstMatch(log, /Tests\s+(\d+) passed \(\d+\)/);
  const journeys = firstMatch(log, /^\s+(\d+) passed \(/m);
  const visible = numbers(firstMatch(log, /40-node visible input-to-result: p50 ([\d.]+) ms, p95 ([\d.]+) ms, n=(\d+)/));
  const dom = numbers(firstMatch(log, /DOM commit p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms/));
  const paint = numbers(firstMatch(log, /first painted frame p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms, overruns (\d+)/));
  const drag = numbers(firstMatch(log, /continuous drag — (\d+) input events, painted p50 ([\d.]+) ms, p95 ([\d.]+) ms, max ([\d.]+) ms; worst frame gap ([\d.]+) ms/));
  const hardware = firstMatch(log, /hardware: (.+?) · (\d+) cores · (\S+) · dpr ([\d.]+)/);
  const bundle = firstMatch(log, /dist\/assets\/index-[\w-]+\.js\s+([\d.]+) kB │ gzip:\s+([\d.]+) kB/);
  // The script only runs after every stage succeeded (`run` in verify.sh aborts
  // on a non-zero exit), so "complete" means the receipt could read every count
  // it promises. A transcript missing one means the gate is not publishable.
  const complete =
    Boolean(engine) &&
    Boolean(python) &&
    Boolean(unit) &&
    Boolean(journeys) &&
    Boolean(visible) &&
    Boolean(dom) &&
    Boolean(paint) &&
    Boolean(drag);

  const receipt = {
    receipt_version: 1,
    generated_at: new Date().toISOString(),
    command: "bash infra/ci/verify.sh",
    result: complete ? "CI OK" : "INCOMPLETE",
    elapsed_seconds: elapsed,
    code: {
      branch: git(["rev-parse", "--abbrev-ref", "HEAD"]),
      commit: git(["rev-parse", "HEAD"]),
      dirty: changed.length > 0,
      changed_files: changed.length,
    },
    inputs: {
      digest_sha256: digest,
      file_count: inputs.length,
      scope: INPUT_ROOTS,
      note: "Sorted path + content digest over the tracked and untracked working input, excluding generated and vendored files.",
    },
    tests: {
      engine: engine ? Number(engine[0]) : null,
      python: python ? Number(python[0]) : null,
      python_subtests: subtests ? Number(subtests[1]) : null,
      web_unit: unit ? Number(unit[0]) : null,
      browser_journeys: journeys ? Number(journeys[0]) : null,
    },
    build: bundle
      ? { tool: "vite", bundle_kb: Number(bundle[0]), bundle_gzip_kb: Number(bundle[1]) }
      : { tool: "vite" },
    browser: hardware
      ? {
          engine: "chromium",
          user_agent: hardware[0],
          cores: Number(hardware[1]),
          viewport: hardware[2],
          device_pixel_ratio: Number(hardware[3]),
        }
      : { engine: "chromium" },
    latency: {
      marked_edits: visible
        ? { n: visible[2], p50_ms: visible[0], p95_ms: visible[1] }
        : null,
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
      "No hosted model is exercised in the gate. A live OpenCode Go smoke (deepseek-v4.1-flash, reasoning_effort=max) was measured separately on 2026-12-07 for all five actions; the ledger settles the gateway's reported list_cost when present and keeps the reservation otherwise, so no hosted spending guarantee is published.",
      "M9 and T20-T21 need a real posting and a human answer; they are not measurable by this gate.",
      "Field trials keep one current observation and a verdict; an observation history is not modeled.",
      "The barely-reachable L4 requirements in handbook section 8 (delayed return, 4/5 explanation rubric, downstream commercial outcomes) remain human-gated.",
    ],
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
  if (!complete) {
    console.error(
      "gate receipt: the transcript is missing one of the counts it records " +
        "(engine, python, web unit, journeys, or the latency lines)",
    );
    process.exit(1);
  }
  console.log(
    `gate receipt: ${relative(root, outPath)} · ${receipt.code.commit.slice(0, 12)} · dirty=${receipt.code.dirty} · ${receipt.inputs.file_count} inputs · digest ${digest.slice(0, 16)}…`,
  );
}

main();
