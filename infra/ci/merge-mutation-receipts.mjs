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
import { CASES } from "./mutants.mjs";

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
for (const input of inputs) {
  const receipt = JSON.parse(readFileSync(resolve(process.cwd(), input), "utf8"));
  commit = commit ?? receipt.commit ?? null;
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
