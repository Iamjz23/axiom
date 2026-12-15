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
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { REPLAY_OUTPUT_KEYS, REPLAY_RUNNER_VERSION, evaluateRun } from "../../web/replay-dist/replay.mjs";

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

// --- W2a: version dispatch -------------------------------------------------------

const card = (id, family, data = {}) => ({
  id,
  type: "card",
  position: { x: 0, y: 0 },
  data: { family, title: id, ...data },
});
const wire = (id, source, target, sourceHandle = "volume_out") => ({
  id,
  source,
  target,
  sourceHandle,
  targetHandle: "volume_in",
  relation: "flows_to",
});
const routed = () => ({
  schema_version: 2,
  nodes: [
    card("demand", "demand", { requestedUnits: 10 }),
    card("split", "decision", {
      holdGate: "authorized_release",
      standardCases: 8,
      exceptionCases: 2,
      baselineSeconds: 180,
    }),
    card("std", "process", {
      activeSeconds: 60,
      resourceId: "reviewer",
      gates: [{ id: "authorized_release", state: "pass" }],
    }),
    card("exc", "process", { activeSeconds: 360, resourceId: "reviewer" }),
    card("reviewer", "constraint", { resourceId: "reviewer", availableSeconds: 1140 }),
    card("score", "economics", { currency: "CAD", fixedWeeklyCents: 0 }),
  ],
  edges: [
    wire("e1", "demand", "split"),
    wire("e2", "split", "std", "standard_out"),
    wire("e3", "split", "exc", "exception_out"),
    wire("e4", "std", "score"),
    wire("e5", "exc", "score"),
  ],
});

function runCli(request) {
  const directory = mkdtempSync(join(tmpdir(), "axiom-replay-"));
  const requestPath = join(directory, "request.json");
  writeFileSync(requestPath, JSON.stringify(request), "utf8");
  try {
    const stdout = execFileSync(process.execPath, [runner, requestPath], {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
    });
    return { status: 0, stdout };
  } catch (error) {
    return { status: error.status ?? 1, stdout: "", stderr: error.stderr ?? "" };
  }
}

test("a routed request is replayed by the routed engine, through the CLI too", () => {
  const request = { baseline: empty(), candidate: routed(), engine_version: "routed-week/1" };
  const direct = evaluateRun(request);
  assert.equal(direct.engine_version, "routed-week/1");
  assert.equal(direct.ledgers.candidate.ledger.arrived, 10);
  const viaCli = runCli(request);
  assert.equal(viaCli.status, 0);
  assert.deepEqual(JSON.parse(viaCli.stdout), direct);
});

test("a 5-day promise cannot be billed against 3 days; archive projection is isolated", () => {
  const board = routed();
  Object.assign(board.nodes[0].data, { promisedDays: 5, buyerMaxDays: 3, unitPriceCents: 100 });
  const request = { baseline: board, candidate: board, engine_version: "routed-week/1" };
  const current = evaluateRun(request);
  const archived = evaluateRun({ ...request, archive_window_v5: true });
  for (const side of ["baseline", "candidate"]) {
    assert.equal(current.ledgers[side].ledger.revenueCents, "0");
    assert.equal(current.ledgers[side].ledger.rejected, 9);
    assert.equal(archived.ledgers[side].ledger.revenueCents, "900");
  }
  assert.deepEqual(evaluateRun(request), current);
});

test("a request with no engine is still the serial comparison", () => {
  const output = evaluateRun({ baseline: empty(), candidate: empty() });
  assert.equal(output.ledgers, undefined);
  assert.equal(output.verdict.length > 0, true);
});

test("an unknown engine, or a routed replay of a plain board, is a request problem (exit 2)", () => {
  assert.equal(
    runCli({ baseline: empty(), candidate: empty(), engine_version: "serial-week/9" }).status,
    2,
  );
  assert.equal(
    runCli({ baseline: empty(), candidate: empty(), engine_version: "routed-week/1" }).status,
    2,
  );
});

// --- R1-2: a step above the engine's range is a recorded result, not a crash -------

