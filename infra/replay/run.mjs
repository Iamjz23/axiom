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
 */
import { readFileSync } from "node:fs";
import { evaluateRun } from "../../web/replay-dist/replay.mjs";

const [requestPath] = process.argv.slice(2);
if (!requestPath) {
  console.error("usage: node infra/replay/run.mjs <request.json>");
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
  console.error("replay: the pair could not be evaluated: " + String(error));
  process.exit(1);
}
