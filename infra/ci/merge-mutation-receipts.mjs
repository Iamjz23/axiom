#!/usr/bin/env node
/**
 * Merge sharded mutation receipts into one authority.
 *
 * A full sweep copies the tree per case, so it is split into shards that run as
 * separate processes. Each shard writes its own receipt; this script refuses to
 * publish unless every case in CASES appears exactly once, then recomputes the
 * caught count from the merged cases (never by summing shard claims).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CASES, fixtureOf, expectedFailureOf } from "./mutants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");
const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
if (outIndex < 0 || !args[outIndex + 1]) {
  console.error("usage: node infra/ci/merge-mutation-receipts.mjs --out <file> <shard.json>...");
  process.exit(2);
}
const out = resolve(process.cwd(), args[outIndex + 1]);
const inputs = args.filter((_, index) => index !== outIndex && index !== outIndex + 1);

const byId = new Map();
let commit = null;
let digest = null;
for (const input of inputs) {
  const receipt = JSON.parse(readFileSync(resolve(process.cwd(), input), "utf8"));
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(receipt.commit ?? "") ||
      !/^[a-f0-9]{64}$/.test(receipt.input_digest_sha256 ?? "") ||
      receipt.dirty !== false || !Array.isArray(receipt.cases) || !receipt.cases.length ||
      (commit !== null && (receipt.commit !== commit || receipt.input_digest_sha256 !== digest))) {
    console.error("mutation shards must share one clean commit and working-input digest");
    process.exit(1);
  }
  commit = receipt.commit;
  digest = receipt.input_digest_sha256;
  for (const entry of receipt.cases ?? []) {
    if (byId.has(entry.id)) {
      console.error("duplicate case in shards: " + entry.id);
      process.exit(1);
    }
    byId.set(entry.id, entry);
  }
}

const expected = new Set(CASES.map((caseSpec) => caseSpec.id));
for (const id of expected) {
  if (!byId.has(id)) {
    console.error("missing case from every shard: " + id);
    process.exit(1);
  }
}
for (const id of byId.keys()) {
  if (!expected.has(id)) {
    console.error("unknown case in a shard: " + id);
    process.exit(1);
  }
}

// The summary flag is not evidence. Verify the contract and the runner's own
// observation, including positive clean/restore checks and real passing controls.
for (const spec of CASES) {
  const entry = byId.get(spec.id);
  const run = entry.observed;
  const fixture = fixtureOf(spec);
  const passed = (line) => typeof line === "string" && /^[1-9]\d* passed$/.test(line);
  const sameCase = entry.policy === spec.why &&
    entry.fixture?.mutation_file === fixture.mutation_file &&
    entry.fixture?.test_target === fixture.test_target &&
    entry.intended_test === (spec.expect ?? null) &&
    entry.expected_failure === expectedFailureOf(spec);
  const valid = sameCase && passed(entry.clean) && run?.timed_out === false &&
    Number.isInteger(run.counts?.failed) && Number.isInteger(run.counts?.passed) &&
    run.counts.passed >= 0 && (run.counts.errors ?? 0) === 0 &&
    (spec.control
      ? entry.status === "NOT CAUGHT" && run.exit === 0 && run.counts.failed === 0 &&
        run.counts.passed > 0 && run.names_the_intended_test === false && run.failing_test === null
      : entry.status === "caught" && passed(entry.restored) &&
        Number.isInteger(run.exit) && run.exit > 0 && run.counts.failed > 0 &&
        run.names_the_intended_test === true && typeof run.failing_test === "string" &&
        spec.expect && run.failing_test.includes(spec.expect));
  if (!valid) {
    console.error("unsupported mutation evidence for " + spec.id);
    process.exit(1);
  }
}

const cases = CASES.map((caseSpec) => byId.get(caseSpec.id));
const controls = cases.filter((entry) => entry.id.startsWith("CONTROL-"));
const real = cases.filter((entry) => !entry.id.startsWith("CONTROL-"));
const caught = real.filter((entry) => entry.status === "caught").length;
const failures = real.filter((entry) => entry.status !== "caught");
for (const control of controls) {
  if (control.status !== "NOT CAUGHT") failures.push(control);
}

const merged = {
  generated_at: new Date().toISOString(),
  commit,
  input_digest_sha256: digest,
  dirty: false,
  caught,
  real: real.length,
  shards: inputs.length,
  contract: {
    per_case: [
      "policy",
      "fixture.mutation_file",
      "fixture.test_target",
      "intended_test",
      "expected_failure",
      "observed.failing_test",
      "observed.failure_line",
      "observed.counts",
      "observed.names_the_intended_test",
    ],
    credit: "a real case is caught only when the mutated run reports the intended failing test",
  },
  controls: controls.map((control) => ({ id: control.id, status: control.status })),
  cases,
};
writeFileSync(out, JSON.stringify(merged, null, 2) + "\n", "utf8");
console.log(caught + "/" + real.length + " mutations caught across " + inputs.length + " shard(s)");
console.log("failures: " + (failures.length === 0 ? "none" : failures.map((entry) => entry.id + " " + entry.status).join(", ")));
process.exit(failures.length === 0 ? 0 : 1);