test("a step above one day is an undetermined output with a named reason, exit 0", () => {
  const board = routed();
  board.nodes.find((entry) => entry.id === "exc").data.activeSeconds = 1_000_000;
  const request = { baseline: empty(), candidate: board, engine_version: "routed-week/1" };
  const direct = evaluateRun(request);
  assert.equal(direct.verdict, "undetermined");
  assert.equal(direct.comparable, false);
  assert.match(direct.reasons.join(" "), /86400/);
  assert.equal(direct.ledgers.candidate, null);
  // Through the CLI: exit 0 with the same answer. Exit 1 would be a 503 retry for
  // an input no retry can fix.
  const viaCli = runCli(request);
  assert.equal(viaCli.status, 0);
  assert.deepEqual(JSON.parse(viaCli.stdout), direct);
});

test("an unreadable snapshot is a request problem (exit 2), never a crash (exit 1)", () => {
  const request = {
    baseline: { nodes: null, edges: [] },
    candidate: routed(),
    engine_version: "routed-week/1",
  };
  assert.equal(runCli(request).status, 2);
});

// --- R3-1: the artifact reports its own version -------------------------------------

test("the runner reports the version the API pins, so a stale bundle is refused", () => {
  const line = execFileSync(process.execPath, [runner, "--version"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  // R4-7: "<version> <12 hex of the bundle>".
  const [reported, hash, ...rest] = line.split(" ");
  assert.equal(rest.length, 0);
  assert.equal(reported, REPLAY_RUNNER_VERSION);
  assert.match(hash ?? "", /^[0-9a-f]{12}$/);
  assert.equal(
    hash,
    createHash("sha256").update(readFileSync(artifact)).digest("hex").slice(0, 12),
    "the hash is of the built bundle itself",
  );
  const pinned = /RUNNER_VERSION = "([^"]+)"/.exec(
    readFileSync(join(root, "api", "axiom", "replay.py"), "utf8"),
  );
  assert.ok(pinned, "api/axiom/replay.py pins RUNNER_VERSION");
  assert.equal(reported, pinned[1], "bump entry.ts and replay.py together");
});

// --- R4-7: the output shape is bound to the version -----------------------------------

/**
 * Every version of the runner and the shape of what it emits. A version already in
 * this table keeps its shape: changing the output means a NEW version and a new row,
 * not an edit of an old one. (axiom-replay/3 changed values nested under
 * routed.comparison and the tie sentence, not the top level; /2 and /3 share a shape.)
 */
const SHAPES = {
  "axiom-replay/2": {
    serial: ["comparable", "currency", "reasons", "requested_units", "rows", "sweep", "verdict", "verdict_reason"],
    routed: [
      "comparable", "comparison", "currency", "diagnostics", "eligibility", "engine_version",
      "ledgers", "reasons", "requested_units", "rows", "verdict", "verdict_reason",
    ],
  },
  "axiom-replay/3": {
    serial: ["comparable", "currency", "reasons", "requested_units", "rows", "sweep", "verdict", "verdict_reason"],
    routed: [
      "comparable", "comparison", "currency", "diagnostics", "eligibility", "engine_version",
      "ledgers", "reasons", "requested_units", "rows", "verdict", "verdict_reason",
    ],
    "routed.comparison": [
      "baseline_step_seconds", "basis", "basis_text", "coverage", "new_minutes", "new_units",
      "old_minutes", "old_route_seconds", "old_units", "pinned_note", "pool", "released_minutes",
      "reversal", "sweep", "throughput_delta",
    ],
  },
  // /4 changes a VALUE nested under routed.comparison (each sweep row gains
  // released_minutes); the top-level and comparison shapes are unchanged.
  "axiom-replay/4": {
    serial: ["comparable", "currency", "reasons", "requested_units", "rows", "sweep", "verdict", "verdict_reason"],
    routed: [
      "comparable", "comparison", "currency", "diagnostics", "eligibility", "engine_version",
      "ledgers", "reasons", "requested_units", "rows", "verdict", "verdict_reason",
    ],
    "routed.comparison": [
      "baseline_step_seconds", "basis", "basis_text", "coverage", "new_minutes", "new_units",
      "old_minutes", "old_route_seconds", "old_units", "pinned_note", "pool", "released_minutes",
      "reversal", "sweep", "throughput_delta",
    ],
    "routed.comparison.sweep": [
      "exceptions", "new_completed", "new_seconds", "released_minutes", "verdict",
    ],
  },
  // /5 corrects derived values and observed coverage, not key names.
  "axiom-replay/5": {
    serial: ["comparable", "currency", "reasons", "requested_units", "rows", "sweep", "verdict", "verdict_reason"],
    routed: [
      "comparable", "comparison", "currency", "diagnostics", "eligibility", "engine_version",
      "ledgers", "reasons", "requested_units", "rows", "verdict", "verdict_reason",
    ],
    "routed.comparison": [
      "baseline_step_seconds", "basis", "basis_text", "coverage", "new_minutes", "new_units",
      "old_minutes", "old_route_seconds", "old_units", "pinned_note", "pool", "released_minutes",
      "reversal", "sweep", "throughput_delta",
    ],
    "routed.comparison.sweep": [
      "exceptions", "new_completed", "new_seconds", "released_minutes", "verdict",
    ],
  },
};


