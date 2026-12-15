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
import { execFileSync, execSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { workingInputDigest } from "./receipt.mjs";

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
    // The handbook's complaint: one global control exercised only the pack
    // suite. This one runs the receipt suite, whose cases need a real Git repo,
    // so a Git-free copy or a broken interpreter shows up as a control failure.
    id: "CONTROL-no-op-receipt",
    why: "the receipt suite must pass in the prepared copy before a receipt mutation means anything",
    control: true,
    file: "infra/ci/receipt.mjs",
    find: "#!/usr/bin/env node",
    replace: "#!/usr/bin/env node",
    test: "node --test infra/ci/receipt.test.mjs",
  },
  {
    // And one runs vitest through the junction, so a broken web package link is
    // an infrastructure failure rather than a caught mutation.
    id: "CONTROL-no-op-web",
    why: "the web suite must pass in the prepared copy through the node_modules junction",
    control: true,
    file: "web/src/domain/compare.ts",
    find: "export function compareEligibility",
    replace: "export function compareEligibility",
    test: "WEB tests/unit/compare.test.ts",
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
    why: "shrinking the constant must fail the test that names the controls",
    file: "api/axiom/trial_controls.py",
    find: '    "next_review": "the review date",',
    replace: '    "next_review_removed": "the review date",  # removed on purpose',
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
    find: "\nPOLICY_VERSION = \"axiom-run-policy/5\"",
    replace: "\nPOLICY_VERSION = \"axiom-run-policy/4\"",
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
    find: 'def _issued_pairs(packet: dict) -> list[dict[str, Any]]:\n    spans = []\n    for span in packet.get("spans") or []:',
    replace: 'def _issued_pairs(packet: dict) -> list[dict[str, Any]]:\n    spans = []\n    for span in packet.get("sources") or []:',
    test: "PY api/tests/test_evaluation.py",
  },
  {
    id: "R53-measures-in-response",
    why: "every action response reports the measures a release decision reads",
    file: "api/axiom/actions.py",
    find: '        "measures": measures.as_record(),',
    replace: '        "_measures_removed": measures.as_record(),',
    test: "PY api/tests/test_evaluation_measures.py",
  },
  {
    id: "R53-unsupported-claims",
    why: "a citation the packet never sent must not count as surviving",
    file: "api/axiom/evaluation.py",
    find: "    supported_citations = sum(1 for citation in citations if _citation_supported(citation, issued))",
    replace: "    supported_citations = len(citations)",
    test: "PY api/tests/test_evaluation_measures.py",
  },
  {
    id: "R52-rework-annotation",
    why: "a second pass at the same activity is kept and marked, never dropped",
    file: "api/axiom/imports/events.py",
    find: "        repeated = event.activity in seen_activities and event.disposition != AMBIGUOUS",
    replace: "        repeated = False",
    test: "PY api/tests/test_import_reopen.py",
  },
  {
    id: "R51-role-column",
    why: "a named actor must reach the event, and an empty cell must stay empty",
    file: "api/axiom/imports/events.py",
    find: "                    role=item.role,",
    replace: "                    role=None,",
    test: "PY api/tests/test_import_reopen.py",
  },
  {
    id: "M1.1-named-pool-integrity",
    why: "an absent named pool must be reported as unknown, not replaced by another pool's minutes",
    file: "web/src/domain/evaluateCandidate.ts",
    find: "    if (poolMissingOn.length > 0) {",
    replace: "    if (poolMissingOn.length > 99) {",
    test: "WEB tests/unit/evaluateCandidate.test.ts",
  },
  {
    id: "M1.1-absent-gate",
    why: "a mandatory condition that is not recorded must not count as a pass",
    file: "web/src/domain/evaluateCandidate.ts",
    find: "  const absentConditions = contract.requiredConditions.filter((id) => !recorded.has(id));",
    replace: "  const absentConditions: string[] = [];",
    test: "WEB tests/unit/evaluateCandidate.test.ts",
  },
  {
    id: "M1.3-retry-after-save",
    why: "a retry must be answered before the revision check, even after a later save",
    file: "api/axiom/store.py",
    find: "    if request_key:",
    replace: "    if False:",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "M1.3-idempotency-output",
    why: "a retry key must not return a run whose recorded output differs from the request",
    file: "api/axiom/store.py",
    find: '    if replay.semantic_output(\n        json.loads(row["output_json"]), engine_version, row["policy_version"]\n    ) != replay.semantic_output(',
    replace:
      '    if False and replay.semantic_output(\n        json.loads(row["output_json"]), engine_version, row["policy_version"]\n    ) != replay.semantic_output(',
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "M1.4-dependency-cycle",
    why: "cyclic ancestry must block outward release even when every link is shareable",
    file: "api/axiom/store.py",
    find: "    for node in cyclic:",
    replace: "    for node in []:",
    test: "PY api/tests/test_claim_dependencies.py",
  },
  {
    id: "M1.5-parse-stage",
    why: "malformed provider JSON is counted as a parse failure, not a generic fallback",
    file: "api/axiom/actions.py",
    find: "            parse_failures = 1",
    replace: "            parse_failures = 0",
    test: "PY api/tests/test_stage_diagnostics.py",
  },
  {
    id: "F09-update",
    why: "saving a protocol session again updates the stored answers, marks and record",
    file: "api/axiom/protocol.py",
    find: "                    _encoded(answers),",
    replace: '                    existing["answers_json"],',
    test: "PY api/tests/test_protocol.py",
  },
  {
    id: "F09-restore",
    why: "a saved protocol session is returned when the panel reopens",
    file: "api/axiom/protocol.py",
    find: '        return {"session": _session(connection, row) if row else None}',
    replace: '        return {"session": None}',
    test: "PY api/tests/test_protocol.py",
  },
  {
    id: "W8c2-amend-drops-supersedes",
    why: "an amendment names the assessment it supersedes, so the earlier one is never the current record again",
    file: "web/src/panels/FieldProtocolPanel.tsx",
    find: "        supersedes_id: amendingOf ? amendingOf.id : null,",
    replace: "        supersedes_id: null,",
    test: "WEB tests/unit/protocolPanel.test.tsx",
  },
  {
    id: "W8c2-request-key-per-attempt",
    why: "a finalize retried after a lost response carries the same request key, so one record results",
    file: "web/src/panels/FieldProtocolPanel.tsx",
    find: "      const key = (finalizeKeyRef.current ??= crypto.randomUUID());",
    replace: "      const key = crypto.randomUUID();",
    test: "WEB tests/unit/protocolPanel.test.tsx",
  },
  {
    id: "W8c2-restore-drops-practice",
    why: "a restored draft brings back its observer, assistance, time and evidence links",
    file: "web/src/panels/FieldProtocolPanel.tsx",
    find: "    practice: practiceOf(session),",
    replace: "    practice: { ...emptyPractice() },",
    test: "WEB tests/unit/protocolPanel.test.tsx",
  },
  {
    id: "M7.1-case-attribution",
    why: "an assessment belongs to its own case; the lookup cannot merge cases",
    file: "api/axiom/assessments.py",
    find: '    if filters.get("case_key"):',
    replace: "    if False:",
    test: "PY api/tests/test_assessments.py",
  },
  {
    id: "M7.1-assessor",
    why: "an assessor decision needs a named assessor and never replaces the answer",
    file: "api/axiom/assessments.py",
    find: "    if not assessor:",
    replace: "    if False:",
    test: "PY api/tests/test_assessments.py",
  },
  {
    id: "M6.3-redaction",
    why: "an amount or a recorded name cannot enter a transferable pattern",
    file: "api/axiom/outcomes.py",
    find: "            if token.casefold() in folded:",
    replace: '            if token.casefold() in "":',
    test: "PY api/tests/test_outcomes.py",
  },
  {
    id: "M6.3-reviewed-only",
    why: "only a reviewed abstraction can seed a hypothesis in another notebook",
    file: "api/axiom/outcomes.py",
    find: '        if pattern["review_status"] != "reviewed":',
    replace: "        if False:",
    test: "PY api/tests/test_outcomes.py",
  },
  {
    id: "M6.2-status-bypass",
    why: "a verified or disputed observation is born only through the review endpoint",
    file: "api/axiom/store.py",
    find: '    if status in {"verified", "disputed"}:',
    replace: "    if False:",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "M6.2-independence",
    why: "the reviewer must not be the person who recorded the observation",
    file: "api/axiom/proof.py",
    find: '        if same_person(reviewer, subject["recorder"], reviewer_ref, subject["recorder_ref"]):',
    replace: "        if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "M6.2-supersedes",
    why: "a correction links to the entry it replaced rather than overwriting it",
    file: "api/axiom/store.py",
    find: '                payload.get("supersedes"),',
    replace: "                None,  # supersedes removed on purpose",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "M6.2-stale",
    why: "a newer version of the same evidence marks the observation stale",
    file: "api/axiom/store.py",
    find: '                item["stale"] = bool(',
    replace: '                item["stale"] = False and bool(',
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "M6.1-live-gate",
    why: "a live trial cannot start without its preregistered controls",
    file: "api/axiom/store.py",
    find: '    if payload.get("basis") == "live_trial":',
    replace: "    if False:",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "M6.1-name-missing",
    why: "the refusal names the specific missing preregistration field",
    file: "api/axiom/store.py",
    find: '                "A live trial must name " + ", ".join(unset) + " before it starts.",',
    replace: '                "A live trial must name its controls before it starts.",',
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "M5.3-guard",
    why: "a table missing one of the five actions cannot authorize a change",
    file: "api/axiom/paired.py",
    find: '    if not guard.get("complete"):',
    replace: "    if False:",
    test: "PY api/tests/test_paired.py",
  },
  {
    id: "M5.3-attempts",
    why: "attempted citations are counted before binding, separately from delivered ones",
    file: "api/axiom/paired.py",
    find: '        entry["attempted_citations"] += int(row.get("attempted_citations") or 0)',
    replace: '        entry["attempted_citations"] += 0',
    test: "PY api/tests/test_paired.py",
  },
  {
    id: "M5.2-budget",
    why: "the loop terminates on its declared replay budget instead of overspending",
    file: "web/src/domain/loop.ts",
    find: "  if (\n    state.replays >= state.budget.maxReplays ||\n    state.spentMinutes + cost > state.budget.maxMinutes\n  ) {",
    replace: "  if (\n    false\n  ) {",
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "M5.2-evidence",
    why: "unknown decisive evidence pauses the loop before any replay",
    file: "web/src/domain/loop.ts",
    find: "  if (unresolved.length > 0) {",
    replace: "  if (false) {",
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "M5.2-domination",
    why: "a candidate dominated by an accepted one is eliminated, not accepted",
    file: "web/src/domain/loop.ts",
    find: "    if (dominator) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "M5.1-order",
    why: "the suite runs its patches in a deterministic, documented order",
    file: "web/src/domain/stress.ts",
    find: "  return [...STRESS_PATCHES].sort((left, right) => left.id.localeCompare(right.id));",
    replace: "  return [...STRESS_PATCHES].sort((left, right) => right.id.localeCompare(left.id));",
    test: "WEB tests/unit/stress.test.ts",
  },
  {
    id: "M5.1-breadth",
    why: "a patch over the run's maximum breadth is skipped with its reason, not run",
    file: "web/src/domain/stress.ts",
    find: "    if (patch.breadth > maxCases) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/stress.test.ts",
  },
  {
    id: "M5.1-applicability",
    why: "a patch that does not apply is counted as inapplicable with its reason",
    file: "web/src/domain/stress.ts",
    find: "    if (!applicability.ok) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/stress.test.ts",
  },
  {
    id: "M4.3-compatibility",
    why: "a different payer or paid outcome is a separate buyer experiment, not a comparable row",
    file: "web/src/domain/offers.ts",
    find: "    if (payer !== branch.payer) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/offers.test.ts",
  },
  {
    id: "M4.3-required-fields",
    why: "an offer must name its buyer, alternative, switching cost, authority, scope and kill question",
    file: "web/src/domain/offers.ts",
    find: '    if (!statesTerm(value, minChars)) problems.push("Name " + label + ".");',
    replace: '    if (false) problems.push("Name " + label + ".");',
    test: "WEB tests/unit/offers.test.ts",
  },
  {
    id: "M4.2-authority",
    why: "an ownership change is permitted only when the evidence grants the role authority",
    file: "web/src/domain/designs.ts",
    find: "            permitted: grantsAuthority(nodes, authority.to),",
    replace: "            permitted: true,",
    test: "WEB tests/unit/designs.test.ts",
  },
  {
    id: "M4.2-retention",
    why: "the comparison may keep current practice instead of crowning the newer design",
    file: "web/src/domain/designs.ts",
    find: '  const winner: DesignKind = best?.kind ?? "current_practice";',
    replace: '  const winner: DesignKind = "low_tech";',
    test: "WEB tests/unit/designs.test.ts",
  },
  {
    id: "M4.1-local-ratios",
    why: "a preset's target is derived from the local step, never from another project's minutes",
    file: "web/src/domain/mechanisms.ts",
    find: "    const firstAfter = Math.max(15, Math.round(firstBefore * 0.8));",
    replace: "    const firstAfter = Math.round(480 * 0.8);",
    test: "WEB tests/unit/mechanisms.test.ts",
  },
  {
    id: "M4.1-reuse-preview",
    why: "an applied graph reports its named preview instead of a second proposal",
    file: "web/src/domain/mechanisms.ts",
    find: "  const already = built.ok ? preset.marker({ nodes, edges }) : false;",
    replace: "  const already = false;",
    test: "WEB tests/unit/mechanisms.test.ts",
  },
  {
    id: "M4.1-applicability",
    why: "a mechanism that cannot move work between pools is refused by rule",
    file: "web/src/domain/mechanisms.ts",
    find: "    if (steps.length >= 2 && steps[0].data.resourceId === steps[1].data.resourceId) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/mechanisms.test.ts",
  },
  {
    id: "M3.4-memo-engine",
    why: "a routed memo names routed-week/1, never the serial engine",
    file: "web/src/domain/documents.ts",
    find: "    engineVersion: routed ? ROUTED_ENGINE_VERSION : ENGINE_VERSION,",
    replace: "    engineVersion: ENGINE_VERSION,",
    test: "WEB tests/unit/routedDocument.test.ts",
  },
  {
    id: "M3.4-reversal-threshold",
    why: "the reversal names the true exception share where the routed week stops winning",
    file: "web/src/domain/routedComparison.ts",
    find: '  return now.seconds < old.seconds ? "ahead" : "behind";',
    replace: '  return "ahead";',
    test: "WEB tests/unit/routedComparison.test.ts",
  },
  {
    id: "M3.4-stopper",
    why: "a held case must name the gate that stopped it",
    file: "web/src/domain/routedComparison.ts",
    find: "  const heldGate = Object.entries(result.ledger.heldByReason).at(0) ?? null;",
    replace: "  const heldGate = null;",
    test: "WEB tests/unit/routedComparison.test.ts",
  },
  {
    id: "M3.4-served-verb",
    why: "a routed memo says released, never served",
    file: "web/src/domain/documents.ts",
    find: '    servedVerb: routed ? "released" : "served",',
    replace: '    servedVerb: "served",',
    test: "WEB tests/unit/routedDocument.test.ts",
  },
  {
    id: "W7d-upgrade-guard",
    why: "a schema-1 baseline cannot be upgraded to a split in place; the fork is the seam",
    file: "api/axiom/store.py",
    find: '        if graph.schema_version > stored_schema and current["parent_id"] is None:',
    replace: "        if False:",
    test: "PY api/tests/test_release_dimensions.py",
  },
  {
    id: "W4a-edge-arm",
    why: "only a split's own handle names an arm; a stale handle on another card must not",
    file: "web/src/domain/edgeDetail.ts",
    find: '  const arm = sourceNode.data.family === "decision" ? handleArm : null;',
    replace: "  const arm = handleArm;",
    test: "WEB tests/unit/edgeDetail.test.ts",
  },
  {
    id: "W4a-fixed-costs-headline",
    why: "fixed weekly costs make the headline operating profit, not contribution",
    file: "web/src/domain/resultStrip.ts",
    find: '    headline: fixedCosts ? "Modeled operating profit / week" : "Modeled contribution / week",',
    replace: '    headline: "Modeled contribution / week",',
    test: "WEB tests/unit/resultStrip.test.ts",
  },
  {
    id: "W4a-survivor-selection",
    why: "at equal distance the upstream neighbour wins before the lower id",
    file: "web/src/domain/survivor.ts",
    find: "        (side.get(left) as number) - (side.get(right) as number) ||",
    replace: "        0 ||",
    test: "WEB tests/unit/survivor.test.ts",
  },
  {
    id: "M3.3-arm-assignment",
    why: "the two split wires must belong to different arms",
    file: "web/src/domain/connections.ts",
    find: '      return { ok: true, sourceHandle: port, targetHandle: "volume_in" };',
    replace: '      return { ok: true, sourceHandle: "standard_out", targetHandle: "volume_in" };',
    test: "WEB tests/unit/connections.test.ts",
  },
  {
    id: "M3.3-hold-gate",
    why: "a hold that names a gate no card records must be refused, not invented",
    file: "web/src/domain/routedProjection.ts",
    find: "    if (!gateStates.has(decision.data.holdGate)) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/routedProjection.test.ts",
  },
  {
    id: "M3.2-hold-placement",
    why: "a hold must stop the exception arm before any review is charged",
    file: "web/src/engine/routed.mjs",
    find: '    if (holdStop && plan.hold.placement === "before_exception") {',
    replace: "    if (false) {",
    test: "node --test web/tests/engine/routed.test.mjs",
  },
  {
    id: "M3.2-held-intake",
    why: "a held case keeps the intake cost it consumed before it stopped",
    file: "web/src/engine/routed.mjs",
    find: "        caseTrace.heldAt = stop.gateId;",
    replace:
      "        caseTrace.heldAt = stop.gateId;\n        if (plan.intake) pools.get(plan.intake.poolId).usedSeconds -= plan.intake.seconds;",
    test: "node --test web/tests/engine/routed.test.mjs",
  },
  {
    id: "M3.2-null-rate",
    why: "an absent labour rate is an unknown cost, never a free pool",
    file: "web/src/engine/routed.mjs",
    find: "    const rate = pool.rateCentsPerHour === undefined ? null : pool.rateCentsPerHour;",
    replace: "    const rate = pool.rateCentsPerHour ?? 0;",
    test: "node --test web/tests/engine/routed.test.mjs",
  },
  {
    id: "G1-required-gates",
    why: "a failed or unknown release gate on a routed board must stop release, not be dropped from the plan",
    file: "web/src/domain/routedProjection.ts",
    find: "    .filter((id) => id !== hold?.gateId)",
    replace: "    .filter(() => false)",
    test: "WEB tests/unit/routedProjection.test.ts",
  },
  {
    id: "G3-unknown-observed-route",
    why: "an observed case whose route is unknown follows the missing-data disposition, never the standard arm",
    file: "web/src/engine/routed.mjs",
    find: '    return plan.observed.map((entry) => (entry.route === "unknown" ? "missing" : entry.route));',
    replace: '    return plan.observed.map((entry) => (entry.route === "unknown" ? "standard" : entry.route));',
    test: "node --test web/tests/engine/routed.test.mjs",
  },
  {
    id: "M3.2-capacity",
    why: "a step must not consume more pool time than the pool has",
    file: "web/src/engine/routed.mjs",
    find: "    if (pool.usedSeconds + seconds > pool.availableSeconds) return { ok: false, state: \"blocked\" };",
    replace: "    if (false) return { ok: false, state: \"blocked\" };",
    test: "node --test web/tests/engine/routed.test.mjs",
  },
  {
    id: "M2.3-sequence-known-only",
    why: "an edge may only come from a case whose ordering is known",
    file: "api/axiom/imports/sequences.py",
    find: '        elif all(event["ordering"] == "known" for event in events):',
    replace: "        elif True:",
    test: "PY api/tests/test_source_context.py",
  },
  {
    id: "M2.3-event-object-link",
    why: "an imported event must link its case and parent objects",
    file: "api/axiom/imports/batches.py",
    find: '        objects: list[tuple[str, str, str]] = [("case", event.case_key, "involves")]',
    replace: "        objects: list[tuple[str, str, str]] = []",
    test: "PY api/tests/test_source_context.py",
  },
  {
    id: "M2.2-stage-retry-link",
    why: "a committed stage must answer a retry from its receipt link, not its deleted bytes",
    file: "api/axiom/store.py",
    find: '    if not row["receipt_import_id"]:',
    replace: "    if True:",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "M2.2-stage-cleanup",
    why: "temporary bytes left by a crash must be deleted on the next start",
    file: "api/axiom/store.py",
    find: "                path.unlink()",
    replace: "                path.exists()",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "M2.2-header-coverage",
    why: "whole-file clearance requires every header column, not only the mapped ones",
    file: "api/axiom/imports/mapping.py",
    find: "        required = set(header) if header is not None else set(self.column_scopes)",
    replace: "        required = set(self.column_scopes)",
    test: "PY api/tests/test_routes.py",
  },
  {
    id: "DATA1-fractional-quantity",
    why: "a fractional whole-unit quantity must be quarantined, never truncated",
    file: "api/axiom/imports/rows.py",
    find: "    if amount != amount.to_integral_value():",
    replace: "    if False and amount != amount.to_integral_value():",
    test: "PY api/tests/test_import_dispositions.py",
  },
  {
    id: "DATA1-event-purpose",
    why: "an event from a quarantined row must carry trace_only and exclude its amount",
    file: "api/axiom/imports/events.py",
    find: "                    purpose=item.purpose,",
    replace: '                    purpose="trace",',
    test: "PY api/tests/test_import_dispositions.py",
  },
  {
    id: "M1.5-condition-key",
    why: "the scorer must read the packet's real camelCase field, not a stale key",
    file: "api/axiom/evaluation.py",
    find: 'PRESERVED_FIELDS = {"unit_label": "unitOfWork"}',
    replace: 'PRESERVED_FIELDS = {"unit_label": "unit_of_work"}',
    test: "PY api/tests/test_evaluation_repair.py",
  },
  {
    id: "M1.5-attempted-not-counted",
    why: "a rejected reference must count against the attempt even when delivery is clean",
    file: "api/axiom/evaluation.py",
    find: "    rejected = max(rejected_citations, unsupported_citations, delivered_unsupported)",
    replace: "    rejected = max(unsupported_citations, delivered_unsupported)",
    test: "PY api/tests/test_evaluation_repair.py",
  },
  {
    id: "M1.5-fallback-unvalidated",
    why: "a local template must pass the same reference validation as a provider draft",
    file: "api/axiom/actions.py",
    find: "        _validate_refs(action, fallback, packet, pools)",
    replace: "        pass  # unvalidated fallback",
    test: "PY api/tests/test_evaluation_repair.py",
  },
  {
    id: "M1.4-paste-scope",
    why: "a pasted company record must reach the store with the scope the author chose",
    file: "web/src/state/blueprint.ts",
    find: '          shareScope: source.shareScope ?? "private",',
    // The pending record is what every write of the source (first attempt and
    // retry) sends; the semantics are the old bug.
    replace: '          shareScope: "shareable",',
    test: "WEB tests/unit/pasteScope.test.ts",
  },
  {
    id: "M1.4-chain-traversal",
    why: "a blocked parent must block every fact above it, not only its direct child",
    file: "api/axiom/store.py",
    find: "            if parent not in blocked:",
    replace: "            if parent not in blocked and False:",
    test: "PY api/tests/test_claim_dependencies.py",
  },
  {
    id: "M1.3-caller-can-verify",
    why: "only a digest match may carry the verified label; the caller cannot claim it",
    file: "api/axiom/replay.py",
    find: '    status = "verified" if submitted_digest == replay_digest else "mismatch"',
    replace: '    status = "verified" if True else "mismatch"',
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "M1.3-stale-fingerprint",
    why: "a comparison that no longer matches the displayed fingerprint must be refused",
    file: "api/axiom/store.py",
    find: "    if expected_input_fingerprint is not None and expected_input_fingerprint != fingerprint:",
    replace: "    if False:",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "M1.3-evidence-superseded",
    why: "a source whose pinned version is no longer the current one must refuse verified status",
    file: "api/axiom/evidence.py",
    find: "        if newer is not None:",
    replace: "        if False and newer is not None:",
    test: "PY api/tests/test_evidence_manifest.py",
  },
  {
    id: "M1.3-evidence-version-pin",
    why: "a pin that names a version the stored source does not have must be refused",
    file: "api/axiom/evidence.py",
    find: '        if entry.version != row["version"] or (entry.sha256 and entry.sha256 != row["sha256"]):',
    replace: "        if False:",
    test: "PY api/tests/test_evidence_manifest.py",
  },
  {
    id: "M1.3-evidence-commit-recheck",
    why: "the evidence is rechecked in the transaction that writes the run, not only before the runner",
    file: "api/axiom/store.py",
    find: '        if manifest_kind == "typed":\n            # Freeze step 3',
    replace: '        if False:\n            # Freeze step 3',
    test: "PY api/tests/test_evidence_manifest.py",
  },
  {
    id: "M1.2-id-only-pool",
    why: "the sweep must mutate the pool that validation resolved (resourceId ?? node.id)",
    file: "web/src/domain/sweep.ts",
    find: '    return node.data.family === "constraint" && poolNodeId(node) === input.poolId;',
    replace: '    return node.data.family === "constraint" && node.data.resourceId === input.poolId;',
    test: "WEB tests/unit/sweep.test.ts",
  },
  {
    id: "M1.1-unknown-cost",
    why: "an explicitly unknown per-unit cost must not become a no-charge projection",
    file: "web/src/domain/project.ts",
    find: "    variableCentsPerUnit: variableCharge.engineValue,",
    replace:
      '    variableCentsPerUnit: typeof economics.data.variableCentsPerUnit === "number" ? economics.data.variableCentsPerUnit : undefined,',
    test: "WEB tests/unit/variableCost.test.ts",
  },
  {
    id: "R43-stamp-canonical",
    why: "the fixture check must not depend on line endings",
    file: "infra/ci/packs.mjs",
    find: 'createHash("sha256").update(body.replace(/\\r\\n/g, "\\n"), "utf8")',
    replace: 'createHash("sha256").update(body, "utf8")',
    test: "node --test infra/ci/packs.test.mjs",
  },
  {
    id: "W1b-non-finite-decimal",
    why: "Infinity/NaN/sNaN must quarantine with a named non-finite reason, not fall through",
    file: "api/axiom/imports/rows.py",
    find: '    if value.lstrip("+-").lower() in _NON_FINITE:',
    replace: "    if False:",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "W1b-quantity-bound",
    why: "a quantity past the declared bound must quarantine rather than enter the cohort",
    file: "api/axiom/imports/rows.py",
    find: "    if abs(whole) > MAX_QUANTITY:",
    replace: "    if False:",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "W1b-role-field",
    why: "the actor mapping the panel sends must be accepted by the import mapping model",
    file: "api/axiom/import_depth_api.py",
    find: "    role: str | None = Field(default=None, max_length=80)",
    replace: "    # role field removed on purpose",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "W1b-stage-link-transaction",
    why: "the stage-to-receipt link must be written inside the import transaction",
    file: "api/axiom/imports/batches.py",
    find: "            _link_stage(connection, stage_id, import_id, mapping_digest(mapping))",
    replace: "            object.__setattr__(self, \"currency\", self.currency.strip())",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "W1b-mapping-digest-compare",
    why: "a retry with a different mapping must not be answered with the first receipt",
    file: "api/axiom/store.py",
    find: '    if row["mapping_digest"] != digest:',
    replace: "    if row[\"mapping_digest\"] is None:",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "W1b-migration-atomic",
    why: "a migration that fails mid-file must roll back its earlier statements",
    file: "api/axiom/db.py",
    find: "            connection.execute(statement)",
    replace:
      '            connection.execute(statement); connection.execute("COMMIT"); connection.execute("BEGIN IMMEDIATE")',
    test: "PY api/tests/test_migration_atomicity.py",
  },
  {
    id: "W1c-engine-allowlist",
    why: "a run may name only an engine, currency, unit and policy the runner supports (D-10)",
    file: "api/axiom/store.py",
    find: "    if engine_version not in replay.SUPPORTED_ENGINES:",
    replace: "    if False:",
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "W1c-runner-failure-is-historical",
    why: "a runner timeout or crash must be a 503 that writes nothing, not a recorded status (D-11)",
    file: "api/axiom/store.py",
    find: "    except replay.ReplayProblem as problem:\n        raise ApiProblem(\n            503,",
    replace:
      '    except replay.ReplayProblem as problem:\n        return "historical_unverified", {"status": "unavailable", "reason": str(problem)}\n        raise ApiProblem(\n            503,',
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "W1c-canonical-set-order",
    why: "node and edge order must not change the semantic digest (D-12)",
    file: "api/axiom/store.py",
    find: "                graph[key] = sorted(graph[key], key=by_id)",
    replace: "                graph[key] = list(graph[key])  # mutant: recorded order kept",
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "W1c-trial-freeze",
    why: "a live trial's preregistration cannot be overwritten in place (D-43)",
    file: "api/axiom/store.py",
    find: '        if touched and row["basis"] == "live_trial":',
    replace: "        if False:",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "W1c-trial-append-only",
    why: "an observation row cannot be rewritten once recorded (D-43)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER trial_observations_no_update BEFORE UPDATE ON trial_observations\nBEGIN\n  SELECT RAISE(ABORT, 'trial observations are append-only; record a correction');\nEND;",
    replace: "-- observation update trigger removed on purpose",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "W1c-shared-usage",
    why: "a request settles the usage of its own provider call, not the adapter's latest (D-58)",
    file: "api/axiom/actions.py",
    find: "    reported = _reported_microusd(call_usage)",
    replace: '    reported = _reported_microusd(getattr(provider, "last_usage", None))',
    test: "PY api/tests/test_actions.py",
  },
  {
    id: "W1c-unknown-gate-is-failure",
    why: "a hard gate with no value blocks pending evidence; only a known failure retires (D-41)",
    file: "web/src/domain/loop.ts",
    find: '    if (gate.state === "unknown") blockedOn.push(gateId);',
    replace: '    if (gate.state === "never") blockedOn.push(gateId);',
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "W2c-named-pool-unknown-minutes",
    why: "a requested pool that does not exist must give unknown minutes, never another pool's (D-04)",
    file: "web/src/domain/evaluateCandidate.ts",
    find: "  return feasible.find((candidate) => candidate.id === wanted) ?? requested.find((candidate) => candidate.id === wanted);",
    replace:
      "  return feasible.find((candidate) => candidate.id === wanted) ?? requested.find((candidate) => candidate.id === wanted) ?? feasible[0] ?? requested[0];",
    test: "WEB tests/unit/evaluateCandidate.test.ts",
  },
  {
    id: "W2c-lower-bound-not-exact",
    why: "the floor of an incomplete load must never be reported as exact minutes (D-04)",
    file: "web/src/domain/evaluateCandidate.ts",
    find: "  if (named.usedTicks !== null && named.usedTicks !== undefined) return null;",
    replace: "  if (false) return null;",
    test: "WEB tests/unit/evaluateCandidate.test.ts",
  },
  {
    id: "W2c-sweep-minutes-floor",
    why: "a sweep over occupied time must read the exact load, not the floor of an incomplete one (D-22)",
    file: "web/src/domain/sweep.ts",
    find: "  return asBig(binding?.usedTicks ?? null);",
    replace:
      "  return asBig(binding?.usedTicks ?? (binding as { minimumTicks?: string } | undefined)?.minimumTicks ?? null);",
    test: "WEB tests/unit/sweep.test.ts",
  },
  {
    id: "W2c-sweep-eligibility",
    why: "an ineligible pair must get no preference from the sweep (D-22)",
    file: "web/src/domain/sweep.ts",
    find: "    if (!eligibility.comparable) {",
    replace: "    if (false) {",
    test: "WEB tests/unit/sweep.test.ts",
  },
  {
    id: "W2c-sweep-exact-compare",
    why: "two cent amounts above 2^53 must be ranked exactly, not through Number() (D-22)",
    file: "web/src/domain/sweep.ts",
    find: "    } else if (left === right) {",
    replace: "    } else if (Number(left) === Number(right)) {",
    test: "WEB tests/unit/sweep.test.ts",
  },
  {
    id: "W2c-markdown-limits",
    why: "the Markdown must carry the sweep's limits, not only its summary (D-22)",
    file: "web/src/domain/documents.ts",
    find: "    comparison.limits.length > 0",
    replace: "    comparison.limits.length > 9999",
    test: "WEB tests/unit/documents.test.ts",
  },
  {
    id: "W2c-historical-omitted",
    why: "a recorded run must state how many requested values its sweep left out (D-23)",
    file: "web/src/domain/historicalRun.ts",
    find: "      omitted = Math.max(0, requested - (to - from + 1));",
    replace: "      omitted = 0;",
    test: "WEB tests/unit/historicalRun.test.ts",
  },
  {
    id: "W2a-routed-evidence-in-digest",
    why: "the verified digest of a routed run must cover its ledgers, eligibility and diagnostics (D-08)",
    file: "api/axiom/replay.py",
    find: '    "engine_version",\n    "ledgers",\n    "eligibility",\n    "diagnostics",\n    "comparison",\n)',
    replace: '    "engine_version",\n)',
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "W2a-policy-recheck-at-commit",
    why: "a run must not be stored under a policy other than the one its digest was computed with (D-09)",
    file: "api/axiom/store.py",
    find: "        if policy_moved:",
    replace: "        if False:",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "W2a-server-resolves-contract",
    why: "the contract is resolved from the saved board; a caller's disagreeing value is refused (D-09)",
    file: "api/axiom/store.py",
    find: "        if contract is not None and key in contract and contract[key] != value:",
    replace: "        if False:",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "W2a-replay-dispatch",
    why: "a routed run must be replayed by the routed evaluator, not the serial comparison (D-01)",
    file: "web/src/replay/entry.ts",
    find: "  if (engine === ROUTED_ENGINE_VERSION) return evaluateRoutedReplay(request);",
    replace: "  if (engine === ROUTED_ENGINE_VERSION) return evaluateSerialRun(request);",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "W2b-print-expiry",
    why: "a prepared print past its expiry must be refused at the printer (D-05)",
    file: "api/axiom/envelope.py",
    find: '    if _now() >= prepared["expires"]:',
    replace: "    if False:",
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-print-generation-current",
    why: "a print prepared before a permission or branch change must not be released (D-05)",
    file: "api/axiom/envelope.py",
    find: '    if current["generation_id"] != prepared["generation_id"]:',
    replace: "    if False:",
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-print-generation-named",
    why: "naming a generation other than the prepared one must be refused (D-05)",
    file: "api/axiom/envelope.py",
    find: '    if body.generation_id != prepared["generation_id"]:',
    replace: "    if False:",
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-print-project-bound",
    why: "one project's prepared print cannot be released through another project (D-05)",
    file: "api/axiom/envelope.py",
    find: '    if prepared is None or prepared["blueprint_id"] != blueprint_id:',
    replace: "    if prepared is None:",
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-claim-chain-blocks",
    why: "a claim card whose dependency chain is blocked must not be in the permitted claim list (D-05)",
    file: "api/axiom/envelope.py",
    find: "        and not claim_blocked(node)",
    replace: "        and True",
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-generation-covers-policy",
    why: "the generation ID must change when the sharing state changes (D-05)",
    file: "api/axiom/envelope.py",
    find: '_digest([blueprint_id, branch_id, branch_revision, destination, policy_revision])[:16]',
    replace: '_digest([blueprint_id, branch_id, branch_revision, destination])[:16]',
    test: "PY api/tests/test_envelope.py",
  },
  {
    id: "W2b-envelope-expiry-client",
    why: "the client must refuse an expired envelope instead of composing from it (D-05)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "  if (!(expected.now < Date.parse(envelope.expires_at))) {",
    replace: "  if (false) {",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "W2b-envelope-destination",
    why: "an envelope issued for one destination must not authorize another (D-05)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "  if (envelope.destination !== expected.destination) {",
    replace: "  if (false) {",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "W2b-permitted-list-authoritative",
    why: "a fact missing from the envelope's permitted list is withheld; absence is not permission (D-05)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "  for (const fact of FACT_IDS) if (!permitted.has(fact)) withheld.add(fact);",
    replace: "  // mutant: the permitted list is not consulted",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "W2b-claim-list-authoritative",
    why: "a claim card the envelope does not list is not named in the printed claims (D-05)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "    claimVisible: (node) => base.claimVisible(node) && claims.has(node.id),",
    replace: "    claimVisible: (node) => base.claimVisible(node),",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "W2b-selection-filter",
    why: "a withheld claim must not come back through the selected-evidence list (D-05)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "claims: chosen.claims.filter((title) => !hidden.has(title))",
    replace: "claims: [...chosen.claims]",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "W2b-print-release-gate",
    why: "the client must treat a server refusal of a prepared print as a refusal (D-05)",
    file: "web/src/api/envelope.ts",
    find: "  if (response.ok) {",
    replace: "  if (response.ok || true) {",
    test: "WEB tests/unit/envelopeClient.test.ts",
  },
  {
    id: "W3a-review-append-only",
    why: "a recorded review is never rewritten; the schema trigger refuses an UPDATE (D-44)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER review_events_no_update BEFORE UPDATE ON review_events",
    replace: "CREATE TRIGGER review_events_no_update BEFORE UPDATE ON review_events WHEN 0",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-assessment-append-only",
    why: "a learner's assessment row is never rewritten; an amendment appends a version (D-46)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER assessments_no_update BEFORE UPDATE ON assessments",
    replace: "CREATE TRIGGER assessments_no_update BEFORE UPDATE ON assessments WHEN 0",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-inconclusive-review",
    why: "inconclusive is a recorded review decision, not a missing one (D-14)",
    file: "api/axiom/proof.py",
    find: '    if decision not in {"accepted", "rejected", "inconclusive"}:',
    replace: '    if decision not in {"accepted", "rejected"}:',
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-inconclusive-trial-review",
    why: "the trial review path accepts an inconclusive decision (D-14)",
    file: "api/axiom/store.py",
    find: '    if decision not in {"verified", "disputed", "inconclusive"}:',
    replace: '    if decision not in {"verified", "disputed"}:',
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-inconclusive-trial-state",
    why: "a standing inconclusive review puts the trial in the inconclusive state (D-14)",
    file: "api/axiom/proof.py",
    find: '    elif any(item["decision"] == "inconclusive" for item in standing):',
    replace: "    elif False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-evidence-required",
    why: "an outcome claim without a linked source version is refused by name (D-54)",
    file: "api/axiom/engagements.py",
    find: "        if kind in OUTCOME_KINDS and not source_id:",
    replace: "        if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-evidence-required-schema",
    why: "the schema itself refuses an outcome artifact with no linked source (D-54)",
    file: "api/axiom/schema.sql",
    find: "    OR evidence_source_id IS NOT NULL),",
    replace: "    OR 1),",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-payment-separate-evidence",
    why: "a payment needs evidence separate from the invoice, enforced in SQL (D-14)",
    file: "api/axiom/schema.sql",
    find: "WHEN NEW.kind IN ('cash_receipt', 'refund') AND EXISTS (",
    replace: "WHEN 0 AND NEW.kind IN ('cash_receipt', 'refund') AND EXISTS (",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-engagement-transition",
    why: "an illegal buyer or career move is refused with the moves that may follow (D-14)",
    file: "api/axiom/engagements.py",
    find: "        if kind not in allowed:",
    replace: "        if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-engagement-transition-schema",
    why: "the schema refuses a skipped engagement step when the application is bypassed (D-14)",
    file: "api/axiom/schema.sql",
    find: "      AND t.to_state = NEW.kind)",
    replace: "      AND t.to_state IS NOT NULL)",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-measurement-prereg",
    why: "a figure is not recorded against a trial that was never preregistered (D-44)",
    file: "api/axiom/proof.py",
    find: '        if gate["basis"] != "synthetic_example" and not gate["preregistered"]:',
    replace: "        if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-assessor-not-learner",
    why: "the assessor is not the learner whose answer is assessed (D-46)",
    file: "api/axiom/assessments.py",
    find: '        if row["learner"] and same_person(',
    replace: '        if False and same_person(',
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-protocol-amend-reference",
    why: "a second assessment of a case names the one it supersedes (D-68)",
    file: "api/axiom/protocol.py",
    find: "        if supersedes is None and current is not None:",
    replace: "        if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W3a-protocol-consent",
    why: "evidence is shareable only where consent is granted (D-68)",
    file: "api/axiom/protocol.py",
    find: '    if payload["evidence_visibility"] == "shareable" and payload["consent"] != "granted":',
    replace: "    if False:",
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "R1-1-routed-eligibility",
    why: "a routed run reads the baseline's contract terms from the baseline, not from the candidate (R1-1)",
    file: "web/src/domain/routedRun.ts",
    find: "      nodes: baseline.nodes, edges: baseline.edges,\n      ...contractTermsOf(baseline.nodes, baselineCurrency),",
    replace: "      nodes: candidate.nodes, edges: candidate.edges,\n      ...contractTermsOf(candidate.nodes, baselineCurrency),",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R1-1-routed-undetermined",
    why: "a routed run with any eligibility reason records no left/right verdict (R1-1)",
    file: "web/src/domain/routedRun.ts",
    find: "    if (comparable) {",
    replace: "    if (comparison !== null) {",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R1-2-step-range",
    why: "a step above the engine's one-day range is named by the compiler, not thrown by the engine (R1-2)",
    file: "web/src/domain/routedProjection.ts",
    find: "  if (!Number.isInteger(data.activeSeconds) || data.activeSeconds > ROUTED_MAX_STEP_SECONDS) {",
    replace: "  if (!Number.isInteger(data.activeSeconds)) {",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R1-2-engine-net",
    why: "anything the engine refuses becomes a named diagnostic, never a throw in simulateRouted (R1-2)",
    file: "web/src/domain/routedProjection.ts",
    find: "    compileRouted(spec);",
    replace: "    void spec;",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R1-5-fingerprint-required",
    why: "a freeze without the displayed fingerprint is refused unless the client declares it is legacy (R1-5 / D-02)",
    file: "api/axiom/store.py",
    find: "    if expected_input_fingerprint is None and not legacy_unchecked:",
    replace: "    if False:",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R1-5-stale-check-recorded",
    why: "a legacy freeze records that its stale check was skipped (R1-5 / D-02)",
    file: "api/axiom/store.py",
    find: "        \"stale_check\": \"checked\" if expected_input_fingerprint is not None else \"unchecked\",",
    replace: "        \"stale_check\": \"checked\",",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R1-6-unknown-pool-total",
    why: "a pool whose load is unknown makes the loop's total minutes unknown, not smaller (R1-6)",
    file: "web/src/domain/loop.ts",
    find: "    if (ticks === null || ticks === undefined) return null;",
    replace: "    if (ticks === null || ticks === undefined) continue;",
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "R1-6-unknown-never-dominates",
    why: "an unknown time neither dominates nor is dominated in the loop (R1-6)",
    file: "web/src/domain/loop.ts",
    find: "  if (held.minutes === null || candidate.minutes === null) return false;",
    replace: "  if (held.minutes === null || candidate.minutes === null) return true;",
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "R1-9-invalid-encoding",
    why: "a staged file that is not UTF-8 is a 422 invalid_import, not a 500 (R1-9)",
    file: "api/axiom/store.py",
    find: "    except UnicodeDecodeError as error:",
    replace: "    except LookupError as error:",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R1-9-release-claim",
    why: "a refused commit releases its claim so the stage is not wedged (R1-9)",
    file: "api/axiom/store.py",
    find: "        _release_claim(db, staging_id, digest)\n        raise",
    replace: "        pass\n        raise",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R1-10-failed-call-usage",
    why: "a failed call settles at the usage it reported, not the full reservation (R1-10)",
    file: "api/axiom/actions.py",
    find: "                charged = reported_failure",
    replace: "                charged = amount",
    test: "PY api/tests/test_actions.py",
  },
  {
    id: "R1-11-exact-contribution",
    why: "contribution is compared as BigInt so two amounts above 2^53 one cent apart do not tie (R1-11)",
    file: "web/src/domain/evaluateCandidate.ts",
    find: "  if (metric === \"weekly_contribution_delta\") return exactInteger(side.contributionCents);",
    replace: "  if (metric === \"weekly_contribution_delta\") return side.contributionCents == null ? null : BigInt(Number(side.contributionCents));",
    test: "WEB tests/unit/evaluateCandidate.test.ts",
  },
  {
    id: "R1-12-sub-cent-underflow",
    why: "a price below the cent is fractional however small, not an underflow to 0.00 (R1-12)",
    file: "api/axiom/imports/rows.py",
    find: "        if isinstance(exp, int) and exp + trailing < -exponent:",
    replace: "        if isinstance(exp, int) and exp + trailing < -999999999:",
    test: "PY api/tests/test_import_integrity.py",
  },
  {
    id: "R1-4-release-timeout",
    why: "the print release check is bounded; a hung check is print_unverified (R1-4)",
    file: "web/src/api/envelope.ts",
    find: "      signal: controller.signal,",
    replace: "      signal: undefined,",
    test: "WEB tests/unit/envelopeClient.test.ts",
  },
  {
    id: "R1-15-baseline-only-split",
    why: "a baseline-only split is named, not answered with a routed-week/1 dead end (R1-15)",
    file: "api/axiom/store.py",
    find: "    if engine_version == replay.SERIAL_ENGINE and candidate_split:",
    replace: "    if engine_version == replay.SERIAL_ENGINE and (candidate_split or _has_split(baseline_graph)):",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "R1-16-case-counts",
    why: "an uncomputable routed board still sends its class counts as the case set (R1-16)",
    file: "web/src/domain/routedProjection.ts",
    find: "    (count) => typeof count === \"number\" && Number.isInteger(count) && count >= 0,",
    replace: "    (count) => typeof count === \"number\",",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R1-17-term-whitespace-web",
    why: "free-text contract terms strip the shared whitespace set, not trim() (R1-17)",
    file: "web/src/domain/comparisonBoundary.ts",
    find: "  const text = value.replace(TERM_EDGE, \"\");",
    replace: "  const text = value.trim();",
    test: "WEB tests/unit/compare.test.ts",
  },
  {
    id: "R1-17-term-whitespace-api",
    why: "the API strips the same whitespace set as the screen, not str.strip() (R1-17)",
    file: "api/axiom/store.py",
    find: "    text = value.strip(TERM_WHITESPACE)",
    replace: "    text = value.strip()",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R1-5-legacy-disabled",
    why: "a request flag alone cannot skip the stale check: the server must allow legacy_unchecked (R1-5)",
    file: "api/axiom/routes.py",
    find: "    if payload.legacy_unchecked and not request.app.state.settings.allow_legacy_unchecked:",
    replace: "    if payload.legacy_unchecked and False:",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R1-5-stale-label",
    why: "a run frozen without the stale check never reads as plain verified (R1-5)",
    file: "web/src/domain/historicalRun.ts",
    find: "  const skipped = staleCheck === \"unchecked\" ? \" · stale check skipped\" : \"\";",
    replace: "  const skipped = staleCheck === \"unchecked\" ? \"\" : \"\";",
    test: "WEB tests/unit/historicalRun.test.ts",
  },
  {
    id: "R1-10-bad-answer-usage",
    why: "an answer that parses badly still settles at the usage it reported (R1-10)",
    file: "api/axiom/actions.py",
    find: "            failed_usage = error.usage if isinstance(error, ProviderCallError) else call_usage",
    replace: "            failed_usage = error.usage if isinstance(error, ProviderCallError) else None",
    test: "PY api/tests/test_actions.py",
  },
  {
    id: "R2-1-sweep-digested",
    why: "a serial run's verified digest covers its sweep from policy /4 (R2-1)",
    file: "api/axiom/replay.py",
    find: "    if engine_version == SERIAL_ENGINE and digests_sweep(policy):",
    replace: "    if engine_version == SERIAL_ENGINE and not digests_sweep(policy):",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "R2-1-sweep-replayed",
    why: "the replay entry computes the sweep from the snapshots instead of leaving it to the screen (R2-1)",
    file: "web/src/replay/entry.ts",
    find: "    sweep: sweepRecord(sweep),",
    replace: "    sweep: undefined as never,",
    test: "WEB tests/unit/replaySweep.test.ts",
  },
  {
    id: "R2-2-effective-values",
    why: "every reader of a trial sees the amended value, the original under its own name (R2-2)",
    file: "api/axiom/store.py",
    find: "    current = {key: effective.get(key, originals[key]) for key in FROZEN_AFTER_START}",
    replace: "    current = {key: originals[key] for key in FROZEN_AFTER_START}",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R2-2-gate-effective",
    why: "the evidence gate reads the amended preregistration (R2-2)",
    file: "api/axiom/proof.py",
    find: "        str(amended.get(key, trial[key]) or \"\").strip() for key in PREREGISTRATION_FIELDS",
    replace: "        str(trial[key] or \"\").strip() for key in PREREGISTRATION_FIELDS",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R2-2-amend-reason",
    why: "an amendment without a reason cannot be sent from the panel (R2-2)",
    file: "web/src/domain/trialAmendments.ts",
    find: "  if (!input.reason.trim()) return \"Say why the field is changing; an amendment without a reason is refused.\";",
    replace: "  if (input.reason === null) return \"Say why the field is changing; an amendment without a reason is refused.\";",
    test: "WEB tests/unit/trialAmendments.test.ts",
  },
  {
    id: "R2-3-routed-tradeoff",
    why: "better on one measure and worse on another is a trade-off, not a winner (R2-3)",
    file: "web/src/domain/routedRun.ts",
    find: "  if (better.length > 0 && worse.length > 0) {",
    replace: "  if (better.length > 0 && worse.length > 0 && false) {",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R2-3-routed-contribution-unknown",
    why: "a contribution known on one side only leaves the verdict undetermined (R2-3)",
    file: "web/src/domain/routedRun.ts",
    find: "      measures.push({ name: \"weekly contribution\", outcome: \"unknown\" });",
    replace: "      measures.push({ name: \"weekly contribution\", outcome: \"equal\" });",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R2-3-routed-other-pools",
    why: "another pool's minutes count at the same completions (R2-3)",
    file: "web/src/domain/routedRun.ts",
    find: "      measures.push({ name: id + \" minutes\", outcome: order(after, before, false) });",
    replace: "      measures.push({ name: id + \" minutes\", outcome: id === comparison.pool ? order(after, before, false) : \"equal\" });",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R2-4-migration-converge",
    why: "a migration another process already went past converges instead of raising (R2-4)",
    file: "api/axiom/db.py",
    find: "        if current >= target:",
    replace: "        if current == target:",
    test: "PY api/tests/test_migration_atomicity.py",
  },
  {
    id: "R2-5-claim-ttl",
    why: "an expired commit claim no longer blocks cancel, preview or another mapping (R2-5)",
    file: "api/axiom/store.py",
    find: "    return ((now or datetime.now(timezone.utc)) - taken).total_seconds() > CLAIM_TTL_SECONDS",
    replace: "    return bool(taken) and False",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R2-6-loser-receipt",
    why: "the loser of two identical commits is answered from the receipt (R2-6)",
    file: "api/axiom/store.py",
    find: "        if isinstance(failure, ApiProblem) and failure.code == \"already_committed\":",
    replace: "        if isinstance(failure, ApiProblem) and failure.code == \"no_such_code\":",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R2-6-owned-claim",
    why: "a commit that did not take the claim never releases it (R2-6)",
    file: "api/axiom/store.py",
    find: "        if owned:",
    replace: "        if owned or not owned:",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R2-8-ineligible-count",
    why: "the one-sided preference states the ineligible count beside the unknowns (R2-8)",
    file: "web/src/domain/sweep.ts",
    find: "      result.ineligible > 0 ? `${result.ineligible} value(s) are ineligible` : null,",
    replace: "      result.ineligible < 0 ? `${result.ineligible} value(s) are ineligible` : null,",
    test: "WEB tests/unit/sweep.test.ts",
  },
  {
    id: "R2-9-delta-exact",
    why: "a money delta is exact above 2^53 (R2-9)",
    file: "web/src/domain/compare.ts",
    find: "    const exact = BigInt(right) - BigInt(left);",
    replace: "    const exact = BigInt(Number(right) - Number(left));",
    test: "WEB tests/unit/compare.test.ts",
  },
  {
    id: "R2-10-release-bound",
    why: "the print-release bound stays armed while a refusal body is read (R2-10)",
    file: "web/src/api/envelope.ts",
    find: "  if (response.ok) {",
    replace: "  clearTimeout(timer);\n  if (response.ok) {",
    test: "WEB tests/unit/envelopeClient.test.ts",
  },
  {
    id: "R2-11-own-volume",
    why: "a baseline answers for its own requested volume (R2-11)",
    file: "web/src/domain/routedRun.ts",
    find: "  const baselineRequested = baselineUnits ?? 0;",
    replace: "  const baselineRequested = baselineUnits ?? candidateUnits ?? 0;",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "R2-11-own-route",
    why: "a serial baseline must project its own route to be comparable (R2-11)",
    file: "web/src/domain/routedRun.ts",
    find: "  const baselineProjection = baselineRouted",
    replace: "  const baselineProjection = !baselineRouted ? { result: true as never } : baselineRouted",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "W3b-golden-bridge",
    why: "the cash bridge subtracts the external cost: 2,400 - 300 - 450 = 1,650 (D-73)",
    file: "api/axiom/ledger.py",
    find: "    net = cash - refunded - costs",
    replace: "    net = cash - refunded + costs",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-golden-labor",
    why: "imputed labour is subtracted after the cash bridge, never inside it: 1,650 - 1,000 = 650 (D-73)",
    file: "api/axiom/ledger.py",
    find: "            net - labor,",
    replace: "            net + labor,",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-cost-evidence",
    why: "an external cost cites a source version; a typed cost is refused by name (D-73)",
    file: "api/axiom/ledger.py",
    find: "        if not source_id and not (amount == 0 and supersedes):",
    replace: "        if False:",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-cost-evidence-schema",
    why: "the schema itself refuses an external cost with no linked source version (D-73)",
    file: "api/axiom/schema.sql",
    find: "    AND (evidence_source_id IS NOT NULL OR (amount_minor = '0' AND supersedes_id IS NOT NULL)))),",
    replace: "    AND (1 OR (amount_minor = '0' AND supersedes_id IS NOT NULL)))),",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-labor-derived-schema",
    why: "the labour amount must equal minutes times the rate; it cannot be typed (D-73)",
    file: "api/axiom/schema.sql",
    find: "    AND CAST(amount_minor AS INTEGER) = (labor_minutes * labor_rate_minor_per_hour + 30) / 60)),",
    replace: "    AND 1)),",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-integer-money",
    why: "money is whole minor units; a fraction is a 422, never rounded (D-73)",
    file: "api/axiom/ledger.py",
    find: "    if \".\" in text or text.startswith(\"-\") or len(text) > digits:",
    replace: "    if False:",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-labor-rounding",
    why: "derived labour is integer arithmetic with half a minor unit rounded up (D-73)",
    file: "api/axiom/ledger.py",
    find: "    return (minutes * rate_minor_per_hour + 30) // 60",
    replace: "    return (minutes * rate_minor_per_hour) // 60",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-correction-supersedes",
    why: "a correction replaces the entry it names in the totals and the earlier row stays (D-73)",
    file: "api/axiom/ledger.py",
    find: "            \"current\": successor is None,\n            \"superseded_by\": successor,",
    replace: "            \"current\": True,\n            \"superseded_by\": successor,",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-correction-reason",
    why: "a correction states why it replaces the earlier entry (D-73)",
    file: "api/axiom/ledger.py",
    find: "    if supersedes and not reason:",
    replace: "    if False:",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-ledger-append-only",
    why: "a ledger entry is never rewritten; the schema trigger refuses an UPDATE (D-73)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE ON ledger_entries",
    replace: "CREATE TRIGGER ledger_entries_no_update BEFORE UPDATE ON ledger_entries WHEN 0",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-payer-opens-experiment",
    why: "a changed payer opens a separate buyer experiment (D-39)",
    file: "api/axiom/offers.py",
    find: "        payer_key, unit_key = _key(payer), _key(unit)",
    replace: "        payer_key, unit_key = 'any', _key(unit)",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-fee-adds-zero",
    why: "a proposed fee adds nothing to recorded collections; only cash and refund rows do (D-39)",
    file: "api/axiom/offers.py",
    find: "            \"WHERE engagement_id=? AND kind IN ('cash_receipt','refund') AND synthetic = 0\",",
    replace: "            \"WHERE engagement_id=? AND kind IN ('cash_receipt','refund','invoice') AND synthetic = 0\",",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "W3b-offer-stub-terms",
    why: "a three-character stub is not an offer term (D-39)",
    file: "api/axiom/offers.py",
    find: "    if len(text) < MIN_TERM_CHARS or text.lower() in _PLACEHOLDERS:",
    replace: "    if len(text) < 3:",
    test: "PY api/tests/test_value_ledger.py",
  },
  {
    id: "M4.3-required-fields-stub",
    why: "a three-character or placeholder stub is not an offer term (D-39)",
    file: "web/src/domain/offers.ts",
    find: "  return text.length >= minChars && !PLACEHOLDERS.has(text.toLowerCase());",
    replace: "  return text.length >= 3;",
    test: "WEB tests/unit/offers.test.ts",
  },
  {
    id: "W3c-provider-envelope",
    why: "a withdrawn or blocked card is dropped from the provider packet by the provider envelope (D-55)",
    file: "api/axiom/actions.py",
    find: "    nodes = [node for node in nodes if str(node.get(\"id\")) not in blocked_cards]",
    replace: "    nodes = [node for node in nodes]",
    test: "PY api/tests/test_review_drawer.py",
  },
  {
    id: "W3c-withdrawal-leaves-envelopes",
    why: "a withdrawn claim leaves the markdown, print and provider envelopes (D-55)",
    file: "api/axiom/envelope.py",
    find: "        and node[\"id\"] not in withdrawn_claims\n",
    replace: "        and True\n",
    test: "PY api/tests/test_review_drawer.py",
  },
  {
    id: "W3c-withdrawal-append-only",
    why: "a withdrawal is never rewritten; the schema trigger refuses an UPDATE (D-55)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER withdrawals_no_update BEFORE UPDATE ON withdrawals",
    replace: "CREATE TRIGGER withdrawals_no_update BEFORE UPDATE ON withdrawals WHEN 0",
    test: "PY api/tests/test_review_drawer.py",
  },
  {
    id: "W3c-empty-state-search",
    why: "an outcome search with no match says \"no matching field outcomes\" (D-45)",
    file: "api/axiom/outcomes.py",
    find: "NO_MATCH = \"no matching field outcomes\"",
    replace: "NO_MATCH = \"no results\"",
    test: "PY api/tests/test_outcome_search.py",
  },
  {
    id: "R3-1-stale-artifact-refused",
    why: "a built artifact that is not the version the API pins is a 503 with no run written, never a recorded mismatch (R3-1)",
    file: "api/axiom/replay.py",
    find: "    if found != RUNNER_VERSION:",
    replace: "    if found is None:",
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "R3-2-amended-by-required",
    why: "an amendment names who made it; a blank name is a 422 (R3-2)",
    file: "api/axiom/store.py",
    find: "        if not str(entry.get(\"amended_by\") or \"\").strip():",
    replace: "        if False:",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R3-2-after-data-mark",
    why: "an authority or threshold amended once data or a verdict exists is stored as amended after data (R3-2)",
    file: "api/axiom/store.py",
    find: "                    1 if field in AMENDED_AFTER_DATA_FIELDS and (has_data or has_verdict) else 0,",
    replace: "                    0,  # mutant: never marked",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R3-2-bar-frozen-after-verdict",
    why: "the threshold and the comparison method cannot be amended once a verdict exists (R3-2)",
    file: "api/axiom/store.py",
    find: "        if has_verdict:\n            frozen = [",
    replace: "        if False and has_verdict:\n            frozen = [",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R3-4-preview-keeps-claim-clock",
    why: "previewing a stage must not refresh updated_at while a claim is set, or a dead claim looks alive again (R3-4)",
    file: "api/axiom/store.py",
    find: "            \"updated_at=CASE WHEN claim IS NULL THEN ? ELSE updated_at END \"",
    replace: "            \"updated_at=? \"",
    test: "PY api/tests/test_staged_durability.py",
  },
  {
    id: "R3-7-policy-carried-over",
    why: "a replay keeps the policy version the freeze recorded, like the contract resolution and stale check (R3-7)",
    file: "api/axiom/store.py",
    find: "            if \"policy_version\" in previous",
    replace: "            if False and \"policy_version\" in previous",
    test: "PY api/tests/test_decision_runs.py",
  },
  {
    id: "W3d-denominator-non-returns",
    why: "a person due for a return who did not come back stays in the retention denominator (D-47, UX-12)",
    file: "api/axiom/field.py",
    find: "        due += 1  # a non-return is still due: it stays in the denominator",
    replace: "        due += 0 if nonreturn and not attempts else 1",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "W3d-no-auto-outcome",
    why: "a transfer attempt with no graded assessment is 'not graded', never filled in as a pass (D-47)",
    file: "api/axiom/field.py",
    find: "    elif standing is None:\n        result = \"not graded\"",
    replace: "    elif standing is None:\n        result = \"passed\"",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "W3d-usability-overclaim",
    why: "a usability session cannot log 'completed' beyond what its five task rows show (D-70)",
    file: "api/axiom/field.py",
    find: "        if not started_unaided or any(results.get(key) != \"completed\" for key in TASK_KEYS):",
    replace: "        if started_unaided is None:",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "W3d-pass-needs-binding-constraint",
    why: "a first-day pass is re-read from the marks: 4/5 unaided and the binding constraint (D-47)",
    file: "api/axiom/field.py",
    find: "    passed = len(unaided) >= PASS_THRESHOLD and binding",
    replace: "    passed = len(unaided) >= PASS_THRESHOLD and True",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "W3d-append-only-session",
    why: "a first-day session record is never rewritten; the schema trigger refuses an UPDATE (D-47)",
    file: "api/axiom/schema.sql",
    find: "CREATE TRIGGER field_first_day_no_update BEFORE UPDATE ON field_first_day",
    replace: "CREATE TRIGGER field_first_day_no_update BEFORE UPDATE ON field_first_day WHEN 0",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "W3d-consent-required",
    why: "no session is recorded for a participant whose consent is not recorded as granted (D-24, D-47)",
    file: "api/axiom/field.py",
    find: "    if row[\"consent\"] != \"granted\":",
    replace: "    if row[\"consent\"] == \"unreachable\":",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "R4-1-recheck-no-runner-503",
    why: "a recheck with no runner built is a 503 that writes nothing; it never turns a verified run into historical_unverified (R4-1)",
    file: "api/axiom/store.py",
    find: "    if replay.SUPPORTED_ENGINES.get(row[\"engine_version\"], False) and not replay.available():",
    replace: "    if False and not replay.available():",
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "R4-1-recheck-history",
    why: "a recheck is a new verification event: the status it replaces stays readable in history (R4-1)",
    file: "api/axiom/store.py",
    find: "    verification[\"history\"] = [",
    replace: "    verification[\"history_removed\"] = [",
    test: "PY api/tests/test_run_integrity.py",
  },
  {
    id: "R4-2-names-in-patterns",
    why: "the people named on amendments, observations and reviews stay out of a transferable pattern (R4-2)",
    file: "api/axiom/outcomes.py",
    find: "        values.append(amendment[\"amended_by\"])",
    replace: "        values.append(None)",
    test: "PY api/tests/test_outcomes.py",
  },
  {
    id: "R4-3-normalized-backfill",
    why: "migration 031 compares the first 19 characters of both timestamp formats (R4-3)",
    file: "api/axiom/migrations/031_amendment_after_data_normalized.sql",
    find: "              AND substr(o.recorded_at, 1, 19) <= substr(trial_amendments.amended_at, 1, 19))",
    replace: "              AND o.recorded_at <= trial_amendments.amended_at)",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R5-1-physical-line",
    why: "a record's start line is the physical line after the previous record ended, not its ordinal (R5-1)",
    file: "api/axiom/imports/csv_reader.py",
    find: "        start = previous_end + 1",
    replace: "        start = record + 1",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-2-commit-refuses-empty",
    why: "a zero-eligible cohort previews but cannot be accepted: 422 no_eligible_cases (R5-2)",
    file: "api/axiom/imports/batches.py",
    find: "    if int(preview[\"totals\"][\"imported\"]) == 0:",
    replace: "    if False:",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-2-preview-not-refused",
    why: "a file with no eligible row is still previewed with its problems (R5-2)",
    file: "api/axiom/imports/mapping.py",
    find: "    warnings: list[str] = []\n    if counts[\"imported\"] == 0:",
    replace: "    warnings: list[str] = []\n    if counts[\"imported\"] == 0:\n        raise MappingProblem(\"No row survived normalization; check the case-key column.\")\n    if counts[\"imported\"] == 0:",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-3-reviewer-not-patchable",
    why: "a trial PATCH cannot carry a reviewer; reviewers come only through the review endpoint (R5-3)",
    file: "api/axiom/store.py",
    find: "    if \"reviewer\" in payload or \"review_note\" in payload:",
    replace: "    if False:",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R5-5-negative-price",
    why: "a negative price is quarantined with a named reason (R5-5)",
    file: "api/axiom/imports/rows.py",
    find: "            elif price is not None and price < 0:",
    replace: "            elif False:",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-6-extra-columns",
    why: "a record longer than the header is quarantined as extra_columns, never silently truncated (R5-6)",
    file: "api/axiom/imports/rows.py",
    find: "        if record.width > len(header):",
    replace: "        if False:",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-8-stage-notebook-scope",
    why: "a stage is read through its own notebook only (R5-8)",
    file: "api/axiom/store.py",
    find: "    if row is None or (blueprint_id is not None and row[\"blueprint_id\"] != blueprint_id):\n        raise ApiProblem(404, \"not_found\", \"That staged import does not exist.\")\n    _cleanup_stage_file(row)",
    replace: "    if row is None:\n        raise ApiProblem(404, \"not_found\", \"That staged import does not exist.\")\n    _cleanup_stage_file(row)",
    test: "PY api/tests/test_import_round5.py",
  },
  {
    id: "R5-11-same-request-data",
    why: "an observation in the same request counts as data for that request's amendments (R5-11)",
    file: "api/axiom/store.py",
    find: "        has_data = _trial_has_data(connection, trial_id) or brings_data",
    replace: "        has_data = bool(_trial_has_data(connection, trial_id))",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R5-11-same-request-verdict",
    why: "a verdict in the same request freezes the bar that request amends (R5-11)",
    file: "api/axiom/store.py",
    find: "        has_verdict = _trial_has_verdict(connection, row) or brings_verdict",
    replace: "        has_verdict = bool(_trial_has_verdict(connection, row))",
    test: "PY api/tests/test_trials.py",
  },
  {
    id: "R4-5-refresh-margin",
    why: "the preview re-reads a margin before the envelope runs out (R4-5)",
    file: "web/src/domain/outwardEnvelope.ts",
    find: "    return Math.max(MIN_ENVELOPE_REFRESH_MS, Math.round(usable - margin));",
    replace: "    return Math.max(MIN_ENVELOPE_REFRESH_MS, usable + 0 * margin);",
    test: "WEB tests/unit/outwardEnvelope.test.ts",
  },
  {
    id: "R4-4-tie-names-compared",
    why: "a routed tie names only the measures it compared (R4-4)",
    file: "web/src/domain/routedRun.ts",
    find: "    const shift = caseShiftSentence(old, now, measures.map((measure) => measure.name));",
    replace: "    const shift = caseShiftSentence(old, now, [\"released cases\", \"minutes\", \"contribution\"]);",
    test: "WEB tests/unit/routedRun.test.ts",
  },
  {
    id: "W4a1-panel-replaces",
    why: "opening a second panel replaces the first; a panel never stacks over another (UX-02)",
    file: "web/src/state/workspace.ts",
    find: "    set(() => ({",
    replace: "    set((state) => state.panel ? state : ({",
    test: "WEB tests/unit/workspace.test.ts",
  },
  {
    id: "W4a1-return-focus-invoker",
    why: "closing a panel returns focus to the control that opened it (UX-02)",
    file: "web/src/shell/PanelHost.tsx",
    find: "        target.focus();",
    replace: "        void target;",
    test: "WEB tests/unit/panelHost.test.tsx",
  },
  {
    id: "W4a1-invoker-fallback",
    why: "when focus was on nothing at open, focus returns to the invoker the descriptor names (UX-02)",
    file: "web/src/shell/PanelHost.tsx",
    find: "for (const target of [previous, invoker, fallback])",
    replace: "for (const target of [previous, null, fallback])",
    test: "WEB tests/unit/panelHost.test.tsx",
  },
  {
    id: "R6-1-backfill-lines",
    why: "an event stored before 031 recovers its physical lines from the immutable source by record ordinal (R6-1)",
    file: "api/axiom/store.py",
    find: "        by_ordinal = {record.record: record for record in records}",
    replace: "        by_ordinal: dict = {}",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-1-backfill-verified",
    why: "a backfill is accepted only when the record names the same case the event kept (R6-1)",
    file: "api/axiom/store.py",
    find: "            if (record.row.get(case_column) or \"\").strip() != event[\"case_key\"]:",
    replace: "            if False:",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-1-record-count-caveat",
    why: "a locator that counts records says so in its label (R6-1)",
    file: "web/src/domain/importLocator.ts",
    find: "  if (range.legacy) return `${where} (${RECORD_COUNT_LABEL})`;",
    replace: "  if (range.legacy) return where;",
    test: "WEB tests/unit/importLocator.test.ts",
  },
  {
    id: "R6-2-event-order",
    why: "the trace and the edges order by the normalized instant, not the raw timestamp text (R6-2)",
    file: "api/axiom/store.py",
    find: "            item[\"instant\"] or 0,",
    replace: "            item[\"recorded_at\"] or \"\",",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-2-sequence-order",
    why: "edges are sorted by instant and record ordinal, never by the locator text (R6-2)",
    file: "api/axiom/imports/sequences.py",
    find: "                row[\"instant\"] or 0,",
    replace: "                row[\"row_locator\"],",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-2-legacy-instant",
    why: "an event stored without an instant is ordered from its raw cell and the import's own mapping (R6-2)",
    file: "api/axiom/store.py",
    find: "            instant = instant_of_cell(row[\"recorded_at\"], time_format, time_zone)",
    replace: "            instant = None",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-2-store-instant",
    why: "a new event stores its normalized UTC instant (R6-2)",
    file: "api/axiom/imports/events.py",
    find: "                    recorded_instant=instant_us(item.timestamp) if item.timestamp else None,",
    replace: "                    recorded_instant=None,",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-3-csv-error-422",
    why: "a csv.Error mid-file is a CsvProblem (422) naming the cause, not a 500 (R6-3)",
    file: "api/axiom/imports/csv_reader.py",
    find: "            raise _csv_problem(error, previous_end + 1) from error",
    replace: "            raise error  # unmapped csv.Error",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-3-lone-cr",
    why: "a bare carriage return ends a line (R6-3)",
    file: "api/axiom/imports/csv_reader.py",
    find: "    text = normalize_text(text)\n",
    replace: "    text = text  # not normalized\n",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-4-bom-quoted-header",
    why: "a leading byte-order mark is dropped before parsing so a quoted first header stays quoted (R6-4)",
    file: "api/axiom/imports/csv_reader.py",
    find: "    if text.startswith(\"\\ufeff\"):",
    replace: "    if False:",
    test: "PY api/tests/test_import_round6.py",
  },
  {
    id: "R6-5-earlier-runner",
    why: "a routed run that differs only in keys a later runner changed is not reported as a mismatch (R6-5)",
    file: "api/axiom/replay.py",
    find: "        if later is not None and differing and set(differing) <= later:",
    replace: "        if False:",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "R6-6-recheck-cas",
    why: "a recheck writes only if the evidence it read is still the stored evidence (R6-6)",
    file: "api/axiom/store.py",
    find: "                   WHERE id=? AND verification_status=? AND verification_json IS ?\"\"\",",
    replace: "                   WHERE id=? AND ? IS NOT NULL AND ? IS NOT 1\"\"\",",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "M3.3-declared-order",
    why: "the routed projection replays the card's declared arrival order",
    file: "web/src/domain/routedProjection.ts",
    find: "    order: observedCases ? \"observed\" : (decision.data.order ?? \"standard_first\"),",
    replace: "    order: \"standard_first\",",
    test: "WEB tests/unit/routedProjection.test.ts",
  },
  {
    id: "M0.2-edge-handles",
    why: "an omitted flow handle is stored as the declared port, so a saved graph is computable",
    file: "api/axiom/graph.py",
    find: "        self.sourceHandle = self.sourceHandle or default_source",
    replace: "        self.sourceHandle = self.sourceHandle  # left null",
    test: "PY api/tests/test_graph_handles.py",
  },
  {
    id: "M4.2-authority-denial",
    why: "a claim that denies release authority is not read as a grant",
    file: "web/src/domain/mechanisms.ts",
    find: "    if (AUTHORITY_DENIALS.test(text)) continue;",
    replace: "    if (false) continue;",
    test: "WEB tests/unit/mechanisms.test.ts",
  },
  {
    id: "M5.3-fallback-useful",
    why: "a template fallback is not a useful reviewed result",
    file: "api/axiom/evaluation.py",
    find: "            and not self.fallback",
    replace: "            and True",
    test: "PY api/tests/test_label_sheet.py",
  },
  {
    id: "W7c-friction-surrogate",
    why: "an unpaired surrogate is refused before sqlite can raise a 500",
    file: "api/axiom/friction.py",
    find: "    if any(\"\\ud800\" <= character <= \"\\udfff\" for character in value):",
    replace: "    if False:",
    test: "PY api/tests/test_friction_records.py",
  },
  {
    id: "M3.3-work-id-pool",
    why: "a pool card with no resourceId is still found by its own id",
    file: "web/src/domain/layers.ts",
    find: "          node.data.family === \"constraint\" && (node.data.resourceId ?? node.id) === poolKey,",
    replace: "          node.data.family === \"constraint\" && node.data.resourceId === poolKey,",
    test: "WEB tests/unit/layers.test.ts",
  },
  {
    id: "M8.3-restored-read",
    why: "the restore checks read the restored copy, not the upgraded one",
    file: "api/axiom/drills.py",
    find: "        and restored[\"expected\"][\"quote_present\"] is True",
    replace: "        and True",
    test: "PY api/tests/test_drills.py",
  },
  {
    id: "W7c-friction-dedupe",
    why: "an identical information purchase is stored and ranked once",
    file: "api/axiom/store.py",
    find: "        if key in seen:\n            continue",
    replace: "        if False:\n            continue",
    test: "PY api/tests/test_friction_records.py",
  },
  {
    id: "W7c-conflict-two-sources",
    why: "a conflict needs two sources, not two numbers in one source",
    file: "api/axiom/fixtures.py",
    find: "            if not first_source or not second_source or same_version:",
    replace: "            if False:",
    test: "PY api/tests/test_evaluation_corpus.py",
  },
  {
    id: "M5.3-paired-useful",
    why: "the paired table reads a measure\u2019s useful property, not its __dict__",
    file: "api/axiom/paired.py",
    find: "        row = measure if isinstance(measure, dict) else measure.as_record()",
    replace: "        row = measure if isinstance(measure, dict) else measure.__dict__",
    test: "PY api/tests/test_paired.py",
  },
  {
    id: "W7c-friction-permission",
    why: "a friction record cannot be written without naming who permitted it",
    file: "api/axiom/store.py",
    find: "    if not isinstance(permitted_by, str) or not permitted_by.strip():",
    replace: "    if False:",
    test: "PY api/tests/test_friction_records.py",
  },
  {
    id: "R6-6-history-status",
    why: "a history entry's status is the run's status, never the stored evidence label (R6-6)",
    file: "api/axiom/store.py",
    find: "            \"status\": row[\"verification_status\"],\n            **(",
    replace: "            \"status\": earlier.get(\"status\") or row[\"verification_status\"],\n            **(",
    test: "PY api/tests/test_routed_runs.py",
  },
  {
    id: "W8d-budget-refusal-passes",
    why: "a budget refusal with no sourced willingness to buy opens a demand question, never a pass",
    file: "web/src/domain/stress.ts",
    find: '        status = "blocked_pending_evidence";\n        reason =\n          "blocked pending evidence: " +',
    replace: '        status = "passed";\n        reason =\n          "blocked pending evidence: " +',
    test: "WEB tests/unit/stress.test.ts",
  },
  {
    id: "W8d-loop-ignores-hard-scenarios",
    why: "the loop runs its declared hard stress scenarios on every candidate, so a failing one retires it",
    file: "web/src/domain/loop.ts",
    find: '    const failed = report.outcomes.find((outcome) => outcome.status === "failed");\n    if (failed) {\n      return {\n        reason: "hard failure: "',
    replace: '    const failed = report.outcomes.find((outcome) => outcome.status === "ignored");\n    if (failed) {\n      return {\n        reason: "hard failure: "',
    test: "WEB tests/unit/loop.test.ts",
  },
  {
    id: "W8d-panel-drops-hard-scenarios",
    why: "the loop screen passes the board's hard scenarios to the loop, so a retirement is reachable there",
    file: "web/src/panels/LoopPanel.tsx",
    find: "    hardScenarios: declaredHardScenarios(nodes),\n    decisiveEvidence: declaredDecisiveEvidence(nodes),\n    honorProtectedGates: true,\n    budget: RUN_BUDGET,",
    replace: "    hardScenarios: [],\n    decisiveEvidence: declaredDecisiveEvidence(nodes),\n    honorProtectedGates: true,\n    budget: RUN_BUDGET,",
    test: "WEB tests/unit/loopPanel.test.tsx",
  },
  {
    id: "W8e-legacy-amount-observed",
    why: "a legacy free-text amount (\"saved $2,000\") is a historical report, never an observed result",
    file: "api/axiom/proof.py",
    find: '            state = "historical_report"',
    replace: '            state = "observed"',
    test: "PY api/tests/test_proof.py",
  },
  {
    id: "W8e-export-drops-synthetic-label",
    why: "every export of a synthetic case leads its subtitle with the synthetic label",
    file: "web/src/domain/documents.ts",
    find: "    subtitle: facts.synthetic ? `${SYNTHETIC_LABEL} \u00b7 ${stamp}` : stamp,",
    replace: "    subtitle: stamp,",
    test: "WEB tests/unit/syntheticLabel.test.ts",
  },
  {
    id: "W8e-unreviewed-column-leaks",
    why: "the shareable projection holds only the columns the operator reviewed as shareable",
    file: "api/axiom/imports/projection.py",
    find: '    return [name for name in header if mapping.column_scopes.get(name) == "shareable"]',
    replace: "    return list(header)",
    test: "PY api/tests/test_import_projection.py",
  },
  {
    id: "W8e-audit-accepts-quote-for-cash",
    why: "a supported quote about wait time cannot support a claim about cash",
    file: "api/axiom/scrutiny.py",
    find: "    return claim_topic in topics, topics",
    replace: "    return True, topics",
    test: "PY api/tests/test_skills.py",
  },
  {
    id: "W8f1-cash-by-entry-month",
    why: "cash is bucketed by the month its event happened, not the month the record was entered",
    file: "api/axiom/field.py",
    find: '                period = row["occurred_on"][:7] if row["occurred_on"] else UNKNOWN_EVENT_PERIOD',
    replace: '                period = row["created_at"][:7]',
    test: "PY api/tests/test_cash_event_period.py",
  },
  {
    id: "W8f1-repeated-mentions-independent",
    why: "repeated mentions of one buyer or incident are one independent incident, not several demand signals",
    file: "api/axiom/friction.py",
    find: '        "independent_incidents": solo + len(groups),',
    replace: '        "independent_incidents": mentions,',
    test: "PY api/tests/test_friction_records.py",
  },
  {
    id: "W8f1-audit-trusts-caller-decided-rev",
    why: "the audit reads a decision's age from the server's frozen runs; the caller's decided_rev can only narrow it",
    file: "api/axiom/scrutiny.py",
    find: "        effective = min(claimed, server_decided, server_current)",
    replace: "        effective = claimed",
    test: "PY api/tests/test_skills.py",
  },
  {
    id: "W8f2-start-mode-from-radio",
    why: "the intent's start mode comes from the start action, so a pasted private source is never stored as a sample",
    file: "web/src/state/blueprint.ts",
    find: '      intent: intent && { ...intent, start_mode: startModeOf({ kind: "source" }) },',
    replace: "      intent,",
    test: "WEB tests/unit/startMode.test.ts",
  },
  {
    id: "W8f2-pending-source-not-persisted",
    why: "V2.3 supersedes reload storage: a failed paste keeps its exact project-scoped retry only in the visible tab",
    file: "web/src/state/blueprint.ts",
    find: "          else set({ pendingSource: Object.freeze(pending), sourceNotice: PENDING_SOURCE_NOTICE });",
    replace: "          else set({ pendingSource: null, sourceNotice: PENDING_SOURCE_NOTICE });",
    test: "WEB tests/unit/startMode.test.ts",
  },
  {
    id: "W8g-drill-accepts-unexplained-shadow",
    why: "the restore drill's shadow projection fails on any difference nobody classified as a policy change or a repaired defect",
    file: "api/axiom/drills.py",
    find: '                        "class": matched["class"] if matched else UNEXPLAINED,',
    replace: '                        "class": matched["class"] if matched else "policy_change",',
    test: "PY api/tests/test_drills.py",
  },
  {
    id: "R1A-absent-manifest-verified",
    why: "a freeze that sent no evidence manifest is stored as unverified, never labelled verified on evidence the server was not asked to resolve",
    file: "api/axiom/store.py",
    find: '    if manifest_kind in ("legacy", "absent") and verification_status == "verified":',
    replace: '    if manifest_kind == "legacy" and verification_status == "verified":',
    test: "PY api/tests/test_evidence_manifest.py",
  },
  {
    id: "R1A-cash-ignores-as-of",
    why: "the denominators report counts the cash and pilot records dated on or before the report date, so a back-dated report is reproducible",
    file: "api/axiom/field.py",
    find: '        if as_of is not None and (\n            (row["occurred_on"] or row["created_at"])[:10] > as_of or row["created_at"][:10] > as_of\n        ):',
    replace: "        if False:",
    test: "PY api/tests/test_cash_event_period.py",
  },
  {
    id: "R2-curly-apostrophe-negation-ignored",
    why: "a quote written with a curly apostrophe (\"don\u2019t see any demand\") still denies the demand claim; the guard normalises apostrophes first",
    file: "api/axiom/scrutiny.py",
    find: '    lowered = (text or "").translate(_APOSTROPHES).lower()',
    replace: '    lowered = (text or "").lower()',
    test: "PY api/tests/test_skills.py",
  },
  {
    id: "R2-trials-ignore-as-of",
    why: "the denominators report counts only the trials that existed on the report date, so an earlier date is reproducible",
    file: "api/axiom/field.py",
    find: '"trials": _trial_counts(connection, blueprint_id, today),',
    replace: '"trials": _trial_counts(connection, blueprint_id),',
    test: "PY api/tests/test_field.py",
  },
  {
    id: "R2-reanchor-picks-one-occurrence",
    why: "a quote that occurs twice in the new version is reported with every occurrence so the user chooses; the finder never picks one",
    file: "web/src/domain/reanchor.ts",
    find: "  return spans;",
    replace: "  return spans.slice(0, 1);",
    test: "WEB tests/unit/reanchor.test.ts",
  },
  {
    id: "R3-standing-reviews-use-todays-subjects",
    why: "an as_of trial report reads the measurement subjects as they stood that day, so a later correction never changes it",
    file: "api/axiom/proof.py",
    find: "for subject_type, subject_id in current_subjects(connection, trial_id, as_of):",
    replace: "for subject_type, subject_id in current_subjects(connection, trial_id):",
    test: "PY api/tests/test_field.py",
  },
  {
    id: "R3-negation-crosses-sentences",
    why: "a negator in an earlier sentence does not deny a demand cue in the next; negation is scoped to its own clause",
    file: "api/axiom/scrutiny.py",
    find: '_CLAUSE_BREAK = re.compile(r"[.!?;]+(?=\\s|$)|\\n\\s*\\n")',
    replace: '_CLAUSE_BREAK = re.compile(r"(?!)")',
    test: "PY api/tests/test_skills.py",
  },
  {
    id: "R4-single-newline-breaks-clause",
    why: "a hard-wrapped line break is a space, not a clause break, so a negator at the end of one line still denies the cue on the next",
    file: "api/axiom/scrutiny.py",
    find: '_CLAUSE_BREAK = re.compile(r"[.!?;]+(?=\\s|$)|\\n\\s*\\n")',
    replace: '_CLAUSE_BREAK = re.compile(r"[.!?;]+(?=\\s|$)|[\\r\\n]+")',
    test: "PY api/tests/test_skills.py",
  },
  {
    id: "W9-first-day-link-ignored",
    why: "the first-day record stores the graded assessment it was linked to; without it the pass in Counts can never be read from a real link",
    file: "api/axiom/field.py",
    find: '                    payload.get("pretest_assessment_id") or None,\n                    payload.get("protocol_assessment_id") or None,\n                    payload.get("frozen_run_id") or None,',
    replace: '                    payload.get("pretest_assessment_id") or None,\n                    None,\n                    payload.get("frozen_run_id") or None,',
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9-rehearsal-counted",
    why: "a rehearsal participant is listed but never counted toward a first-day claim",
    file: "api/axiom/field.py",
    find: '    real = [row for row in enrolments if not row["synthetic"]]',
    replace: "    real = list(enrolments)",
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9-synthetic-artifact-states-real-money",
    why: "a rehearsal commercial record states no real money whatever amount it names; the record says so itself",
    file: "api/axiom/engagements.py",
    find: '        and not row["synthetic"],\n        "currency_exponent"',
    replace: '        and True,\n        "currency_exponent"',
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9-form-drops-the-assessment-link",
    why: "the first-day form sends the graded assessment and the pretest it was given, so the pass is read from the link",
    file: "web/src/domain/fieldForms.ts",
    find: "    protocol_assessment_id: draft.assessmentId || null,",
    replace: "    protocol_assessment_id: null,",
    test: "WEB tests/unit/fieldForms.test.ts",
  },
  {
    id: "W9-form-shows-rehearsal-money",
    why: "the form never presents a rehearsal record's amount as money",
    file: "web/src/domain/fieldForms.ts",
    find: '  if (record.synthetic) return "rehearsal: states no real money";',
    replace: '  if (record.synthetic) return formatMoney(record.amount_minor, record.currency ?? "CAD");',
    test: "WEB tests/unit/fieldForms.test.ts",
  },
  {
    id: "W9R1-zero-amount-states-real-money",
    why: "a zero amount is no money: the text \"0\" is truthy, so the integer must decide whether a record states real money",
    file: "api/axiom/engagements.py",
    find: '        and int(row["amount_minor"]) > 0\n',
    replace: '        and row["amount_minor"]\n',
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9R1-synthetic-flag-differs-from-chain",
    why: "a record carries its chain's synthetic flag, so a real receipt cannot sit in a rehearsal chain (or the reverse) and state real money",
    file: "api/axiom/engagements.py",
    find: '            if bool(payload.get("synthetic")) != bool(history[0]["synthetic"]):',
    replace: "            if False:",
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9R1-pretest-from-another-learner",
    why: "a first day's pretest is that learner's own assessment; another learner's score never reads as this learner's prior knowledge",
    file: "api/axiom/field.py",
    find: '    if not same_person(row["learner"], owner_name, row["learner_ref"], owner_ref):',
    replace: "    if False:",
    test: "PY api/tests/test_field_forms.py",
  },
  {
    id: "W9R2-absent-flag-refused-on-rehearsal-chain",
    why: "a decline or no-response entered without a flag continues its chain, so a rehearsal chain can log them",
    file: "api/axiom/engagements.py",
    find: '            if payload.get("synthetic") is None:',
    replace: "            if False:",
    test: "PY api/tests/test_w9_r2.py",
  },
  {
    id: "W9R2-importer-ignores-currency-exponent",
    why: "an import scales a price by its currency's own decimal places, so 1000 JPY is 1000 and not 100000",
    file: "api/axiom/imports/rows.py",
    find: "            scaled = amount * 10**exponent",
    replace: "            scaled = amount * 100",
    test: "PY api/tests/test_w9_r2.py",
  },
  {
    id: "W9R3-currency-case-ignored",
    why: "a lower-case currency code is normalised once, so a jpy file previews, commits and reconciles at its own exponent",
    file: "api/axiom/imports/mapping.py",
    find: '            object.__setattr__(self, "currency", self.currency.strip().upper())',
    replace: "            object.__setattr__(self, \"currency\", self.currency.strip())",
    test: "PY api/tests/test_w9_r3.py",
  },
  {
    id: "W9R4-reread-refuses-non-iso-committed-currency",
    why: "re-reading a committed import uses its stored price exponent and never refuses on its currency code",
    file: "api/axiom/imports/rows.py",
    find: "    check_mapping(header, mapping, iso=price_exponent is None)",
    replace: "    check_mapping(header, mapping)",
    test: "PY api/tests/test_w9_r4.py",
  },
  {
    id: "W9R5-proof-form-keeps-stale-artifact",
    why: "a picker's submitted value is dropped once it is no longer among the options on offer",
    file: "web/src/domain/fieldForms.ts",
    find: '  return options.some((option) => option.id === value) ? value : "";',
    replace: "  return value;",
    test: "WEB tests/unit/fieldForms.test.ts",
  },
  // 4.2: decision scope, joint reservations, and field qualifications.
  {
    id: "V42-practice-early-key",
    why: "AP coaching remains withheld until a revision is committed",
    file: "api/axiom/ap_practice.py",
    find: "review = feedback(revision) if revision else None",
    replace: "review = feedback(revision) if revision else {\"next_check\": ap_next_check(item[\"first_answer\"])}",
    test: "PY api/tests/test_ap_practice.py",
  },
  {
    id: "V42-equal-count-different-case",
    why: "equal completion counts do not erase a displaced observed arrival",
    file: "web/src/domain/routedComparison.ts",
    find: "const displaced = aligned && oldResult.trace.some(",
    replace: "const displaced = aligned && oldUnits !== newSide.completed && oldResult.trace.some(",
    test: "WEB tests/unit/routedComparison.test.ts",
  },
  {
    id: "V42-partial-partner-debit",
    why: "a blocked vector cannot debit its available partner",
    file: "web/src/engine/routedPlan.mjs",
    find: "if(c.status!==blocked) c.status=\"withheld\";",
    replace: "if(c.status!==blocked) { c.chargedSeconds=c.requiredSeconds; pools.get(c.poolId).usedSeconds+=c.requiredSeconds; }",
    test: "WEB tests/unit/jointPlanOracle.test.ts",
  },
  {
    id: "V42-retry-shared-budget",
    why: "every failed verification has its own single retry; one repeat cannot exhaust another case",
    file: "web/src/engine/routedPlan.mjs",
    find: "const retry=event && step.id===retryStep;",
    replace: "const retry=event && step.id===retryStep && repeats.retryAttempts===0;",
    test: "WEB tests/unit/jointPlanOracle.test.ts",
  },
  {
    id: "V42-save-ack-stale",
    why: "a lost save may only replay at its own accepted revision",
    file: "api/axiom/store.py",
    find: "if command.accepted == current[\"rev\"]:",
    replace: "if command.accepted is not None:",
    test: "PY api/tests/test_save_commands.py",
  },
  {
    id: "V42-handout-contract",
    why: "the buyer maximum is compared before any masking or aliasing",
    file: "api/axiom/comparison_boundary.py",
    find: "    check(l.buyerMaxDays != r.buyerMaxDays, \"buyer_deadline\")",
    replace: "    check(False, \"buyer_deadline\")",
    test: "PY api/tests/test_plan_export.py",
  },
  {
    id: "V42-handout-self-compare",
    why: "the raw plan is independently checked against the exact anonymous export payload",
    file: "api/axiom/studio_export.py",
    find: "if _proof(snapshot[side][\"graph\"], build) != digest:",
    replace: "if _proof(raw, build) != digest:",
    test: "PY api/tests/test_plan_export.py",
  },
  {
    id: "V42-pin-scope-race",
    why: "a permission change during plan replay prevents the pin from being written",
    file: "api/axiom/plan_probes.py",
    find: "if _read(tx, branch_id, recipe.base_rev).digest != scope.digest:",
    replace: "if replay.build_identity() != scope.build:",
    test: "PY api/tests/test_plan_probes.py",
  },
  {
    id: "V42-partial-target-optimum",
    why: "two adjacent sampled values are not a certificate of a global threshold",
    file: "web/src/domain/planLimits.ts",
    find: "return result(\"adjacent\", caveat + \"Adjacent replay only. \" + reason, met, miss);",
    replace: "return result(\"certified\", caveat + \"Adjacent replay only. \" + reason, met, miss);",
    test: "WEB tests/unit/planLimits.test.ts",
  },
  {
    id: "V42-transfer-chronology",
    why: "a human transfer cannot count from an assessment predating return",
    file: "api/axiom/transfer_qualification.py",
    find: "if not _chronology(person, first, attempt, grade):",
    replace: "if False:",
    test: "PY api/tests/test_transfer_qualification.py",
  },
  {
    id: "V42-transfer-independence",
    why: "a self grade cannot establish independent transfer",
    file: "api/axiom/transfer_qualification.py",
    find: "if grade[\"reviewer_role\"] != \"independent\":",
    replace: "if False:",
    test: "PY api/tests/test_transfer_qualification.py",
  },
  {
    id: "V42-operator-withdrawal",
    why: "a withdrawn person cannot satisfy commercial operator evidence",
    file: "api/axiom/field.py",
    find: "elif enrolment[\"role\"] not in (\"operator\", \"lead\") or enrolment[\"consent\"] != \"granted\" or enrolment[\"withdrawn\"]:",
    replace: "elif False:",
    test: "PY api/tests/test_transfer_qualification.py",
  },
  {
    id: "V42-ack-parent-revision",
    why: "a confirmed save must become the visible parent revision before a proposal fork",
    file: "web/src/state/branchSession.ts",
    find: "branches: latest.branches.map(b => b.id === command.branch && b.rev < ack.rev ? { ...b, rev: ack.rev } : b),",
    replace: "branches: latest.branches,",
    test: "WEB tests/unit/branchSession.test.ts",
  },
  {
    id: "V42-same-name-board",
    why: "the library cannot uncover the old same-named board before the replacement project is committed",
    file: "web/src/panels/ScenarioLibrary.tsx",
    find: "await startPack(pack.id, pendingIntent({ kind: \"pack\" }, { pack_id: pack.id }));\n                  if (!button.isConnected) return;\n                  const current = useBlueprint.getState().blueprintId;\n                  if (current && current !== before) onClose?.();\n                  else setPackFailed(true);",
    replace: "void startPack(pack.id, pendingIntent({ kind: \"pack\" }, { pack_id: pack.id }));\n                  onClose?.();",
    test: "WEB tests/unit/panelHost.test.tsx",
  },
  {
    id: "V43F-queued-scope",
    why: "Queued work rechecks current authority in the reservation transaction",
    file: "api/axiom/actions.py",
    find: "        # decision. The transaction ends before provider I/O begins.\n        validate(connection)\n        day = _day()",
    replace: "        # decision. The transaction ends before provider I/O begins.\n        day = _day()",
    test: "PY api/tests/test_provider_dispatch.py",
  },
  {
    id: "V43F-quantity-laundering",
    why: "A derived numeric contract cannot bypass masking of private fields",
    file: "api/axiom/actions.py",
    find: "if isinstance(body, StressIn) and body.args.contract is not None and (",
    replace: "if False and (",
    test: "PY api/tests/test_provider_dispatch.py",
  },
  {
    id: "V43F-foreign-observation",
    why: "A different branch does not attest to the current measured quantity",
    file: "api/axiom/actions.py",
    find: "        if log[\"branch_id\"] == envelope[\"branch_id\"] and log[\"scope\"] == \"shareable\"",
    replace: "        if log[\"scope\"] == \"shareable\"",
    test: "PY api/tests/test_provider_dispatch.py",
  },
  {
    id: "V43F-clipped-intent",
    why: "A clipped price claim cannot establish buyer intent",
    file: "api/axiom/scrutiny.py",
    find: "span and _complete_statement(span)\n                and _PRICED_INTENT",
    replace: "span\n                and _PRICED_INTENT",
    test: "PY api/tests/test_scrutiny_guardrails.py",
  },
  {
    id: "V43F-pair-authority",
    why: "Before and after export match release authority before anonymization",
    file: "api/axiom/comparison_boundary.py",
    find: "    rules = tuple(((n.id, n.data.family, g.id), g) for n in nodes for g in n.data.gates)",
    replace: "    rules = ()",
    test: "PY api/tests/test_studio_export.py",
  },
  {
    id: "V43F-retroactive-rule",
    why: "A historic response was not made under a later exercise rule",
    file: "api/axiom/ap_practice.py",
    find: "**({\"policy\": scope[\"exercise_policy\"]} if \"exercise_policy\" in scope else {})",
    replace: "\"policy\": _with_policy(scope)[\"exercise_policy\"]",
    test: "PY api/tests/test_ap_release_policy.py",
  },
  {
    id: "V43F-intervention-credit",
    why: "Only the actual proposed intervention can satisfy its stress check",
    file: "web/src/domain/selfInspection.ts",
    find: "trial?.value === simple.value && trial.requested === simple.requested;",
    replace: "trial != null && trial.requested === simple.requested;",
    test: "WEB tests/unit/decisionCheck.test.tsx",
  },
  {
    id: "V43F-actual-cut",
    why: "The setback must be evaluated against the proposed work amount",
    file: "web/src/domain/breakpoints.ts",
    find: "if (proposal) proposal.reduced = core.met?.value === input.active_seconds ? reduced : trial(scaled, input);",
    replace: "if (proposal) proposal.reduced = reduced;",
    test: "WEB tests/unit/decisionCheck.test.tsx",
  },
  {
    id: "V43F-threshold-attribution",
    why: "A failed threshold is not the current plan",
    file: "web/src/panels/PlanLimitReport.tsx",
    find: "      failed === current || failed.value == null ? \"Current\" : \"At \" + time(failed.value)} />",
    replace: "      \"Current\"} />",
    test: "WEB tests/unit/planLimitPanel.test.tsx",
  },
  {
    id: "V43G-case-source",
    why: "Matching text in another project is not the same selected source",
    file: "api/axiom/case_receipt.py",
    find: "if packet[\"source_id\"] != payload.source_id or packet[\"source_sha256\"] != payload.source_sha256:",
    replace: "if packet[\"source_sha256\"] != payload.source_sha256:",
    test: "PY api/tests/test_case_receipt.py",
  },
  {
    id: "V43G-case-history",
    why: "A stale write can be retried only with the last accepted choices",
    file: "api/axiom/case_receipt.py",
    find: "and choices == packet[\"choices\"]):",
    replace: "and True):",
    test: "PY api/tests/test_case_receipt.py",
  },
  {
    id: "V43G-case-egress",
    why: "Private case descendants cannot request a provider or release a handout",
    file: "api/axiom/envelope.py",
    find: "if not local_only:\n                store.require_outward(connection, blueprint_id)",
    replace: "if False:\n                store.require_outward(connection, blueprint_id)",
    test: "PY api/tests/test_case_receipt.py",
  },
  {
    id: "V43G-case-bytes",
    why: "A local source response must match its original Unicode byte digest",
    file: "web/src/api/caseIntake.ts",
    find: "await sourceDigest(p.source.text)!==p.source_sha256||",
    replace: "false||",
    test: "WEB tests/unit/caseIntakeApi.test.ts",
  },
  {
    id: "V43G-exact-floor",
    why: "A quote exactly at the freight-inclusive floor is not below it",
    file: "web/src/domain/caseReceipt.ts",
    find: "needsLead:scaled < base*BigInt(floor)",
    replace: "needsLead:scaled <= base*BigInt(floor)",
    test: "WEB tests/unit/caseReceipt.test.ts",
  },
  {
    id: "V43G-notice-offset",
    why: "An official fixed offset does not change for daylight time",
    file: "web/src/domain/noticeClock.ts",
    find: "const when = new Date(closes+\"-05:00\");",
    replace: "const when = new Date(closes+\"-04:00\");",
    test: "WEB tests/unit/noticeClock.test.ts",
  },
  {
    id: "V43G-handoff-account",
    why: "An event for another account is not current confirmation",
    file: "web/src/domain/statusHandoff.ts",
    find: "observations.filter(({fields:f})=>f[1]===account && f[2]===record);",
    replace: "observations.filter(({fields:f})=>f[2]===record);",
    test: "WEB tests/unit/methodHandoff.test.tsx",
  },
];


/**
 * The assertion each mutation must break (handbook F11: "require the intended
 * assertion to change"). A failing count alone is not enough: a load error, a
 * fixture crash or the wrong test also prints one failing test. A case with no
 * entry here cannot be credited, and the harness self-test enforces that every
 * real case has one.
 */
export const INTENDED_FAILURE = {
  "V42-practice-early-key": "test_prediction_then_late_sources_then_immutable_revision_survive_restart",
  "V42-equal-count-different-case": "does not call a different completed case a saving, or leak observed IDs in the warning",
  "V42-partial-partner-debit": "the affordable partner is withheld, never partially debited or described as scarce",
  "V42-retry-shared-budget": "one retry per named case, not a global cap or a new arrival",
  "V42-save-ack-stale": "test_ambiguity_is_not_an_overwrite_and_legacy_cas_still_works",
  "V42-handout-contract": "test_pairing_precedes_redaction",
  "V42-handout-self-compare": "test_redaction_changes_cannot_issue_a_ticket_even_if_output_looks_plausible",
  "V42-pin-scope-race": "test_recheck_permission_after_runner_outside_writer",
  "V42-partial-target-optimum": "does not optimize a partial target monotonically. A larger reviewer budget serves four fewer.",
  "V42-transfer-chronology": "test_grade_cannot_predate_return",
  "V42-transfer-independence": "test_self_grade_cannot_qualify",
  "V42-operator-withdrawal": "test_operator_decision_stops_on_withdrawal",
  "V42-ack-parent-revision": "carries the acknowledged parent revision into a sibling fork and leaves unrelated branches alone",
  "V42-same-name-board": "keeps the old board covered until its same-named replacement has opened",
  "W9R5-proof-form-keeps-stale-artifact": "a choice survives only while it is still on offer",
  "W9R4-reread-refuses-non-iso-committed-currency": "test_r4_1_a_committed_import_with_a_non_table_code_still_reads_and_diffs",
  "W9R3-currency-case-ignored": "test_r3_1_a_lower_case_currency_previews_commits_and_reconciles_at_its_exponent",
  "W9R2-absent-flag-refused-on-rehearsal-chain": "test_r2_1_decline_and_no_response_on_a_rehearsal_chain_succeed",
  "W9R2-importer-ignores-currency-exponent": "test_r2_2_a_jpy_price_is_scaled_by_its_own_exponent_and_cad_is_unchanged",
  "W9R1-zero-amount-states-real-money": "test_b1_a_zero_amount_money_record_is_refused_and_a_zero_offer_states_no_money",
  "W9R1-synthetic-flag-differs-from-chain": "test_b2_a_record_states_its_chains_flag",
  "W9R1-pretest-from-another-learner": "test_b3_a_pretest_is_this_learners_own_taken_before_the_first_day_and_used_once",
  "W9-first-day-link-ignored": "test_a_first_day_pass_is_read_from_the_linked_assessment",
  "W9-rehearsal-counted": "test_a_rehearsal_learners_first_day_is_listed_and_never_counted",
  "W9-synthetic-artifact-states-real-money": "test_a_rehearsal_record_states_no_real_money_whatever_amount_it_names",
  "W9-form-drops-the-assessment-link": "sends the graded assessment and the pretest links so the pass is read, never typed",
  "W9-form-shows-rehearsal-money": "states no real money for a rehearsal record, whatever amount it names",
  "R1A-absent-manifest-verified": "test_a_freeze_without_a_manifest_says_so_and_is_never_verified",
  "R1A-cash-ignores-as-of": "test_cash_and_pilots_are_counted_as_of_the_report_date",
  "R2-curly-apostrophe-negation-ignored": "test_negation_survives_curly_apostrophes_and_wider_negators",
  "R2-trials-ignore-as-of": "test_trials_are_counted_as_of_the_report_date",
  "R2-reanchor-picks-one-occurrence": "reports every occurrence and never picks one",
  "R3-standing-reviews-use-todays-subjects": "test_a_later_measurement_correction_never_changes_an_earlier_trial_report",
  "R3-negation-crosses-sentences": "test_negation_does_not_cross_a_sentence_boundary",
  "R4-single-newline-breaks-clause": "test_a_hard_wrapped_refusal_is_not_demand",
  "W8g-drill-accepts-unexplained-shadow": "test_an_unexplained_shadow_difference_fails_the_drill",
  "W8f2-start-mode-from-radio": "a private pasted source is never stored as a sample and the intent links the source",
  "W8f2-pending-source-not-persisted": "keeps the text under the project id and says the exact sentence",
  "W8e-legacy-amount-observed": "test_a_legacy_saved_two_thousand_reopens_verbatim_as_a_historical_report",
  "W8e-export-drops-synthetic-label": "the built bytes and the printed view both say so",
  "W8e-unreviewed-column-leaks": "test_a_mixed_scope_file_stays_private_and_its_projection_holds_only_reviewed_columns",
  "W8e-audit-accepts-quote-for-cash": "test_a_supported_wait_time_quote_cannot_support_a_cash_claim",
  "W8f1-cash-by-entry-month": "test_a_refund_entered_in_march_for_a_february_event_lands_in_february",
  "W8f1-repeated-mentions-independent": "test_repeated_mentions_of_one_buyer_are_one_incident_not_independent_demand",
  "W8f1-audit-trusts-caller-decided-rev": "test_audit_staleness_is_resolved_by_the_server_and_a_caller_can_only_narrow_it",
  "R48-digest-canonical": "the shipped digest is the same for a CRLF tree and an LF tree",
  "R49-live-trial-controls": "test_live_trial_controls_match_what_the_store_enforces",
  "R49-route-import": "test_the_routes_import_the_named_modules",
  "R49-policy-version": "test_the_policy_version_names_the_fingerprint_algorithm",
  "R46-fingerprint-inputs": "test_the_fingerprint_covers_contract_evidence_and_cases",
  "R18-delivery-window": "never softens a recorded delivery fail",
  "R27-utilisation-tie": "does not let array order decide an exact utilisation tie",
  "R56-citation-packet-keys": "test_a_case_with_a_source_produces_a_surviving_claim",
  "R53-measures-in-response": "test_a_real_action_reports_the_measures",
  "R53-unsupported-claims": "test_a_claim_the_packet_never_sent_does_not_survive",
  "R52-rework-annotation": "test_a_second_pass_at_the_same_activity_is_kept_and_marked_rework",
  "R51-role-column": "test_a_row_names_its_actor_and_an_empty_cell_stays_empty",
  "M1.1-unknown-cost": "withholds contribution and break-even when the cost is unknown",
  "M1.2-id-only-pool": "writes an id-only pool: 11 minutes serves none, 12 serves one",
  "M1.1-named-pool-integrity": "reads a named pool on both sides and never substitutes another",
  "M1.1-absent-gate": "refuses Ready when a mandatory condition is absent rather than failed",
  "M1.3-retry-after-save": "test_a_retry_after_a_later_save_returns_the_recorded_run",
  "M1.3-idempotency-output": "test_a_retry_with_a_different_output_is_a_conflict",
  "M1.4-dependency-cycle": "test_a_dependency_cycle_is_blocked_even_when_every_link_is_shareable",
  "M1.5-parse-stage": "test_malformed_json_counts_a_parse_failure",
  "F09-update": "test_a_protocol_session_round_trips_and_updates_in_place",
  "F09-restore": "test_a_protocol_session_round_trips_and_updates_in_place",
  "W8c2-amend-drops-supersedes": "an amendment names the assessment it supersedes",
  "W8c2-request-key-per-attempt": "retries a finalize whose response was lost with the same request key",
  "W8c2-restore-drops-practice": "restores a stored draft and its practice record",
  "M7.1-case-attribution": "test_each_case_keeps_its_own_answer_outcome_and_score",
  "M7.1-assessor": "test_an_assessor_decision_never_rewrites_the_learner_record",
  "M6.3-redaction": "test_amounts_and_recorded_names_are_refused_in_a_pattern",
  "M6.3-reviewed-only": "test_only_a_reviewed_pattern_can_seed_a_hypothesis",
  "M6.2-status-bypass": "test_a_verified_observation_cannot_be_born_through_the_amend_path",
  "M6.2-independence": "test_an_independent_review_is_not_the_recorder_under_any_spelling",
  "M6.2-supersedes": "test_a_correction_supersedes_but_never_erases",
  "M6.2-stale": "test_changed_evidence_marks_the_observation_stale",
  "M6.1-live-gate": "test_a_live_trial_must_agree_its_controls_before_it_starts",
  "M6.1-name-missing": "test_each_preregistration_field_is_named_when_missing",
  "M5.3-guard": "test_a_table_missing_an_action_cannot_authorize_a_change",
  "M5.3-attempts": "test_the_summary_keeps_attempt_validation_fallback_and_abstention_apart",
  "W8d-budget-refusal-passes": "opens a demand question when no willingness to buy is sourced",
  "W8d-loop-ignores-hard-scenarios": "retires a known losing redesign with an exact counterexample the solver reproduces",
  "W8d-panel-drops-hard-scenarios": "retires a candidate on a hard stress scenario and shows and stores its exact counterexample",
  "M5.2-budget": "terminates on budget and resumes without charging a settled replay twice",
  "M5.2-evidence": "pauses on unknown decisive evidence before any replay",
  "M5.2-domination": "accepts a decided design and retires the slower one",
  "M5.1-order": "runs versioned patches against one frozen baseline, in one fixed order",
  "M5.1-breadth": "counts skipped runs with their breadth reason",
  "M5.1-applicability": "names an inapplicable patch with its typed reason",
  "M4.3-compatibility": "compares shapes only under the same payer and paid outcome",
  "M4.3-required-fields": "names what an offer must state",
  "M4.2-authority": "rejects an ownership change the evidence does not grant",
  "M4.2-retention": "produces three designs with claimants, burdens, assumptions and provenance",
  "M4.1-local-ratios": "prefills evidence on AP and on the quote case with local numbers",
  "M4.1-reuse-preview": "reuses the named preview and forks only when asked",
  "M4.1-applicability": "refuses a graph where the work cannot move between pools",
  "M3.4-memo-engine": "states released and held from the same routed result",
  "M3.4-reversal-threshold": "draws the old route from the recorded baseline and finds where it reverses",
  "M3.4-stopper": "names the gate that stops release, with its count",
  "M3.4-served-verb": "states released and held from the same routed result",
  "W7d-upgrade-guard": "test_a_split_cannot_upgrade_the_baseline_in_place",
  "W4a-edge-arm": "a stale standard_out handle on a non-split card is not an arm",
  "W4a-fixed-costs-headline": "contribution with fixed weekly costs reads as operating profit",
  "W4a-survivor-selection": "puts upstream first even when the downstream neighbour has the lower id",
  "M3.3-arm-assignment": "assigns the two arms in order and refuses a third",
  "M3.3-hold-gate": "names a hold that names a gate no card records",
  "M3.2-hold-placement": "a missing authority holds the exceptions, and its placement changes the work",
  "M3.2-held-intake": "a held case still pays for the intake it consumed",
  "M3.2-null-rate": "an absent labour rate is unknown, never zero",
  "M3.2-capacity": "capacity of 19 completes eight standard and one exception, in arrival order",
  "G1-required-gates": "a failed release gate releases nothing and names the gate that refused",
  "G3-unknown-observed-route": "observed mode: 7 standard, 2 exception, 1 unknown held, by hand",
  "M2.3-sequence-known-only": "test_sequence_edges_come_only_from_known_order_and_name_their_coverage",
  "M2.3-event-object-link": "test_one_event_can_name_several_objects_without_duplicating_it",
  "M2.2-stage-retry-link": "test_a_retry_after_the_bytes_are_gone_returns_the_receipt",
  "M2.2-stage-cleanup": "test_a_crash_between_commit_and_cleanup_is_retried_on_start",
  "M2.2-header-coverage": "test_a_column_added_on_refresh_starts_private",
  "DATA1-fractional-quantity": "test_a_fractional_quantity_is_quarantined_not_truncated",
  "DATA1-event-purpose": "test_a_quarantined_row_still_has_a_trace_only_event",
  "M1.5-condition-key": "test_the_real_camel_case_condition_is_measured",
  "M1.5-attempted-not-counted": "test_attempted_and_delivered_references_are_separate_denominators",
  "M1.5-fallback-unvalidated": "test_a_fallback_that_cannot_reference_the_branch_is_refused",
  "M1.4-paste-scope": "stores company material as private unless the author chooses otherwise",
  "M1.4-chain-traversal": "test_a_blocked_fact_propagates_through_an_intermediary",
  "M1.3-caller-can-verify": "test_a_replayed_run_is_verified_and_a_disagreement_is_a_mismatch",
  "M1.3-stale-fingerprint": "test_a_freeze_rejects_a_fingerprint_the_screen_did_not_show",
  "M1.3-evidence-superseded": "test_a_source_edited_to_a_new_version_after_the_preview_is_not_verified",
  "M1.3-evidence-version-pin": "test_a_pin_that_names_the_wrong_version_is_a_conflict",
  "M1.3-evidence-commit-recheck": "test_a_source_changed_while_the_runner_ran_is_caught_in_the_write_transaction",
  "R43-stamp-canonical": "a manifest written with CRLF still matches its stamp",
  "W1b-non-finite-decimal": "test_non_finite_and_giant_quantities_quarantine_instead_of_failing",
  "W1b-quantity-bound": "test_quantity_bound_precision_and_value_cap",
  "W1b-role-field": "test_an_actor_mapping_is_accepted_and_reaches_the_committed_events",
  "W1b-stage-link-transaction": "test_the_link_is_written_by_the_import_transaction_itself",
  "W1b-mapping-digest-compare": "test_a_retry_with_a_different_mapping_is_a_409_that_names_the_difference",
  "W1b-migration-atomic": "test_a_failing_statement_leaves_the_prior_schema_untouched",
  "W1c-engine-allowlist": "test_an_unsupported_engine_unit_or_policy_is_a_422_naming_the_field",
  "W1c-runner-failure-is-historical": "test_a_runner_failure_persists_nothing_and_the_same_key_can_retry",
  "W1c-canonical-set-order": "test_node_edge_order_and_position_never_change_the_digest_but_values_do",
  "W1c-trial-freeze": "test_a_live_trial_refuses_an_in_place_edit_and_names_the_frozen_fields",
  "W1c-trial-append-only": "test_observations_and_amendments_are_physically_append_only",
  "W1c-shared-usage": "test_two_simultaneous_calls_each_settle_their_own_usage",
  "W1c-unknown-gate-is-failure": "blocks, and does not retire, a candidate whose hard gate has no value yet",
  "W2c-named-pool-unknown-minutes": "a missing specialist pool gives unknown minutes, never the operator's 36",
  "W2c-lower-bound-not-exact": "an incomplete load keeps its lower bound apart from the exact minutes",
  "W2c-sweep-minutes-floor": "reads occupied time from the exact load, not the floor of an incomplete one",
  "W2c-sweep-eligibility": "gives an ineligible pair no preference at all",
  "W2c-sweep-exact-compare": "separates two amounts above 2^53 that differ by one cent",
  "W2c-markdown-limits": "states the coverage interval, the omitted count and the limits",
  "W2c-historical-omitted": "carries the recorded sweep summary, coverage, omitted count and limits",
  "W2a-routed-evidence-in-digest": "test_changing_routed_evidence_changes_the_semantic_digest",
  "W2a-policy-recheck-at-commit": "test_a_policy_that_changes_while_the_run_is_verified_is_not_committed",
  "W2a-server-resolves-contract": "test_a_contract_that_disagrees_with_the_board_is_refused",
  "W2a-replay-dispatch": "replays a routed request with the routed evaluator",
  "W3a-review-append-only": "test_inconclusive_is_a_decision_and_a_correction_supersedes_the_prior_status",
  "W3a-assessment-append-only": "test_an_amendment_appends_a_version_and_the_first_answer_survives",
  "W3a-inconclusive-review": "test_inconclusive_is_a_decision_and_a_correction_supersedes_the_prior_status",
  "W3a-inconclusive-trial-review": "test_the_trial_review_path_can_be_inconclusive_and_appends_a_review_event",
  "W3a-inconclusive-trial-state": "test_inconclusive_is_a_decision_and_a_correction_supersedes_the_prior_status",
  "W3b-golden-bridge": "test_the_worked_example_is_1650_then_650_and_each_stage_reads_what_it_should",
  "W3b-golden-labor": "test_the_worked_example_is_1650_then_650_and_each_stage_reads_what_it_should",
  "W3b-cost-evidence": "test_the_ledger_derives_from_linked_evidence_and_accepts_no_typed_total",
  "W3b-cost-evidence-schema": "test_the_schema_itself_refuses_an_untraceable_or_underived_entry",
  "W3b-labor-derived-schema": "test_the_schema_itself_refuses_an_untraceable_or_underived_entry",
  "W3b-integer-money": "test_money_is_whole_minor_units_and_a_float_is_refused",
  "W3b-labor-rounding": "test_money_is_whole_minor_units_and_a_float_is_refused",
  "W3b-correction-supersedes": "test_a_correction_is_a_new_entry_that_names_the_one_it_corrects",
  "W3b-correction-reason": "test_a_correction_is_a_new_entry_that_names_the_one_it_corrects",
  "W3b-ledger-append-only": "test_a_correction_is_a_new_entry_that_names_the_one_it_corrects",
  "W3b-payer-opens-experiment": "test_a_changed_payer_or_paid_unit_opens_a_separate_buyer_experiment",
  "W3b-fee-adds-zero": "test_a_proposed_fee_adds_zero_to_recorded_collections",
  "W3b-offer-stub-terms": "test_a_stub_is_not_a_term_and_each_missing_term_is_named",
  "M4.3-required-fields-stub": "does not accept a three-character stub or a placeholder as a term",
  "W3c-provider-envelope": "test_a_withdrawn_claim_never_reaches_the_provider",
  "W3c-withdrawal-leaves-envelopes": "test_a_withdrawn_claim_leaves_markdown_print_and_provider_envelopes",
  "W3c-withdrawal-append-only": "test_a_withdrawal_is_physically_append_only",
  "W3c-empty-state-search": "test_an_empty_search_says_there_are_no_matching_field_outcomes",
  "R3-1-stale-artifact-refused": "test_a_stale_artifact_is_a_503_naming_both_versions_and_writes_nothing",
  "R3-2-amended-by-required": "test_a_malformed_amendment_is_refused",
  "R3-2-after-data-mark": "test_an_authority_or_threshold_amended_after_an_observation_is_marked_after_data",
  "R3-2-bar-frozen-after-verdict": "test_a_verdict_alone_marks_an_authority_amendment_and_freezes_the_bar",
  "R3-4-preview-keeps-claim-clock": "test_previewing_a_stage_with_a_dead_claim_does_not_revive_the_claim",
  "R3-7-policy-carried-over": "test_a_saved_run_is_rechecked_from_its_snapshots_after_restart",
  "W3a-evidence-required": "test_an_outcome_cannot_be_claimed_without_its_linked_evidence",
  "W3a-evidence-required-schema": "test_an_outcome_cannot_be_claimed_without_its_linked_evidence",
  "W3a-payment-separate-evidence": "test_a_payment_is_separate_evidence_in_sql_too_and_a_permitted_excerpt_is_verbatim",
  "W3a-engagement-transition": "test_the_buyer_and_career_machines_name_the_moves_that_may_follow",
  "W3a-engagement-transition-schema": "test_the_buyer_and_career_machines_name_the_moves_that_may_follow",
  "W3a-measurement-prereg": "test_a_measurement_follows_preregistration_and_stays_in_its_notebook",
  "W3a-assessor-not-learner": "test_the_assessor_is_not_the_learner_and_a_later_decision_supersedes",
  "W3a-protocol-amend-reference": "test_finalizing_appends_a_dated_assessment_with_its_links_and_an_amendment_supersedes",
  "W3a-protocol-consent": "test_finalize_needs_a_scored_current_record_consent_and_a_known_run",
  "W2b-print-expiry": "test_an_expired_print_is_refused_with_a_named_error",
  "W2b-print-generation-current": "test_a_scope_change_after_preparing_refuses_the_print",
  "W2b-print-generation-named": "test_a_different_generation_id_is_refused",
  "W2b-print-project-bound": "test_only_a_prepared_print_can_be_released",
  "W2b-claim-chain-blocks": "test_a_claim_card_survives_when_its_own_source_is_shareable",
  "W2b-generation-covers-policy": "test_the_generation_changes_with_the_branch_scope_and_destination",
  "W2b-envelope-expiry-client": "refuses after it expires, at the second",
  "W2b-envelope-destination": "refuses another destination, project, branch or revision",
  "W2b-permitted-list-authoritative": "absence is not permission",
  "W2b-claim-list-authoritative": "is not named among the claims",
  "W2b-selection-filter": "does not come back through the selection",
  "W2b-print-release-gate": "surfaces the server's named refusal",
  "R1-1-routed-eligibility": "refuses a verdict when the perspective differs",
  "R1-1-routed-undetermined": "refuses a verdict when the perspective differs",
  "R1-2-step-range": "names the step in the compiler",
  "R1-2-engine-net": "names what the engine rejects that the compiler did not check itself",
  "R1-5-fingerprint-required": "test_a_freeze_without_the_fingerprint_is_refused_by_name",
  "R1-5-stale-check-recorded": "test_a_legacy_client_records_that_its_stale_check_was_skipped",
  "R1-6-unknown-pool-total": "totals every pool, and is null when any pool's load is unknown",
  "R1-6-unknown-never-dominates": "never lets an unknown measure dominate or be dominated",
  "R1-9-invalid-encoding": "test_a_non_utf8_stage_previews_as_a_named_422",
  "R1-9-release-claim": "test_a_non_utf8_commit_is_a_422_and_leaves_no_claim",
  "R1-10-failed-call-usage": "test_a_failed_call_settles_at_the_usage_it_reported",
  "R1-11-exact-contribution": "sees a one-cent improvement above 2^53 instead of a tie",
  "R1-12-sub-cent-underflow": "test_a_price_below_the_cent_is_fractional_however_small",
  "R1-4-release-timeout": "aborts the request and names print_unverified when the timeout passes",
  "R1-15-baseline-only-split": "test_the_mismatch_message_names_the_real_cause_for_each_board_shape",
  "R1-16-case-counts": "is null when the split carries no whole counts",
  "R1-17-term-whitespace-web": "normalizes every case in the shared table",
  "R1-17-term-whitespace-api": "test_a_blank_contract_term_is_read_the_way_the_screen_reads_it",
  "R1-5-legacy-disabled": "test_the_legacy_flag_is_refused_unless_the_server_allows_it",
  "R1-5-stale-label": "a run frozen without the stale check never reads as plain verified",
  "R1-10-bad-answer-usage": "test_an_answer_that_fails_json_or_schema_settles_at_its_reported_usage",
  "R2-1-sweep-digested": "test_the_sweep_is_digested_so_an_edited_sweep_is_a_mismatch",
  "R2-1-sweep-replayed": "returns the same record the panel records, from the snapshots alone",
  "R2-2-effective-values": "test_every_reader_of_a_trial_sees_the_amended_value",
  "R2-2-gate-effective": "test_the_evidence_gate_reads_the_amended_preregistration",
  "R2-2-amend-reason": "refuses a blank value, a missing reason and an unknown field",
  "R2-3-routed-tradeoff": "is a trade-off when contribution disagrees with the minutes",
  "R2-3-routed-contribution-unknown": "is undetermined when one contribution is known and the other is not",
  "R2-3-routed-other-pools": "is a trade-off when another pool takes more minutes than the old route used",
  "R2-4-migration-converge": "test_a_migration_another_process_already_went_past_converges",
  "R2-5-claim-ttl": "test_an_expired_claim_no_longer_blocks_cancel_preview_or_another_mapping",
  "R2-6-loser-receipt": "test_the_loser_of_two_identical_commits_is_answered_from_the_receipt",
  "R2-6-owned-claim": "test_a_commit_that_did_not_take_the_claim_never_releases_it",
  "R2-8-ineligible-count": "states the ineligible values beside the unknown ones",
  "R2-9-delta-exact": "separates two amounts that differ by one cent",
  "R2-10-release-bound": "keeps the bound while a refusal body is still being read",
  "R2-11-own-volume": "a baseline with no demand card does not borrow the candidate's volume",
  "R2-11-own-route": "a serial baseline whose own route does not compute is not comparable",
  "W3d-denominator-non-returns": "test_the_denominator_keeps_everyone_enrolled_including_non_returns",
  "W3d-no-auto-outcome": "test_a_transfer_with_no_graded_assessment_is_not_graded_and_never_a_pass",
  "W3d-usability-overclaim": "test_a_usability_session_cannot_claim_more_than_its_tasks_show",
  "W3d-pass-needs-binding-constraint": "test_a_pass_is_read_from_the_marks_not_taken_from_a_stored_flag",
  "W3d-append-only-session": "test_session_records_are_append_only_in_sql_and_a_correction_supersedes",
  "W3d-consent-required": "test_consent_is_required_before_any_session_is_recorded",  "R4-1-recheck-no-runner-503": "test_a_missing_runner_on_recheck_is_a_503_and_never_downgrades_a_verified_run",
  "R4-1-recheck-history": "test_a_mismatch_on_recheck_keeps_the_earlier_verified_event_in_history",
  "R4-2-names-in-patterns": "test_names_on_amendments_and_observations_stay_out_of_a_pattern",
  "R4-3-normalized-backfill": "test_migration_031_normalizes_the_two_timestamp_formats_and_only_raises_the_mark",
  "R5-1-physical-line": "test_the_reader_keeps_physical_lines_apart_from_record_ordinals",
  "R5-2-commit-refuses-empty": "test_the_handbook_acceptance_fixture_previews_two_explained_issues",
  "R5-2-preview-not-refused": "test_the_handbook_acceptance_fixture_previews_two_explained_issues",
  "R5-3-reviewer-not-patchable": "test_a_correction_cannot_carry_a_reviewer_and_the_gate_falls_back_to_observed",
  "R5-5-negative-price": "test_a_negative_price_is_quarantined_with_a_named_reason",
  "R5-6-extra-columns": "test_ragged_rows_are_quarantined_not_truncated_or_padded",
  "R5-8-stage-notebook-scope": "test_a_stage_is_read_and_cancelled_only_through_its_own_notebook",
  "R5-11-same-request-data": "test_an_observation_in_the_same_request_marks_the_amendments_after_data",
  "R5-11-same-request-verdict": "test_a_verdict_in_the_same_request_freezes_the_bar_it_amends",
  "R4-5-refresh-margin": "waits a tenth of the lifetime less, and at least two seconds less",
  "R4-4-tie-names-compared": "names as level only the measures that were actually compared (R4-4)",
  "W4a1-panel-replaces": "opening a second panel replaces the first",
  "W4a1-return-focus-invoker": "moves focus into the panel, and Escape closes it and returns focus to the invoker",
  "W4a1-invoker-fallback": "returns focus to the named invoker when focus was on nothing at open",
  "R6-1-backfill-lines": "test_a_v30_event_after_a_multiline_field_is_given_its_physical_lines_on_open",
  "R6-1-backfill-verified": "test_a_v30_event_whose_source_no_longer_matches_says_it_is_a_record_count",
  "R6-1-record-count-caveat": "labels a locator that counts records as exactly that",
  "R6-2-event-order": "test_the_trace_and_the_edges_follow_the_parsed_instant_not_the_raw_text",
  "R6-2-sequence-order": "test_the_trace_and_the_edges_follow_the_parsed_instant_not_the_raw_text",
  "R6-2-legacy-instant": "test_an_event_stored_before_the_instant_column_is_ordered_from_its_mapping",
  "R6-2-store-instant": "test_the_trace_and_the_edges_follow_the_parsed_instant_not_the_raw_text",
  "R6-3-csv-error-422": "test_an_oversized_cell_is_a_422_that_names_the_cause_not_a_500",
  "R6-3-lone-cr": "test_a_lone_carriage_return_file_is_read_as_lines_and_counted_like_the_web",
  "R6-4-bom-quoted-header": "test_a_byte_order_mark_before_a_quoted_header_is_dropped",
  "R6-5-earlier-runner": "test_a_routed_run_frozen_under_runner_2_is_not_a_mismatch_when_only_later_keys_differ",
  "R6-6-recheck-cas": "test_a_lost_race_rebuilds_the_history_once_and_keeps_the_concurrent_entry",
  "R6-6-history-status": "test_history_names_the_runs_status_when_the_stored_evidence_label_was_unavailable",
  "M3.3-declared-order": "replays the declared arrival order, not a hardcoded one",
  "M0.2-edge-handles": "test_omitted_handles_are_stored_as_the_declared_ports",
  "M4.2-authority-denial": "moves ownership only with evidence and allocates a unique pool where none exists",
  "M5.3-fallback-useful": "test_a_fallback_template_is_not_a_useful_reviewed_result",
  "W7c-friction-permission": "test_a_record_without_permission_is_refused_with_a_reason",
  "M5.3-paired-useful": "test_a_measure_object_counts_its_useful_property",
  "M8.3-restored-read": "test_a_blanked_restored_copy_fails_the_restore_checks",
  "W7c-friction-surrogate": "test_an_unpaired_surrogate_is_refused_before_sqlite",
  "M3.3-work-id-pool": "names unit, artifacts, pool, denominator and the ordinary/held cases",
  "W7c-friction-dedupe": "test_an_identical_purchase_is_stored_and_ranked_once",
  "W7c-conflict-two-sources": "test_conflict_detection_needs_two_sources_not_only_two_numbers",
  "V43F-queued-scope": "test_queue_checks_current_authority_before_capturing_or_reserving",
  "V43F-quantity-laundering": "test_private_quantity_cannot_reenter_via_prefilled_stress_contract",
  "V43F-foreign-observation": "test_observation_must_name_this_branch_card_and_input_for_numeric_use",
  "V43F-clipped-intent": "test_only_an_uncut_buyer_statement_can_close_the_priced_intent_check",
  "V43F-pair-authority": "test_legacy_bundle_compares_the_actual_release_contract_before_aliasing",
  "V43F-retroactive-rule": "test_historical_review_keeps_answer_verdict_and_label_without_backfilling_policy",
  "V43F-intervention-credit": "does not count a different action or a missing test as a survival",
  "V43F-actual-cut": "names the actual cut instead of the step-time limit when capacity reverses a proposal",
  "V43F-threshold-attribution": "uses a deliberate fresh worker for a certificate plus a lower-tech benchmark, but never stages automatically",
  "V43G-case-source": "test_every_mapping_save_rechecks_exact_source_and_receipt",
  "V43G-case-history": "test_map_is_owned_persisted_and_clearable_but_never_an_analysis",
  "V43G-case-egress": "test_vendor_routes_and_handout_are_blocked_across_all_case_branches",
  "V43G-case-bytes": "refuses a stale receipt, foreign project, wrong permission or altered source bytes",
  "V43G-exact-floor": "integer comparison happens before display rounding, requires a positive price and linked rule",
  "V43G-notice-offset": "maps only the documented fixed UTC-05 closing field even during daylight savings",
  "V43G-handoff-account": "uses exactly the predeclared evidence set, not an always-withhold fallback",
};

for (const caseSpec of CASES) {
  if (!caseSpec.control) caseSpec.expect = INTENDED_FAILURE[caseSpec.id];
}

/**
 * One disposable copy per case, and it is a real Git repository.
 *
 * The review found the receipt suite failing 14 of 15 tests in the harness's
 * Git-free copy, while the same suite passed in a checkout: every "caught"
 * verdict for those cases was the environment, not the mutation. A copy with a
 * baseline commit makes the receipt's own git reads answer as they do in a
 * checkout.
 */
const COPY_EXCLUDES = /[\\/](node_modules|\.venv|\.git|dist|build|test-results|\.e2e-data|__pycache__|\.pytest_cache)([\\/]|$)/;

const MAX_MS = 300000;

function prepareCopy(caseSpec) {
  const dir = mkdtempSync(join(tmpdir(), "axiom-mutant-"));
  const tree = join(dir, "tree");
  cpSync(root, tree, {
    recursive: true,
    filter: (source) => !COPY_EXCLUDES.test(source),
  });
  // A web case needs vitest from the real node_modules. A junction gives the
  // copy the same packages without copying symlinks (which EPERMs on Windows).
  if (caseSpec.test.startsWith("WEB ")) {
    const link = join(tree, "web", "node_modules");
    execSync('cmd /c mklink /J "' + link + '" "' + join(root, "web", "node_modules") + '"', {
      stdio: "pipe",
    });
  }
  execFileSync("git", ["init", "-q"], { cwd: tree, stdio: "pipe" });
  execFileSync("git", ["add", "-A"], { cwd: tree, stdio: "pipe" });
  execFileSync(
    "git",
    ["-c", "user.email=mutant@axiom.invalid", "-c", "user.name=mutant", "commit", "-qm", "baseline"],
    { cwd: tree, stdio: "pipe" },
  );
  return { dir, tree };
}

/**
 * The original tree's interpreter runs the copy's tests, with the copy on the
 * module path. An earlier version looked for the venv inside the copy, never
 * found it, and fell back to a python without pytest - so every Python case
 * reported "caught" because the interpreter was broken.
 */
function pythonFor(tree, target) {
  const venv = join(root, "api", ".venv", "Scripts", "python.exe");
  try {
    readFileSync(venv);
    // No extra -q: pyproject already sets addopts = "-q", and a second one
    // suppresses the "N passed" line the harness must read.
    return '"' + venv + '" -m pytest "' + join(tree, target) + '"';
  } catch {
    return 'python -m pytest "' + join(tree, target) + '"';
  }
}

/** A run's kind is read from the command the case names, never guessed. */
function kindOf(caseSpec) {
  if (caseSpec.test.startsWith("PY ")) return "pytest";
  if (caseSpec.test.startsWith("WEB ")) return "vitest";
  return "node";
}

function commandFor(caseSpec, tree) {
  const kind = kindOf(caseSpec);
  if (kind === "pytest") return pythonFor(tree, caseSpec.test.slice(3));
  if (kind === "vitest") return "node web/node_modules/vitest/vitest.mjs run " + caseSpec.test.slice(4);
  return caseSpec.test;
}

/**
 * A failing command is not a caught mutation. These signatures mean the target
 * never ran: they are the exact shapes the review found being counted as proof
 * (a missing Git repository, a broken interpreter, a skipped suite).
 */
const SETUP_SIGNATURES = [
  /ModuleNotFoundError/i,
  /ImportError: No module named/i,
  /command not found/i,
  /is not recognized as an internal or external command/i,
  /fatal: not a git repository/i,
  /error: pathspec/i,
  /ENOENT/i,
  /EPERM/i,
  /Cannot find module/i,
  /no tests ran/i,
  /collected 0 items/i,
  /No test files found/i,
  /Unknown option/i,
  /Missing script/i,
  /SyntaxError/,
  /ERR_MODULE_NOT_FOUND/,
  /ERR_UNSUPPORTED_DIR_IMPORT/,
  /failed to load/i,
];

export function looksLikeSetupError(output) {
  return SETUP_SIGNATURES.some((pattern) => pattern.test(output));
}

function stripAnsi(text) {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");
}

/** Test counts from the runner that actually printed them. */
export function countsIn(kind, output) {
  const clean = stripAnsi(output);
  if (kind === "pytest") {
    return {
      passed: Number((clean.match(/(\d+) passed/) ?? [])[1] ?? 0),
      failed: Number((clean.match(/(\d+) failed/) ?? [])[1] ?? 0),
      errors: Number((clean.match(/(\d+) errors? in /) ?? [])[1] ?? 0),
    };
  }
  if (kind === "vitest") {
    const both = clean.match(/Tests\s+(?:(\d+) failed \| )?(\d+) passed \((\d+)\)/);
    if (both) {
      return { failed: Number(both[1] ?? 0), passed: Number(both[2]), total: Number(both[3]) };
    }
    const failedOnly = clean.match(/Tests\s+(\d+) failed/);
    return { failed: Number(failedOnly?.[1] ?? 0), passed: 0 };
  }
  return {
    passed: Number((clean.match(/^\u2139 pass (\d+)$/m) ?? [])[1] ?? 0),
    failed: Number((clean.match(/^\u2139 fail (\d+)$/m) ?? [])[1] ?? 0),
  };
}

/** The first line that names the regression, for the record. */
function failingLine(output) {
  const line = stripAnsi(output)
    .split(/\r?\n/)
    .find((entry) => /FAILED|AssertionError|\u2716|^\s+E\s+|Tests\s+\d+ failed/.test(entry));
  return (line ?? "").trim().slice(0, 200);
}

/**
 * The test the runner actually reported failing, parsed from its own output.
 * D-18: the receipt must say which test failed, not only that something did.
 *
 * Node's spec reporter indents a failing child test and also marks the parent
 * suite with a column-zero cross, so the leading whitespace is allowed here;
 * otherwise the suite name would be read as the failing test.
 */
export function failingTestNames(kind, output) {
  const clean = stripAnsi(output);
  if (kind === "pytest") {
    // Several tests can fail for one mutation (shared fixtures, a message used in
    // more than one regression). Credit names any of them; it never trusts a
    // passing-test line.
    const names = [...clean.matchAll(/^FAILED\s+(\S+?::\S+)/gm)].map((match) => match[1]);
    if (names.length > 0) return names;
    const header = clean.match(/^_{1,}\s+(\S+?)\s+_{1,}$/m);
    return header ? [header[1]] : [];
  }
  if (kind === "vitest") {
    return [...clean.matchAll(/^\s*FAIL\s+(\S+?)\s+>\s+(.+?)$/gm)].map(
      (match) => match[1] + " > " + match[2].trim(),
    );
  }
  const names = [
    ...[...clean.matchAll(/^\s*\u2716\s+(.+?)(?:\s+\(\d|\)\s*$)/gm)].map((match) =>
      match[1].trim(),
    ),
    ...[...clean.matchAll(/^not ok\s+\d+\s+-\s+(.+)$/gm)].map((match) => match[1].trim()),
  ];
  return names;
}

/** The first failing test, for the receipt; credit uses every failing name. */
export function failingTestName(kind, output) {
  return failingTestNames(kind, output)[0] ?? null;
}

/**
 * F-01: credit comes from the runner's own failing-test line, never from the
 * fact that the intended name appears somewhere in the output. Node prints a
 * passing test as "✔ intended test"; a different test can then fail while the
 * intended one passed, and a substring test on the raw output would still credit
 * the mutation. A missing parsed name is not a catch either.
 */
export function namesIntendedFailure(kind, output, expect) {
  if (!expect) return false;
  return failingTestNames(kind, output).some((named) => named.includes(expect));
}

/** Which artifact the mutation edits and which test target exercises it. */
export function fixtureOf(caseSpec) {
  const target = caseSpec.test.startsWith("PY ")
    ? caseSpec.test.slice(3)
    : caseSpec.test.startsWith("WEB ")
      ? "web/" + caseSpec.test.slice(4)
      : caseSpec.test.replace(/^node --test /, "");
  return { mutation_file: caseSpec.file, test_target: target };
}

/** What the case declares must happen, in one machine-readable sentence. */
export function expectedFailureOf(caseSpec) {
  if (caseSpec.control) return "the unchanged target still passes; a no-op is never caught";
  return (
    'undoing the rule "' +
    caseSpec.why +
    '" makes the named test fail, and the runner reports "' +
    caseSpec.expect +
    '" as the failing test'
  );
}

/**
 * One receipt entry (D-18). A bare "caught" is not evidence: the record carries
 * the policy the mutation removes, the fixture it edits, the intended test, the
 * expected failure, and what the runner actually reported.
 */
export function receiptEntry(caseSpec, { status, detail = null, run = null, clean = null, restored = null }) {
  const kind = kindOf(caseSpec);
  const counts = run ? countsIn(kind, run.output) : null;
  // Name the actual intended failure, which may not be first in the report.
  const failures = run ? failingTestNames(kind, run.output) : [];
  const named = failures.find((name) => caseSpec.expect && name.includes(caseSpec.expect)) ?? failures[0] ?? null;
  return {
    id: caseSpec.id,
    status,
    policy: caseSpec.why ?? null,
    fixture: fixtureOf(caseSpec),
    intended_test: caseSpec.expect ?? null,
    expected_failure: expectedFailureOf(caseSpec),
    observed: run
      ? {
          failing_test: named,
          failure_line: failingLine(run.output),
          counts,
          exit: run.status,
          timed_out: Boolean(run.timedOut),
          // F-01: the name the runner reported failing, not a substring of the
          // whole transcript. The intended test may have printed as a PASS line.
          names_the_intended_test: namesIntendedFailure(kind, run.output, caseSpec.expect),
        }
      : null,
    detail,
    clean,
    restored,
  };
}

/**
 * The unchanged target must pass before a mutation means anything. Returns
 * {ok, reason}; "could not run" and "ran but failed" are different failures.
 */
export function judgeClean(kind, run) {
  if (run.timedOut) return { ok: false, reason: "the unchanged target timed out" };
  if (looksLikeSetupError(run.output)) return { ok: false, reason: "the target could not run (setup error)" };
  const counts = countsIn(kind, run.output);
  if (counts.failed > 0) return { ok: false, reason: counts.failed + " test(s) fail on unchanged code" };
  if ((counts.errors ?? 0) > 0) return { ok: false, reason: "the suite errored before reporting a test" };
  if (run.status !== 0) return { ok: false, reason: "the unchanged target exited " + run.status };
  if (counts.passed <= 0) return { ok: false, reason: "no test reported a pass" };
  return { ok: true };
}

/**
 * Only a target that ran and reported a failing test counts as caught. A
 * non-zero exit without a failing test, or any setup signature, is an
 * infrastructure/coverage failure (handbook M0.2, F11).
 */
export function judgeMutated(kind, run, expect = null) {
  if (run.timedOut) return { caught: false, reason: "the mutated target timed out" };
  if (looksLikeSetupError(run.output)) return { caught: false, reason: "setup error, not a failing test" };
  const counts = countsIn(kind, run.output);
  if (counts.failed > 0) {
    if (expect && !namesIntendedFailure(kind, run.output, expect)) {
      const named = failingTestName(kind, run.output);
      return {
        caught: false,
        reason: named
          ? 'a different test failed ("' + named + '"); the intended test is "' + expect + '"'
          : 'the runner named no failing test, so the intended test "' + expect + '" is not credited',
      };
    }
    return { caught: true, detail: failingLine(run.output) };
  }
  if ((counts.errors ?? 0) > 0) return { caught: false, reason: "the suite errored before a test failed" };
  if (run.status === 0) return { caught: false, reason: "the target still passes with the fix undone" };
  return { caught: false, reason: "non-zero exit with no failing test (not evidence)" };
}

function execute(command, cwd) {
  // When this harness itself runs under `node --test`, NODE_TEST_CONTEXT is set.
  // A child `node --test` inherits it, reports through the parent test channel
  // and prints no summary - which looked exactly like "no test reported a pass" in
  // the self-test. The control must run as an ordinary process.
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.NODE_TEST_CONTEXT;
  delete env.FORCE_COLOR;
  const result = spawnSync(command, {
    cwd,
    shell: true,
    encoding: "utf8",
    timeout: MAX_MS,
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  return {
    status: result.status,
    timedOut: Boolean(result.error && result.error.code === "ETIMEDOUT"),
    output: (result.stdout ?? "") + (result.stderr ?? ""),
  };
}

/**
 * baseline pass -> mutate -> named failure -> restore -> baseline pass again,
 * all in the same prepared copy with the same interpreter.
 */
/**
 * Anchors are written with LF. A checkout with core.autocrlf=true stores CRLF, so a
 * multi-line anchor is adapted to the file's own line ending before matching.
 */
export function inLineEndingsOf(text, snippet) {
  return text.includes("\r\n") ? snippet.replace(/\r?\n/g, "\r\n") : snippet;
}

function runCase(caseSpec) {
  const { dir, tree } = prepareCopy(caseSpec);
  try {
    const target = join(tree, caseSpec.file);
    const original = readFileSync(target, "utf8");
    const find = inLineEndingsOf(original, caseSpec.find);
    const replace = inLineEndingsOf(original, caseSpec.replace);
    if (!original.includes(find)) {
      return receiptEntry(caseSpec, { status: "ANCHOR-MISSING" });
    }
    const kind = kindOf(caseSpec);
    const command = commandFor(caseSpec, tree);

    const clean = execute(command, tree);
    const cleanVerdict = judgeClean(kind, clean);
    const cleanEvidence = countsIn(kind, clean.output).passed + " passed";
    if (!cleanVerdict.ok) {
      return receiptEntry(caseSpec, {
        status: looksLikeSetupError(clean.output) ? "SETUP-ERROR" : "BASELINE-FAILED",
        detail: cleanVerdict.reason,
        run: clean,
      });
    }

    writeFileSync(target, original.replace(find, () => replace), "utf8");
    const mutated = execute(command, tree);
    const mutatedVerdict = judgeMutated(kind, mutated, caseSpec.expect ?? null);
    if (!mutatedVerdict.caught) {
      return receiptEntry(caseSpec, {
        status: "NOT CAUGHT",
        detail: mutatedVerdict.reason,
        run: mutated,
        clean: cleanEvidence,
      });
    }

    writeFileSync(target, original, "utf8");
    const restored = execute(command, tree);
    const restoredVerdict = judgeClean(kind, restored);
    const restoredEvidence = countsIn(kind, restored.output).passed + " passed";
    if (!restoredVerdict.ok) {
      return receiptEntry(caseSpec, {
        status: "RESTORE-FAILED",
        detail: restoredVerdict.reason,
        run: mutated,
        clean: cleanEvidence,
        restored: restoredEvidence,
      });
    }
    return receiptEntry(caseSpec, {
      status: "caught",
      detail: mutatedVerdict.detail,
      run: mutated,
      clean: cleanEvidence,
      restored: restoredEvidence,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith("mutants.mjs")) main();

function sourceIdentity() {
  const read = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  return { commit: read("rev-parse", "HEAD"), input_digest_sha256: workingInputDigest(),
    dirty: read("status", "--porcelain").length > 0 };
}

function main() {
  const onlyIndex = process.argv.indexOf("--only");
  const only = onlyIndex >= 0 ? process.argv[onlyIndex + 1] : null;
  if (onlyIndex >= 0 && !only) {
    console.error("mutants: --only needs a case id");
    process.exit(2);
  }
  // A full sweep copies the tree and runs a suite per case. The optional shard
  // splits the case list so independent processes can cover it in parallel; each
  // shard writes its own receipt, merged afterwards (see mergeMutationReceipts).
  const shardIndex = process.argv.indexOf("--shard");
  let shard = null;
  if (shardIndex >= 0) {
    const raw = process.argv[shardIndex + 1] ?? "";
    const match = /^(\d+)\/(\d+)$/.exec(raw);
    if (!match) {
      console.error("mutants: --shard needs <index>/<count>, e.g. 1/4");
      process.exit(2);
    }
    const ordinal = Number(match[1]);
    const count = Number(match[2]);
    if (ordinal < 1 || count < 1 || ordinal > count) {
      console.error("mutants: --shard index must be between 1 and the count");
      process.exit(2);
    }
    shard = { ordinal: ordinal - 1, count };
  }
  let selected = only ? CASES.filter((caseSpec) => caseSpec.id === only) : CASES;
  if (shard) selected = selected.filter((_, index) => index % shard.count === shard.ordinal);
  if (selected.length === 0) {
    // An unknown id used to run nothing and exit 0, which reads as "all caught".
    console.error("mutants: no case named " + (only ?? "(none)"));
    process.exit(2);
  }
  const identity = process.argv.includes("--json") ? sourceIdentity() : null;
  const results = [];
  for (const caseSpec of selected) {
    process.stderr.write("mutant " + caseSpec.id + " \u2026 ");
    const result = runCase(caseSpec);
    process.stderr.write(result.status + "\n");
    results.push(result);
  }

  for (const result of results) {
    console.log(result.status.padEnd(15) + " " + result.id);
    if (result.policy) console.log("                " + result.policy);
    if (result.clean) {
      console.log("                baseline: " + result.clean + " · restored: " + result.restored);
    }
    if (result.detail) console.log("                " + result.detail.trim().slice(0, 200));
    if (result.observed?.failing_test) {
      console.log("                reported failing: " + result.observed.failing_test);
    }
  }
  const controls = results.filter((result) => result.id.startsWith("CONTROL-"));
  const real = results.filter((result) => !result.id.startsWith("CONTROL-"));
  const caught = real.filter((result) => result.status === "caught").length;
  console.log(
    "\n" + caught + "/" + real.length + " mutations caught" +
      (controls.length > 0
        ? " (controls: " +
          controls
            .map(
              (control) =>
                control.id.replace("CONTROL-no-op", "no-op") +
                " " +
                (control.status === "NOT CAUGHT" ? "not caught" : "WRONGLY caught"),
            )
            .join(", ") +
          ")"
        : " (controls: not run)"),
  );
  const failures = results.filter((result) =>
    result.id.startsWith("CONTROL-") ? result.status !== "NOT CAUGHT" : result.status !== "caught",
  );
  const jsonIndex = process.argv.indexOf("--json");
  if (jsonIndex >= 0 && process.argv[jsonIndex + 1]) {
    if (JSON.stringify(sourceIdentity()) !== JSON.stringify(identity)) {
      console.error("mutants: working input changed during the run; no receipt written");
      process.exit(1);
    }
    const receipt = {
      generated_at: new Date().toISOString(),
      ...identity,
      caught,
      real: real.length,
      // D-18: every case carries what was expected and what was observed, so a
      // reader can audit the case without the console transcript.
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
        credit: "a real case is caught only when the mutated run reports a failing test and the runner's own failing-test name contains the intended test name",
      },
      controls: controls.map((control) => ({ id: control.id, status: control.status })),
      cases: results,
    };
    writeFileSync(
      resolve(process.cwd(), process.argv[jsonIndex + 1]),
      JSON.stringify(receipt, null, 2) + "\n",
      "utf8",
    );
  }
  process.exit(failures.length === 0 ? 0 : 1);
}
