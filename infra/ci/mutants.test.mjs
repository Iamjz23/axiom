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
import { CASES } from "./mutants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..", "..");

test("the harness has a real case list", () => {
  assert.ok(Array.isArray(CASES));
  assert.ok(CASES.length >= 6, `only ${CASES.length} cases`);
  for (const caseSpec of CASES) {
    assert.ok(caseSpec.id && caseSpec.file && caseSpec.find && caseSpec.replace && caseSpec.test);
    assert.notEqual(caseSpec.find, caseSpec.replace, `${caseSpec.id}: mutation changes nothing`);
  }
});

test("every anchor exists in the file it names", () => {
  for (const caseSpec of CASES) {
    const text = readFileSync(join(root, caseSpec.file), "utf8");
    assert.ok(text.includes(caseSpec.find), `${caseSpec.id}: anchor not found in ${caseSpec.file}`);
    // And the mutated form must not already be there, or the case proves nothing.
    assert.ok(
      !text.includes(caseSpec.replace) || caseSpec.replace.includes(caseSpec.find),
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