const planGraph = () => JSON.parse(readFileSync(join(root, "fixtures", "studio", "ap-plan.graph.json"), "utf8"));
test("schema 3 requires the /2 engine, even as a baseline or a partial draft", () => {
  for (const engine_version of ["serial-week/1", "routed-week/1"]) {
    for (const graph of [planGraph(), { ...empty(), schema_version: 3 }]) {
      assert.equal(runCli({ baseline: graph, candidate: routed(), engine_version }).status, 2);
      assert.equal(runCli({ baseline: empty(), candidate: graph, engine_version }).status, 2);
    }
  }
  const req = { baseline: empty(), candidate: planGraph(), engine_version: "routed-week/2" };
  assert.equal(runCli({ ...req, candidate: routed() }).status, 2);
  assert.equal(runCli({ ...req, archive_window_v5: true }).status, 2);
  const missing = planGraph();
  delete missing.nodes.find(n => n.data.jointCounts).data.jointCounts;
  assert.equal(runCli({ ...req, candidate: missing }).status, 2);
  assert.equal(runCli({ ...req, baseline: missing }).status, 2);
});

test("the plan recipe has an explicit shape, no paired verdict, and the same ledger in both processes", () => {
  const candidate = planGraph();
  const request = { baseline: routed(), candidate, engine_version: "routed-week/2" };
  const result = evaluateRun(request);
  const receipt = runCli(request);
  assert.equal(receipt.status, 0, receipt.stderr);
  assert.deepEqual(JSON.parse(receipt.stdout), result);
  assert.deepEqual(Object.keys(result).sort(), SHAPES[REPLAY_RUNNER_VERSION].plan);
  assert.deepEqual([...REPLAY_OUTPUT_KEYS.plan], SHAPES[REPLAY_RUNNER_VERSION].plan);
  assert.equal(result.comparable, false);
  assert.equal(result.ledgers.baseline, null);
  assert.equal(result.ledgers.candidate.completed, 8);
  assert.equal(result.ledgers.candidate.held, 2);
  assert.deepEqual(result.plan.case_set, [7,1,0,1,1,0,0,0,0]);
  assert.equal(result.plan.traces.length, 10);
  assert.doesNotMatch(receipt.stdout, /ap-reviewer|ap-sign|AP reviewer/);
  const pair = evaluateRun({ ...request, baseline: candidate });
  assert.deepEqual(pair.ledgers.baseline, pair.ledgers.candidate);
  assert.equal(pair.comparable, false);
});


