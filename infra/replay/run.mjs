#!/usr/bin/env node
/**
 * Local authoritative replay (handbook M1.3).
 *
 * Reads one request file, evaluates the pair with the SAME bundled domain code
 * the browser runs, and writes the semantic output to stdout. No network, no
 * model call, no database access: the API hands it two canonical graphs and
 * compares the result it gets back.
 *
 * Usage: node infra/replay/run.mjs <request.json>
 *        node infra/replay/run.mjs --version
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as replay from "../../web/replay-dist/replay.mjs";

const { evaluateRun } = replay;

const capabilities = process.argv[2] === "--capabilities" && process.argv[3] === "--version";
const requestPath = capabilities ? "--version" : process.argv[2];
if (requestPath === "--version") {
  // R3-1: the API compares this with the version it pins. A bundle built before
  // the version existed has no export and says so rather than failing.
  // R4-7: the version string is hand-maintained, so the line also carries a short
  // hash of the bundle's own bytes. The API compares the first word with the version
  // it pins and records the second with each verification, so which build answered
  // is on the run even when two builds claim one version.
  const bundle = readFileSync(new URL("../../web/replay-dist/replay.mjs", import.meta.url));
  const hash = createHash("sha256").update(bundle).digest("hex").slice(0, 12);
  // Do not claim support on the wrapper's word. Only the built code knows.
  const policy = capabilities ? " " + (replay.REPLAY_COMPARISON_POLICY ?? "unknown") : "";
  process.stdout.write((replay.REPLAY_RUNNER_VERSION ?? "unversioned") + " " + hash + policy);
  process.exit(0);
}
if (!requestPath) {
  console.error("usage: node infra/replay/run.mjs <request.json | --version>");
  process.exit(2);
}

let request;
try {
  request = JSON.parse(readFileSync(requestPath, "utf8"));
} catch (error) {
  console.error("replay: the request is not readable JSON: " + String(error));
  process.exit(2);
}
if (!request || typeof request !== "object" || !request.baseline || !request.candidate) {
  console.error("replay: the request needs both canonical graphs");
  process.exit(2);
}

try {
  process.stdout.write(JSON.stringify(evaluateRun(request)));
} catch (error) {
  // An engine this build does not replay, or a board that does not belong to the
  // named engine, is a problem with the REQUEST (exit 2); anything else is the
  // runner failing (exit 1).
  if (error && error.name === "ReplayRequestError") {
    console.error("replay: " + error.message);
    process.exit(2);
  }
  console.error("replay: the pair could not be evaluated: " + String(error));
  process.exit(1);
}