const vectorGraph = () => JSON.parse(readFileSync(join(root, "fixtures", "studio", "ap-joint.graph.json"), "utf8"));
test("schema 4 and vector-only inputs cannot fall through to an older solver or archive", () => {
  const joint = vectorGraph();
  const request = {baseline:planGraph(), candidate:joint, engine_version:"routed-week/3"};
  for (const engine_version of ["serial-week/1", "routed-week/1", "routed-week/2"]) {
    assert.equal(runCli({...request,engine_version}).status, 2);
    assert.equal(runCli({baseline:joint,candidate:planGraph(),engine_version}).status, 2);
  }
  assert.equal(runCli({...request,baseline:routed()}).status, 2);
  assert.equal(runCli({...request,candidate:planGraph()}).status, 2);
  assert.equal(runCli({...request,archive_window_v5:true}).status, 2);
  for (const key of ["extraResources","retryEvents"]) {
    const hidden = planGraph();
    hidden.nodes.find(n=>n.id==="ap-sign").data[key] = [];
    assert.equal(runCli({...request,baseline:hidden}).status, 2);
    assert.equal(runCli({baseline:routed(),candidate:hidden,engine_version:"routed-week/2"}).status, 2);
  }
  const invalid = vectorGraph();
  invalid.nodes.find(n=>n.id==="ap-sign").data.retryEvents = [
    {ordinal:8,caseId:"private-bad-case-id",trigger:"verification_failed",secondOutcome:"pass"}
  ];
  const failure=runCli({...request,candidate:invalid});
  assert.equal(failure.status,2);
  assert.doesNotMatch(failure.stderr,/private-bad-case-id/);
});

test("the vector ledger binds ordered attempts and atomic reservations without raw case IDs", () => {
  const candidate = vectorGraph();
  const request = {baseline:planGraph(), candidate, engine_version:"routed-week/3"};
  const result = evaluateRun(request);
  const receipt = runCli(request);
  assert.equal(receipt.status,0,receipt.stderr);
  assert.deepEqual(JSON.parse(receipt.stdout),result);
  assert.deepEqual(Object.keys(result).sort(),SHAPES[REPLAY_RUNNER_VERSION].vector);
  assert.deepEqual([...REPLAY_OUTPUT_KEYS.vector],SHAPES[REPLAY_RUNNER_VERSION].vector);
  assert.equal(result.engine_version,request.engine_version);
  assert.equal(result.comparable,false);
  assert.equal(result.ledgers.baseline.held,2);
  assert.equal(result.ledgers.candidate.completed,9);
  assert.equal(result.ledgers.candidate.deferred,1);
  assert.equal(result.plan.version,2);
  assert.equal(result.plan.traces.length,10);
  assert.ok(result.plan.attempts.some(row=>row[0]===10 && row.length===6));
  assert.doesNotMatch(receipt.stdout,/ap-sign|translator|se-1|ee-1/);
  const pair = evaluateRun({...request,baseline:candidate});
  assert.deepEqual(pair.ledgers.baseline,pair.ledgers.candidate);
  candidate.nodes.find(n=>n.id==="ap-sign").data.retryEvents =
    [{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
  candidate.nodes.find(n=>n.id==="ap-translator").data.availableSeconds=40;
  const retry = evaluateRun(request);
  assert.equal(retry.ledgers.candidate.retryAttempts,1);
  assert.deepEqual(retry.plan.attempts.filter(r=>r[0]===8 && r.length===6).map(r=>r.slice(2,4)),[[1,1],[2,2]]);
  assert.deepEqual(JSON.parse(runCli(request).stdout),retry);
});

// /6 restricts ambiguous serial inputs, not the output shape of accepted pairs.
SHAPES["axiom-replay/6"] = SHAPES["axiom-replay/5"];
// /7 adds a separate plan; legacy output and its replay proofs do not change.
SHAPES["axiom-replay/7"] = {
  ...SHAPES["axiom-replay/6"],
  plan: ["comparable","currency","engine_version","ledgers","plan","reasons",
    "requested_units","rows","verdict","verdict_reason"],
};

SHAPES["axiom-replay/8"] = {
  ...SHAPES["axiom-replay/7"],
  vector: ["comparable","currency","engine_version","ledgers","plan","reasons",
    "requested_units","rows","verdict","verdict_reason"],
};

test("legacy ambiguous serial pools are unsupported, never re-verified by choosing the first", () => {
  const baseline = { ...empty(), nodes: [
    card("p1", "constraint", { resourceId: "shared", availableSeconds: 2 }),
    card("p2", "constraint", { resourceId: "shared", availableSeconds: 4 }),
  ] };
  for (const request of [{ baseline, candidate: empty() },
    { baseline, candidate: routed(), engine_version: "routed-week/1" }]) {
    const output = runCli(request);
    assert.equal(output.status, 2);
    assert.match(output.stderr, /same pool ID/);
  }
});

test("the output keys of the current version are the ones pinned for it", () => {
  const pinned = SHAPES[REPLAY_RUNNER_VERSION];
  assert.ok(
    pinned,
    `${REPLAY_RUNNER_VERSION} has no row in SHAPES: a new runner version needs its output shape recorded here`,
  );
  const serial = evaluateRun({ baseline: empty(), candidate: empty() });
  const routedOutput = evaluateRun({ baseline: empty(), candidate: routed(), engine_version: "routed-week/1" });
  assert.ok(routedOutput.comparison, "the routed fixture produces a comparison");
  assert.deepEqual(Object.keys(serial).sort(), pinned.serial, "bump RUNNER_VERSION when the serial keys change");
  assert.deepEqual(Object.keys(routedOutput).sort(), pinned.routed, "bump RUNNER_VERSION when the routed keys change");
  assert.deepEqual(
    Object.keys(routedOutput.comparison).sort(),
    pinned["routed.comparison"],
    "bump RUNNER_VERSION when the routed comparison keys change",
  );
  if (pinned["routed.comparison.sweep"]) {
    assert.deepEqual(
      Object.keys(routedOutput.comparison.sweep[0]).sort(),
      pinned["routed.comparison.sweep"],
      "bump RUNNER_VERSION when a routed comparison sweep row changes",
    );
  }
  // The list shipped beside the version constant is the same one.
  assert.deepEqual([...REPLAY_OUTPUT_KEYS.serial], pinned.serial);
  assert.deepEqual([...REPLAY_OUTPUT_KEYS.routed], pinned.routed);
  assert.deepEqual([...REPLAY_OUTPUT_KEYS["routed.comparison"]], pinned["routed.comparison"]);
});

test("ordinary policy /5 capability is compiled, legacy --version stays two words", () => {
  const run = (...args) => execFileSync(process.execPath, [runner, ...args], {cwd:root,encoding:"utf8"}).trim();
  assert.equal(run("--capabilities", "--version"), run("--version") + " axiom-run-policy/5");
  assert.throws(() => evaluateRun({ baseline: empty(), candidate: empty(),
    comparison_policy:"archive_v2" }), /unsupported comparison policy/);
  assert.throws(() => evaluateRun({ baseline:planGraph(),candidate:planGraph(),
    engine_version:"routed-week/2",comparison_policy:"archive_v4" }), /matching candidate/);
});

test("schema identity survives hydration of two serial-shaped graphs", () => {
  const baseline = {
    schema_version: 1,
    nodes: [
      card("d", "demand", { requestedUnits: 1, unitPriceCents:100 }),
      card("p", "process", { activeSeconds:1, batchSize:1, setupSeconds:0, reworkBps:0,
        resourceId:"c", unitCents:0, repeatCents:0, setupCents:0, rateCentsPerHour:0 }),
      card("c", "constraint", { resourceId:"c", availableSeconds:1 }),
      card("e", "economics", { currency:"CAD", fixedWeeklyCents:0, variableBasis:"excluded" }),
    ],
    edges: [wire("d-p","d","p"),wire("p-e","p","e")],
  };
  const request={baseline, candidate:{...baseline, schema_version:2}};
  const result = runCli(request);
  assert.equal(result.status, 0);
  const body = JSON.parse(result.stdout);
  assert.equal(body.comparable, false);
  assert.ok(body.reasons.includes("The model versions differ."));
  assert.equal(evaluateRun({...request, comparison_policy:"archive_v4"}).comparable, true);
});
