#!/usr/bin/env python3
"""Generate TypeScript types and example fixtures from the frozen OpenAPI contract.

Two outputs, one source of truth:

* `packages/contracts/examples/*.json` — every request/response example in the
  contract, validated by both the Python and the TypeScript consumer.
* `apps/web/src/api/generated.ts` — discriminated unions and entity types.

`--check` fails when the committed files differ from what generation produces,
which is what CI enforces. Adding a capability means editing `openapi.json`
(and its version policy), then regenerating.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OPENAPI = HERE / "openapi.json"
SOURCE_SCHEMA = HERE / "source.schema.json"
EVIDENCE_SCHEMA = HERE / "evidence-link.schema.json"
RETRIEVAL_SCHEMA = HERE / "retrieval-result.schema.json"
FRONTIER_SCHEMA = HERE / "frontier-item.schema.json"
OBJECTION_SCHEMA = HERE / "objection.schema.json"
REVISION_SCHEMA = HERE / "revision-proposal.schema.json"
CALCULATION_SCHEMA = HERE / "calculation.schema.json"
OPERATING_MODEL_SCHEMA = HERE / "operating-model.schema.json"
ALTERNATIVE_SCHEMA = HERE / "alternative.schema.json"
EXPERIMENT_SCHEMA = HERE / "experiment.schema.json"
REASONING_SCHEMA = ROOT / "evals" / "reasoning" / "case.schema.json"
EXAMPLES = HERE / "examples"
TS_OUT = ROOT / "apps" / "web" / "src" / "api" / "generated.ts"

HEADER = """// GENERATED FILE — do not edit by hand.
// Source: packages/contracts/openapi.json (AXIOM notebook and run API {version})
// Regenerate: python packages/contracts/generate.py
"""


def load_contract() -> dict[str, Any]:
    return json.loads(OPENAPI.read_text(encoding="utf-8"))


def resolve(contract: dict[str, Any], schema: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in schema:
        ref = schema["$ref"].split("/")[-1]
        schema = contract["components"]["schemas"][ref]
    return schema


def ts_scalar(schema: dict[str, Any], contract: dict[str, Any] | None = None) -> str:
    if "const" in schema:
        value = schema["const"]
        if isinstance(value, str):
            return json.dumps(value)
        if isinstance(value, bool):
            return "true" if value else "false"
        return str(value)
    if "enum" in schema:
        return " | ".join(json.dumps(v) for v in schema["enum"])
    if "oneOf" in schema:
        return " | ".join(ts_type(s, contract) for s in schema["oneOf"])
    if "anyOf" in schema:
        return " | ".join(ts_type(s, contract) for s in schema["anyOf"])
    t = schema.get("type")
    if isinstance(t, list):
        return " | ".join(ts_scalar({**schema, "type": item}, contract) for item in t)
    if t == "string":
        return "string"
    if t == "integer" or t == "number":
        return "number"
    if t == "boolean":
        return "boolean"
    if t == "null":
        return "null"
    if t == "array":
        return f"Array<{ts_type(schema.get('items') or {}, contract)}>"
    if t == "object":
        return ts_object(schema, contract)
    return "unknown"


def ts_object(schema: dict[str, Any], contract: dict[str, Any] | None = None) -> str:
    props = schema.get("properties") or {}
    if not props:
        if schema.get("additionalProperties"):
            return "Record<string, unknown>"
        return "Record<string, never>"
    required = set(schema.get("required") or [])
    lines = []
    for name, prop in props.items():
        optional = "" if name in required else "?"
        lines.append(f"  {name}{optional}: {ts_type(prop, contract)};")
    return "{\n" + "\n".join(lines) + "\n}"


def ts_type(schema: dict[str, Any] | None, contract: dict[str, Any] | None = None) -> str:
    if not schema:
        return "unknown"
    contract = contract or load_contract()
    if "$ref" in schema:
        ref_name = schema["$ref"].split("/")[-1]
        return ref_name
    t = schema.get("type")
    if isinstance(t, list):
        return " | ".join(ts_scalar({**schema, "type": item}, contract) for item in t)
    if t == "object":
        return ts_object(schema, contract)
    return ts_scalar(schema, contract)


def emit_types(contract: dict[str, Any]) -> str:
    schemas = contract["components"]["schemas"]
    order = [
        "Citation", "NodePatch", "CreateNode", "EditNode", "ConnectNodes",
        "ProposeRevision", "AcceptProposal", "RejectProposal", "ForkBranch",
        "SetLayout", "UndoCommand", "RemoveEdge", "MoveOutline", "CommandOperation",
        "Command", "CommandReceipt", "NotebookCreate", "NotebookReceipt", "Node",
        "Edge", "Proposal", "BranchInfo", "Layout", "Budget", "RunCreate",
        "RunCancel", "Run", "RunReceipt", "BranchState", "Snapshot", "Error",
        "NodeUpsert", "EdgeUpsert", "ProposalUpsert", "LayoutUpsert", "RunUpsert",
        "RemoveObject", "RemoveLayout", "RefreshSnapshot", "Event", "EventChange",
        "NotebookList", "RunResume", "ArchiveCounts", "NotebookArchive", "ImportReport",
    ]
    out = [HEADER.format(version=contract["info"]["version"])]
    for name in order:
        if name == "CommandOperation":
            members = ["CreateNode", "EditNode", "ConnectNodes", "ProposeRevision",
                       "AcceptProposal", "RejectProposal", "ForkBranch", "SetLayout",
                       "UndoCommand", "RemoveEdge", "MoveOutline"]
            out.append("export type CommandOperation = " +
                       " | ".join(members) + ";\n")
            continue
        if name == "EventChange":
            out.append("export type EventChange = NodeUpsert | EdgeUpsert | ProposalUpsert | "
                       "LayoutUpsert | RunUpsert | RemoveObject | RemoveLayout | "
                       "RefreshSnapshot;\n")
            continue
        schema = schemas.get(name)
        if schema is None:
            raise SystemExit(f"missing schema in contract: {name}")
        out.append(f"export type {name} = {ts_type(schema, contract)};\n")
    out.append("""export const OPERATION_KINDS = [
  "create_node", "edit_node", "connect_nodes", "propose_revision",
  "accept_proposal", "reject_proposal", "fork_branch", "set_layout",
  "undo_command", "remove_edge", "move_outline",
] as const;

export type ErrorCode = Error["code"];
export type SnapshotSeq = Snapshot["seq"];
""")
    return "\n".join(out)


def collect_examples(contract: dict[str, Any]) -> dict[str, Any]:
    """Every named example in the contract, keyed by a stable fixture name."""
    found: dict[str, Any] = {}
    paths = contract["paths"]
    for path, ops in paths.items():
        for method, op in ops.items():
            if method in {"parameters"}:
                continue
            key = f"{method.upper()} {path}"
            body = (op.get("requestBody") or {}).get("content", {}).get(
                "application/json", {})
            if "example" in body:
                found[f"request_{_slug(key)}"] = {"path": key, "body": body["example"]}
            for status, response in (op.get("responses") or {}).items():
                content = (response.get("content") or {}).get("application/json", {})
                if "example" in content:
                    found[f"response_{_slug(key)}_{status}"] = {
                        "path": key, "status": status, "body": content["example"]}
    for name, schema in contract["components"]["schemas"].items():
        for index, example in enumerate(schema.get("examples") or []):
            found[f"schema_{name}_{index}"] = {"schema": name, "body": example}
    return found


def _slug(key: str) -> str:
    out = "".join(ch.lower() if ch.isalnum() else "_" for ch in key)
    while "__" in out:
        out = out.replace("__", "_")
    return out.strip("_")


def check_source_schema() -> list[str]:
    """The hand-written versioned-source artifact must stay internally coherent.

    It is not generated from `openapi.json` (the source routes are deliberately
    outside that contract), so the only rot this check can catch cheaply is a
    broken file: unparseable JSON, a `$ref` to a definition that no longer exists,
    or a lifecycle enum that disagrees with the database. The last one is proven
    against a live database by `tests/acceptance/test_m4_1.py`; here it is only
    checked for presence, so a `--check` run needs no PostgreSQL.
    """
    if not SOURCE_SCHEMA.exists():
        return [f"{SOURCE_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(SOURCE_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{SOURCE_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{SOURCE_SCHEMA.name} ($defs.{name} -> {ref})")
    states = (defs.get("LifecycleState") or {}).get("enum")
    if states != ["active", "superseded", "unavailable", "deleted"]:
        drift.append(f"{SOURCE_SCHEMA.name} (LifecycleState enum)")
    if not {"identity", "revisions", "passages"} <= set(schema.get("properties") or {}):
        drift.append(f"{SOURCE_SCHEMA.name} (document shape)")
    return drift


def check_evidence_schema() -> list[str]:
    """The inspector's contract, checked for the rot a schema silently acquires.

    Same reason as `check_source_schema`, plus the two enums that encode the
    ticket's honesty rules: a stance the database does not accept and an
    observation kind it does not accept would make the artifact describe a product
    that does not exist. The live database and real payloads are proven in
    `tests/acceptance/test_m4_3.py`; this check runs without PostgreSQL.
    """
    if not EVIDENCE_SCHEMA.exists():
        return [f"{EVIDENCE_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(EVIDENCE_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{EVIDENCE_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}

    def walk(node: Any, where: str) -> None:
        if isinstance(node, dict):
            ref = node.get("$ref")
            if isinstance(ref, str) and ref.startswith("#/$defs/"):
                target = ref.rsplit("/", 1)[-1]
                if target not in defs:
                    drift.append(f"{EVIDENCE_SCHEMA.name} ($defs.{where} -> {target})")
            for key, value in node.items():
                walk(value, where if not isinstance(value, dict) else where)
        elif isinstance(node, list):
            for value in node:
                walk(value, where)

    for name, definition in defs.items():
        walk(definition, name)
    if (defs.get("LinkStance") or {}).get("enum") != ["supports", "contradicts", "context"]:
        drift.append(f"{EVIDENCE_SCHEMA.name} (LinkStance enum)")
    if (defs.get("ObservationKind") or {}).get("enum") != ["reported", "verified_local"]:
        drift.append(f"{EVIDENCE_SCHEMA.name} (ObservationKind enum)")
    required = {"target", "citations", "stance_summary", "grounding"}
    if not required <= set(schema.get("required") or []):
        drift.append(f"{EVIDENCE_SCHEMA.name} (document shape)")
    return drift


def _refs(node: Any) -> list[str]:
    found: list[str] = []
    if isinstance(node, dict):
        ref = node.get("$ref")
        if isinstance(ref, str) and ref.startswith("#/$defs/"):
            found.append(ref.rsplit("/", 1)[-1])
        for value in node.values():
            found.extend(_refs(value))
    elif isinstance(node, list):
        for value in node:
            found.extend(_refs(value))
    return found


def _runtime_and_assessor_names(node: Any, visible: str = "") -> tuple[set[str], set[str]]:
    """Property names on each side of a schema's `x-visibility` boundary.

    The reasoning case schema puts an answer in a *sibling object* rather than in
    a field with a flag, so "does this schema keep the answer away from the arm"
    becomes a question a schema can be checked for: the two sides must share no
    property name. A rename that puts an assessor name into the runtime view is
    then a contract failure, not a code review.
    """
    runtime: set[str] = set()
    assessor: set[str] = set()

    def walk(block: Any, inherited: str) -> None:
        if not isinstance(block, dict):
            return
        visibility = str(block.get("x-visibility") or inherited)
        for name, prop in (block.get("properties") or {}).items():
            prop_visibility = str(prop.get("x-visibility") or visibility)
            (runtime if prop_visibility == "runtime" else assessor).add(name)
            walk(prop, prop_visibility)
        if isinstance(block.get("items"), dict):
            walk(block["items"], visibility)

    walk(node, visible)
    return runtime, assessor


def check_objection_schema() -> list[str]:
    """The stakeholder-challenge contract, checked for the rot a schema silently acquires.

    Same shape as the other four, plus the four properties this artifact exists for.
    Each one is a clause of the ticket, and each one would be easy to weaken by a
    well-meaning edit that the code would happily agree with:

    * **blind first pass** — `FirstPass.sealed` is `const true` and there is no
      field anywhere in the document that could hold a partial panel, so a payload
      describing an unsealed phase cannot validate;
    * **a stakeholder is not a source** — `Origin` includes
      `stakeholder_assertion` so a refusal can be recorded, while `Assertion`
      pins `origin` to that value and `Refusal.code` names the refusal. Nothing
      forbids `evidence_refs` from *containing* an assertion at schema level (it is
      the producer's gate), which is why `test_m5_4.py` proves that half against
      live payloads;
    * **no extra weight from duplication or order** — `Cluster.weight` is
      `const 1`. If it became a number, a consumer could start summing voices;
    * **conflicting testimony keeps both sides** — `TestimonySet.dropped` is
      `const 0` and `retained` requires at least one entry, so a payload cannot
      describe a set that filtered anything out.

    The live behaviour is proven against the Accounting intake in
    `tests/acceptance/test_m5_4.py`; this runs without a database and without
    importing the service, so the contract can be checked on its own.
    """
    if not OBJECTION_SCHEMA.exists():
        return [f"{OBJECTION_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(OBJECTION_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{OBJECTION_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{OBJECTION_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{OBJECTION_SCHEMA.name} (properties -> {ref})")

    required = {
        "schema_version", "challenge_id", "case_id", "claim", "panel", "first_pass",
        "replies", "objections", "consolidation", "testimony", "epistemic",
    }
    if not required <= set(schema.get("required") or []):
        drift.append(f"{OBJECTION_SCHEMA.name} (document shape)")

    first_pass = defs.get("FirstPass") or {}
    sealed = (first_pass.get("properties") or {}).get("sealed") or {}
    if sealed.get("const") is not True:
        drift.append(f"{OBJECTION_SCHEMA.name} (FirstPass.sealed is not const true)")

    assertion = defs.get("Assertion") or {}
    assertion_props = assertion.get("properties") or {}
    if assertion_props.get("origin", {}).get("const") != "stakeholder_assertion":
        drift.append(f"{OBJECTION_SCHEMA.name} (Assertion.origin is not pinned)")
    origin = (defs.get("EvidenceRef") or {}).get("properties", {}).get("origin") or {}
    if "stakeholder_assertion" not in (origin.get("enum") or []):
        drift.append(
            f"{OBJECTION_SCHEMA.name} (Origin cannot record a stakeholder assertion)")
    refusal = (defs.get("Refusal") or {}).get("properties", {}).get("code") or {}
    if "stakeholder_assertion_is_not_evidence" not in (refusal.get("enum") or []):
        drift.append(f"{OBJECTION_SCHEMA.name} (Refusal.code cannot name the refusal)")

    weight = (defs.get("Cluster") or {}).get("properties", {}).get("weight") or {}
    if weight.get("const") != 1:
        drift.append(f"{OBJECTION_SCHEMA.name} (Cluster.weight is not const 1)")
    consolidation = defs.get("Consolidation") or {}
    if "duplicates_collapsed" not in (consolidation.get("required") or []):
        drift.append(
            f"{OBJECTION_SCHEMA.name} (Consolidation does not report collapsed duplicates)")
    measure = defs.get("Measure") or {}
    if not {"word_containment", "concept_containment", "shared_concepts",
            "shingle_k", "shingle_jaccard"} <= set(measure.get("required") or []):
        drift.append(f"{OBJECTION_SCHEMA.name} (Measure is not the registered measure)")

    testimony = defs.get("TestimonySet") or {}
    testimony_props = testimony.get("properties") or {}
    if testimony_props.get("dropped", {}).get("const") != 0:
        drift.append(f"{OBJECTION_SCHEMA.name} (TestimonySet.dropped is not const 0)")
    retained = testimony_props.get("retained") or {}
    if retained.get("minItems") != 1:
        drift.append(f"{OBJECTION_SCHEMA.name} (TestimonySet.retained may be empty)")

    epistemic = (defs.get("Epistemic") or {}).get("properties") or {}
    for name in ("contribution", "challenge_contribution"):
        if epistemic.get(name, {}).get("const") != "none":
            drift.append(f"{OBJECTION_SCHEMA.name} (Epistemic.{name} is not none)")
    if "accepted_refs" not in ((defs.get("Epistemic") or {}).get("required") or []):
        drift.append(f"{OBJECTION_SCHEMA.name} (Epistemic names no accepted refs)")

    exclusion = (defs.get("Exclusion") or {}).get("properties", {}).get("reason") or {}
    if set(exclusion.get("enum") or []) != {
        "not_a_stakeholder_but_an_instrument", "no_declared_stake",
        "stake_already_represented", "cap_reached",
    }:
        drift.append(f"{OBJECTION_SCHEMA.name} (Exclusion.reason enum)")

    basis = (defs.get("Stake") or {}).get("properties", {}).get("basis") or {}
    if basis.get("enum") != ["pays", "performs", "controls", "bears_loss"]:
        drift.append(f"{OBJECTION_SCHEMA.name} (Stake.basis enum)")
    tier = (defs.get("Persona") or {}).get("properties", {}).get("tier") or {}
    if tier.get("enum") != ["named_by_claim", "attributed_error_owner", "controls",
                            "covers_unrepresented_basis"]:
        drift.append(f"{OBJECTION_SCHEMA.name} (Persona.tier enum)")
    return drift


def check_revision_schema() -> list[str]:
    """The debate contract, checked for the rot a schema silently acquires.

    Same shape as the other checks, plus the properties this artifact exists for.
    Each one is a clause of the ticket, and each would be easy to weaken by a
    well-meaning edit that the code would happily agree with:

    * **the termination condition is a closed set** — `stop_reason` is an enum and
      `resolve.STOP_REASONS` is compared against it *from the module*, not from a
      second literal here, so adding a reason to one place fails the check rather
      than shipping a schema that permits a string nothing computes;
    * **a bounded test has a bound** — `Check.bound` is required and `Bound`
      requires all four dimensions, so an unbounded search cannot be expressed in
      a payload any more than it can in the code;
    * **a redefinition is not a win** — `MetricRedefinition.rebuttal_win` is
      `const false`;
    * **dissent cannot shrink** — `DissentSet.dropped` is `const 0`;
    * **a revise carries a revision, and an awaiting check names its state** — the
      two conditional clauses (`allOf`) that keep the outcome and the artifact
      from disagreeing.

    The live behaviour is proven against the Accounting packet in
    `tests/acceptance/test_m5_5.py`; this runs without a database and without
    importing the service package, so the contract can be checked on its own.
    """
    if not REVISION_SCHEMA.exists():
        return [f"{REVISION_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(REVISION_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{REVISION_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{REVISION_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{REVISION_SCHEMA.name} (properties -> {ref})")
    for index, clause in enumerate(schema.get("allOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(f"{REVISION_SCHEMA.name} (allOf[{index}] -> {ref})")

    required = {
        "schema_version", "debate_id", "case_id", "claim", "objections", "evidence",
        "rebuttals", "turns", "unconsidered", "outcome", "state", "stop_reason",
        "budget", "dissent", "epistemic", "measure", "history",
    }
    if not required <= set(schema.get("required") or []):
        drift.append(f"{REVISION_SCHEMA.name} (document shape)")

    # Compared against the module's own tuple. A reason added to the code and not
    # to the contract — or the reverse — is exactly the drift this check exists for.
    reasons = ((schema.get("properties") or {}).get("stop_reason") or {}).get("enum")
    if reasons != _debate_reasons():
        drift.append(
            f"{REVISION_SCHEMA.name} (stop_reason enum is not "
            f"resolve.STOP_REASONS)")

    outcome = ((schema.get("properties") or {}).get("outcome") or {}).get("enum")
    if outcome != ["retain", "revise"]:
        drift.append(f"{REVISION_SCHEMA.name} (outcome enum)")

    bound = defs.get("Bound") or {}
    if not {"max_attempts", "max_hours", "max_cost_microusd",
            "stop_condition"} <= set(bound.get("required") or []):
        drift.append(f"{REVISION_SCHEMA.name} (Bound is not a bound)")
    check = defs.get("Check") or {}
    if "bound" not in (check.get("required") or []):
        drift.append(f"{REVISION_SCHEMA.name} (Check does not require a bound)")
    alters = (check.get("properties") or {}).get("alters") or {}
    if alters.get("minItems") != 1:
        drift.append(f"{REVISION_SCHEMA.name} (Check.alters may be empty)")

    target = defs.get("Target") or {}
    if ((target.get("properties") or {}).get("kind") or {}).get("enum") != \
            ["evidence", "assumption", "metric", "objection"]:
        drift.append(f"{REVISION_SCHEMA.name} (Target.kind enum)")

    metric = (defs.get("MetricRedefinition") or {}).get("properties") or {}
    if metric.get("rebuttal_win", {}).get("const") is not False:
        drift.append(
            f"{REVISION_SCHEMA.name} (MetricRedefinition.rebuttal_win is not false)")

    dissent = (defs.get("DissentSet") or {}).get("properties") or {}
    if dissent.get("dropped", {}).get("const") != 0:
        drift.append(f"{REVISION_SCHEMA.name} (DissentSet.dropped is not const 0)")

    revision = defs.get("ConditionalRevision") or {}
    revision_props = revision.get("properties") or {}
    for name in ("condition", "next_observation"):
        if name not in (revision.get("required") or []):
            drift.append(
                f"{REVISION_SCHEMA.name} (ConditionalRevision does not require {name})")

    clauses = schema.get("allOf") or []
    if not any("revision" in (clause.get("then") or {}).get("required", ())
               and (clause.get("if") or {}).get("properties", {})
                   .get("outcome", {}).get("const") == "revise"
               for clause in clauses):
        drift.append(
            f"{REVISION_SCHEMA.name} (a `revise` outcome may carry no revision)")

    if not any((clause.get("if") or {}).get("properties", {})
               .get("state", {}).get("const") == "awaiting_check"
               for clause in clauses):
        drift.append(
            f"{REVISION_SCHEMA.name} (`awaiting_check` is not tied to its stop "
            "reason)")
    return drift


def _debate_reasons() -> list[str]:
    """`resolve.STOP_REASONS`, read without importing the service package.

    The module is parsed rather than imported: `generate.py` runs under the system
    Python with no project dependencies and no database, and importing
    `axiom.debate.resolve` would drag in psycopg and pandas for a tuple literal.
    A small AST walk keeps the check dependency-free while still making the two
    copies one edit apart.
    """
    import ast

    source = (ROOT / "services" / "api" / "axiom" / "debate" / "resolve.py")
    if not source.exists():
        return []
    tree = ast.parse(source.read_text(encoding="utf-8"))
    for node in tree.body:
        target = None
        value = None
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target, value = node.target.id, node.value
        elif isinstance(node, ast.Assign) and len(node.targets) == 1 \
                and isinstance(node.targets[0], ast.Name):
            target, value = node.targets[0].id, node.value
        if target != "STOP_REASONS" or not isinstance(value, ast.Tuple):
            continue
        found: list[str] = []
        for element in value.elts:
            if isinstance(element, ast.Constant) and isinstance(element.value, str):
                found.append(element.value)
        return found
    return []


def check_reasoning_schema() -> list[str]:
    """The reasoning-case contract, checked for the rot a schema silently acquires.

    Same shape as the other three checks, plus the one property this artifact
    exists for: `Runtime` and `Assessor` must share no property name. That is what
    makes the runtime/assessor boundary structural rather than conventional — an
    answer has no field to be written into that an arm could read, whatever a
    future edit is called.

    Also checked: the three definitions an arm receives carry `x-visibility:
    runtime` (or the builder derives an empty view and the snapshot is silently
    useless), `Assessor` carries the four answer fields the ticket names, and a
    partition enum of exactly two values. The live behaviour is proven against
    real corpora in `tests/acceptance/test_m5_1.py`; this runs without a database.
    """
    if not REASONING_SCHEMA.exists():
        return [f"evals/reasoning/case.schema.json (missing)"]
    try:
        schema = json.loads(REASONING_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"evals/reasoning/case.schema.json (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"evals/reasoning/case.schema.json ($defs.{name} -> {ref})")

    runtime_block = defs.get("Runtime") or {}
    assessor_block = defs.get("Assessor") or {}
    runtime_names, nested_runtime = _runtime_and_assessor_names(runtime_block, "runtime")
    assessor_names, nested_assessor = _runtime_and_assessor_names(assessor_block, "assessor")
    shared = (runtime_names | nested_runtime) & (assessor_names | nested_assessor)
    if shared:
        drift.append(
            f"evals/reasoning/case.schema.json (runtime and assessor share "
            f"{sorted(shared)})")

    for name in ("Runtime", "Document", "Cutoff", "Caps"):
        block = defs.get(name) or {}
        if str(block.get("x-visibility")) != "runtime":
            drift.append(
                f"evals/reasoning/case.schema.json ($defs.{name} is not "
                "x-visibility: runtime)")
    for name in ("Assessor", "Group", "Collection"):
        block = defs.get(name) or {}
        if str(block.get("x-visibility")) != "assessor":
            drift.append(
                f"evals/reasoning/case.schema.json ($defs.{name} is not "
                "x-visibility: assessor)")

    answer_fields = {"gold_passage_ids", "acceptable_decisions", "critical_errors",
                     "adjudicated_by"}
    if not answer_fields <= set(assessor_block.get("properties") or {}):
        drift.append(
            "evals/reasoning/case.schema.json (Assessor is missing an answer field)")
    partition = (schema.get("properties") or {}).get("partition") or {}
    if partition.get("enum") != ["development", "sealed"]:
        drift.append("evals/reasoning/case.schema.json (partition enum)")
    required = {"runtime", "assessor", "partition", "group", "collection"}
    if not required <= set(schema.get("required") or []):
        drift.append("evals/reasoning/case.schema.json (document shape)")
    return drift


def check_frontier_schema() -> list[str]:
    """The frontier-item contract, checked for the rot a schema silently acquires.

    Same shape as the other checks, plus the four properties that make a frontier
    item a frontier item rather than a topic with fields:

    * **a target revision, not a label** — `Target` requires `node_id` and a
      `revision >= 1`, so a proposal cannot be about "the claim" in general;
    * **rival outcomes that can flip something** — `Decision.options` carries at
      least two, and the top-level `rival_outcomes` at least two, because the
      frontier rejects a fork whose rivals all select one action;
    * **evidence and authority as separate fields** — `EvidenceNeed` requires
      `obtainable` and `authority` as two enums, which is what keeps "cannot get"
      and "not permitted" from collapsing into one `blocked` flag;
    * **a typed state and a reason** — `State` requires both, so a proposal out of
      the queue always says why.

    The live behaviour is proven against the Accounting fixture in
    `tests/acceptance/test_m5_2.py`; this runs without a database and without
    importing the service, so the contract can be checked on its own.
    """
    if not FRONTIER_SCHEMA.exists():
        return [f"{FRONTIER_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(FRONTIER_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{FRONTIER_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{FRONTIER_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{FRONTIER_SCHEMA.name} (properties -> {ref})")

    required = {
        "schema_version", "frontier_id", "question", "operator_id", "target",
        "objective", "decision", "rival_outcomes", "prerequisites",
        "evidence_needs", "effort", "reopen_condition", "pins", "state",
    }
    if not required <= set(schema.get("required") or []):
        drift.append(f"{FRONTIER_SCHEMA.name} (document shape)")

    target = defs.get("Target") or {}
    if not {"node_id", "revision"} <= set(target.get("required") or []):
        drift.append(f"{FRONTIER_SCHEMA.name} (Target has no node revision)")
    revision = (target.get("properties") or {}).get("revision") or {}
    if revision.get("type") != "integer" or revision.get("minimum") != 1:
        drift.append(f"{FRONTIER_SCHEMA.name} (Target.revision is not >= 1)")

    decision = defs.get("Decision") or {}
    options = (decision.get("properties") or {}).get("options") or {}
    if options.get("minItems") != 2:
        drift.append(f"{FRONTIER_SCHEMA.name} (Decision.options allows fewer than 2)")
    rivals = (schema.get("properties") or {}).get("rival_outcomes") or {}
    if rivals.get("minItems") != 2:
        drift.append(f"{FRONTIER_SCHEMA.name} (rival_outcomes allows fewer than 2)")

    need = defs.get("EvidenceNeed") or {}
    need_props = need.get("properties") or {}
    for field_name in ("obtainable", "authority"):
        if field_name not in (need.get("required") or []):
            drift.append(
                f"{FRONTIER_SCHEMA.name} (EvidenceNeed does not require {field_name})")
    if need_props.get("obtainable", {}).get("enum") != ["yes", "no", "unknown"]:
        drift.append(f"{FRONTIER_SCHEMA.name} (obtainable enum)")
    if need_props.get("authority", {}).get("enum") != ["held", "missing", "unknown"]:
        drift.append(f"{FRONTIER_SCHEMA.name} (authority enum)")

    state = defs.get("State") or {}
    state_props = state.get("properties") or {}
    if sorted(state_props.get("value", {}).get("enum") or []) != sorted([
        "active", "blocked_missing_authority", "blocked_missing_evidence",
        "duplicate", "rejected_no_decision_value", "rejected_no_learning_value",
    ]):
        drift.append(f"{FRONTIER_SCHEMA.name} (State enum)")
    if "reason" not in (state.get("required") or []):
        drift.append(f"{FRONTIER_SCHEMA.name} (State does not require a reason)")

    operator = (schema.get("properties") or {}).get("operator_id") or {}
    if operator.get("enum") != ["decompose", "challenge", "compare"]:
        drift.append(f"{FRONTIER_SCHEMA.name} (operator_id enum)")
    return drift


def check_retrieval_schema() -> list[str]:
    """The retrieval contract, checked for the rot a schema silently acquires.

    Same reason as the other two, plus three enums that encode the ticket's
    honesty rules and must not drift: `ResultStatus` keeps the four kinds of empty
    answer distinct, `TextBasis` keeps "a snippet" separate from "the budget cut
    this", and `MatchReason` keeps a graph hop distinguishable from a text match.
    A hand-written artifact that stopped describing those would describe a product
    that does not exist. Real payloads and the live database are proven in
    `tests/acceptance/test_m4_4.py`; this runs without PostgreSQL.
    """
    if not RETRIEVAL_SCHEMA.exists():
        return [f"{RETRIEVAL_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(RETRIEVAL_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{RETRIEVAL_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{RETRIEVAL_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{RETRIEVAL_SCHEMA.name} (properties -> {ref})")
    if (defs.get("ResultStatus") or {}).get("enum") != [
        "ok", "empty_no_match", "empty_no_evidence", "empty_unsearchable",
        "empty_no_neighbours",
    ]:
        drift.append(f"{RETRIEVAL_SCHEMA.name} (ResultStatus enum)")
    if (defs.get("TextBasis") or {}).get("enum") != [
        "full", "snippet", "budget_clip",
    ]:
        drift.append(f"{RETRIEVAL_SCHEMA.name} (TextBasis enum)")
    if (defs.get("MatchReason") or {}).get("enum") != [
        "lexical_terms", "neighbour_relation", "evidence_supports",
        "evidence_contradicts", "evidence_context",
    ]:
        drift.append(f"{RETRIEVAL_SCHEMA.name} (MatchReason enum)")
    if (defs.get("Via") or {}).get("enum") != ["lexical", "graph"]:
        drift.append(f"{RETRIEVAL_SCHEMA.name} (Via enum)")
    required = {"status", "answerable", "unsupported_reason", "query", "scope",
                "items", "counts", "budget", "traversal", "notes"}
    if not required <= set(schema.get("required") or []):
        drift.append(f"{RETRIEVAL_SCHEMA.name} (document shape)")
    return drift


def _module_tuple(relative: str, name: str) -> list[str]:
    """One module-level tuple of string literals, read without importing.

    `generate.py` runs under the system Python with no project dependencies, so
    importing `axiom.simulation.formulas` to read a tuple would drag in the whole
    package for four literals. An AST walk keeps the check dependency-free while
    making the two copies one edit apart — the same trick `_debate_reasons` uses.
    """
    import ast

    source = ROOT / relative
    if not source.exists():
        return []
    tree = ast.parse(source.read_text(encoding="utf-8"))
    for node in tree.body:
        target = None
        value = None
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            target, value = node.target.id, node.value
        elif isinstance(node, ast.Assign) and len(node.targets) == 1 \
                and isinstance(node.targets[0], ast.Name):
            target, value = node.targets[0].id, node.value
        if target != name or not isinstance(value, ast.Tuple):
            continue
        found: list[str] = []
        for element in value.elts:
            if isinstance(element, ast.Constant) and isinstance(element.value, str):
                found.append(element.value)
        return found
    return []


def check_calculation_schema() -> list[str]:
    """The calculation contract, checked for the rot a schema silently acquires.

    Same shape as the other six, plus the five properties this artifact exists
    for. Each one is a clause of M6.1, and each would be easy to weaken by a
    well-meaning edit the code would happily agree with:

    * **the formula allowlist is closed** — `formula_id` is an enum compared
      against `formulas.SUPPORTED_FORMULAS` *from the module*, so a formula
      registered without a contract change fails the check rather than shipping a
      payload nothing validates;
    * **the undefined reasons are closed** — `reason` is compared against
      `formulas.UNDEFINED_REASONS`, and the two `no_finite_break_even_*` members
      must both be present, so a future edit cannot collapse "zero contribution"
      and "negative contribution" into one reason;
    * **a defined result has a number and a refusal has none** — the two `allOf`
      clauses make both pairings unrepresentable, which is what stops a
      defaulted `0` being rendered beside a reason;
    * **money names its currency and a quantity does not** — and a money result's
      `rounding.places` is pinned to 2, so a result cannot claim a precision its
      formula does not have;
    * **an input is typed** — every input carries `kind` and `basis` is an enum of
      `hour`/`minute` behind a `duration`/`rate` clause, so 12 minutes cannot be
      read as 12 hours.

    The live behaviour is proven against the committed case file in
    `tests/acceptance/test_m6_1.py`; this runs without a database and without
    importing the service package, so the contract can be checked on its own.
    """
    if not CALCULATION_SCHEMA.exists():
        return [f"{CALCULATION_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(CALCULATION_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{CALCULATION_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{CALCULATION_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{CALCULATION_SCHEMA.name} (properties -> {ref})")
    for index, clause in enumerate(schema.get("allOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(f"{CALCULATION_SCHEMA.name} (allOf[{index}] -> {ref})")

    required = {
        "schema_version", "formula_id", "formula_version", "status", "unit",
        "currency", "value", "rounding", "inputs", "terms", "conditions",
        "reason", "message",
    }
    if not required <= set(schema.get("required") or []):
        drift.append(f"{CALCULATION_SCHEMA.name} (document shape)")

    properties = schema.get("properties") or {}
    formulas = (properties.get("formula_id") or {}).get("enum")
    if formulas != _module_tuple(
            "services/api/axiom/simulation/formulas.py", "SUPPORTED_FORMULAS"):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (formula_id enum is not "
            "formulas.SUPPORTED_FORMULAS)")

    reasons = (properties.get("reason") or {}).get("enum") or []
    declared = _module_tuple(
        "services/api/axiom/simulation/formulas.py", "UNDEFINED_REASONS")
    if [item for item in reasons if item is not None] != declared:
        drift.append(
            f"{CALCULATION_SCHEMA.name} (reason enum is not "
            "formulas.UNDEFINED_REASONS)")
    for name in ("zero_quantity", "no_finite_break_even_zero_contribution",
                 "no_finite_break_even_negative_contribution",
                 "missing_input", "mixed_currency", "missing_provenance"):
        if name not in reasons:
            drift.append(
                f"{CALCULATION_SCHEMA.name} (reason enum cannot express {name})")

    if (properties.get("status") or {}).get("enum") != ["defined", "undefined"]:
        drift.append(f"{CALCULATION_SCHEMA.name} (status enum)")

    value_schema = properties.get("value") or {}
    if value_schema.get("type") != ["string", "null"]:
        drift.append(
            f"{CALCULATION_SCHEMA.name} (value is not exactly a nullable decimal "
            "string; a JSON number is a binary float in every consumer that "
            "parses it, so a `number` alternative here would undo the reason the "
            "field is a string)")

    mode = ((properties.get("rounding") or {}).get("$ref")
            or (defs.get("Rounding") or {}).get("properties", {})
            .get("mode", {}).get("enum"))
    rounding_props = (defs.get("Rounding") or {}).get("properties") or {}
    if rounding_props.get("mode", {}).get("enum") != [
            "half_up", "half_even", "down"]:
        drift.append(f"{CALCULATION_SCHEMA.name} (Rounding.mode enum)")
    if "places" not in ((defs.get("Rounding") or {}).get("required") or []):
        drift.append(f"{CALCULATION_SCHEMA.name} (Rounding does not require places)")
    if mode is not None and mode != "#/$defs/Rounding":
        drift.append(f"{CALCULATION_SCHEMA.name} (rounding -> {mode})")

    input_props = (defs.get("Input") or {}).get("properties") or {}
    if input_props.get("basis", {}).get("enum") != ["hour", "minute", None]:
        drift.append(f"{CALCULATION_SCHEMA.name} (Input.basis enum)")
    if input_props.get("kind", {}).get("enum") != [
            "money", "quantity", "duration", "rate"]:
        drift.append(f"{CALCULATION_SCHEMA.name} (Input.kind enum)")
    if "provenance" not in ((defs.get("Input") or {}).get("required") or []):
        drift.append(f"{CALCULATION_SCHEMA.name} (Input does not require provenance)")

    provenance_props = (defs.get("Provenance") or {}).get("properties") or {}
    if provenance_props.get("kind", {}).get("enum") != [
            "measured", "declared", "derived"]:
        drift.append(f"{CALCULATION_SCHEMA.name} (Provenance.kind enum)")

    clauses = schema.get("allOf") or []
    if not any((clause.get("if") or {}).get("properties", {})
               .get("status", {}).get("const") == "defined"
               and "value" in (clause.get("then") or {}).get("required", ())
               for clause in clauses):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (a `defined` result need not carry a value)")

    def _no_value_elsewhere(clause: dict[str, Any]) -> bool:
        """`else: value is null` on a clause keyed on one status value."""
        condition = ((clause.get("if") or {}).get("properties") or {}) \
            .get("status", {}).get("const")
        if condition is None:
            return False
        return (((clause.get("else") or {}).get("properties") or {})
                .get("value", {}).get("type")) == "null"

    if not any(_no_value_elsewhere(clause) for clause in clauses):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (an `undefined` result may carry a value)")
    if not any((clause.get("if") or {}).get("properties", {})
               .get("status", {}).get("const") == "undefined"
               and "reason" in (clause.get("then") or {}).get("required", ())
               for clause in clauses):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (an `undefined` result need not name a "
            "reason)")
    if not any((clause.get("if") or {}).get("properties", {})
               .get("unit", {}).get("enum") == ["money", "money_per_unit"]
               and (clause.get("if") or {}).get("properties", {})
               .get("status", {}).get("const") == "defined"
               and "currency" in (clause.get("then") or {}).get("required", ())
               for clause in clauses):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (a defined money result need not name its "
            "currency)")
    if not any((clause.get("if") or {}).get("properties", {})
               .get("unit", {}).get("const") == "quantity"
               and (clause.get("then") or {}).get("properties", {})
               .get("currency", {}).get("type") == "null"
               for clause in clauses):
        drift.append(
            f"{CALCULATION_SCHEMA.name} (a quantity result may carry a currency)")
    return drift


def check_operating_model_schema() -> list[str]:
    """The operating-model contract, checked for the rot a schema silently acquires.

    Same shape as the other seven, plus the six properties this artifact exists
    for. Each one is a clause of M6.2, and each would be easy to weaken by a
    well-meaning edit the code would happily agree with:

    * **the conclusions are closed and four** — `conclusion` is an enum compared
      against `operating_model.CONCLUSIONS` *from the module*, and
      `infeasible_capacity` must be present, because collapsing it into
      `shortfall` would lose the difference between "unprofitable" and "cannot be
      reached at any price" — the only actionable part of the finding;
    * **the two bases are closed and enumerated** — `basis` is `accrual`/`cash`,
      so a statement has to say which question its `revenue` answers;
    * **an infeasible statement names its capacity** — the `allOf` clause makes a
      payload claiming infeasibility with no cap unrepresentable;
    * **an invoice carries all three amounts** — `amount`,
      `amount_on_this_basis` and `receivable`, which is what lets a signed
      uncollected invoice be recognised, contribute 0.00 to cash, and show the
      gap, in one record;
    * **every charge is attributed and priced** — `actor`, `unit`, `period`,
      `formula_id` and `provenance` are all required on a charge, and
      `formula_id` is `formulas.SUPPORTED_FORMULAS`;
    * **omissions are required and non-empty** — a statement that priced
      everything would be lying: tax, financing and marketing are outside every
      scenario here.

    The live behaviour is proven against the committed case file in
    `tests/acceptance/test_m6_2.py`; this runs without a database and without
    importing the service package, so the contract can be checked on its own.
    """
    if not OPERATING_MODEL_SCHEMA.exists():
        return [f"{OPERATING_MODEL_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(OPERATING_MODEL_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{OPERATING_MODEL_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{OPERATING_MODEL_SCHEMA.name} ($defs.{name} -> {ref})")
    for ref in _refs(schema.get("properties") or {}):
        if ref not in defs:
            drift.append(f"{OPERATING_MODEL_SCHEMA.name} (properties -> {ref})")
    for index, clause in enumerate(schema.get("allOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(
                    f"{OPERATING_MODEL_SCHEMA.name} (allOf[{index}] -> {ref})")

    required = {
        "schema_version", "basis", "period", "currency", "conclusion", "totals",
        "charges", "invoices", "capacity", "omissions", "message",
    }
    statement = defs.get("Statement") or {}
    if not required <= set(statement.get("required") or []):
        drift.append(f"{OPERATING_MODEL_SCHEMA.name} (Statement document shape)")
    if not {"schema_version", "requested_quantity", "achievable_quantity",
            "contribution", "contribution_at_requested", "capped", "conclusion",
            "omissions"} <= set((defs.get("BatchReport") or {}).get("required")
                                or []):
        drift.append(f"{OPERATING_MODEL_SCHEMA.name} (BatchReport document shape)")

    properties = statement.get("properties") or {}
    conclusions = (properties.get("conclusion") or {}).get("enum")
    declared = _module_tuple(
        "services/api/axiom/simulation/operating_model.py", "CONCLUSIONS")
    if conclusions != declared:
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (conclusion enum is not "
            "operating_model.CONCLUSIONS)")
    for name in ("infeasible_capacity", "no_finite_break_even", "shortfall",
                 "surplus"):
        if name not in (conclusions or []):
            drift.append(
                f"{OPERATING_MODEL_SCHEMA.name} (conclusion enum cannot express "
                f"{name})")

    bases = (properties.get("basis") or {}).get("enum")
    if bases != _module_tuple(
            "services/api/axiom/simulation/operating_model.py", "BASES"):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (basis enum is not "
            "operating_model.BASES)")
    if bases != ["accrual", "cash"]:
        drift.append(f"{OPERATING_MODEL_SCHEMA.name} (basis is not accrual/cash)")

    roles = (defs.get("Actor") or {}).get("properties", {}).get("role", {})
    if roles.get("enum") != _module_tuple(
            "services/api/axiom/simulation/operating_model.py", "ACTOR_ROLES"):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Actor.role enum is not "
            "operating_model.ACTOR_ROLES)")

    statuses = (defs.get("Invoice") or {}).get("properties", {}).get("status", {})
    if statuses.get("enum") != _module_tuple(
            "services/api/axiom/simulation/operating_model.py",
            "INVOICE_STATUSES"):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Invoice.status enum is not "
            "operating_model.INVOICE_STATUSES)")
    for name in ("signed", "collected", "void"):
        if name not in (statuses.get("enum") or []):
            drift.append(
                f"{OPERATING_MODEL_SCHEMA.name} (Invoice.status cannot express "
                f"{name}); a signed-uncollected invoice is the clause this "
                "contract exists for")

    # The three amounts a signed uncollected invoice needs in order to be
    # recognised, contribute nothing to cash, and show the gap.
    invoice = defs.get("Invoice") or {}
    if not {"amount", "amount_on_this_basis",
            "receivable"} <= set(invoice.get("required") or []):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Invoice does not carry all three of "
            "amount, amount_on_this_basis and receivable)")

    kinds = (defs.get("Charge") or {}).get("properties", {}).get("kind", {})
    if kinds.get("enum") != _module_tuple(
            "services/api/axiom/simulation/operating_model.py", "LINE_KINDS"):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Charge.kind enum is not "
            "operating_model.LINE_KINDS)")

    # Every charge is attributed to an actor, a unit and a period, and priced by
    # a registered formula.
    charge = defs.get("Charge") or {}
    for name in ("actor", "unit", "period", "formula_id", "provenance"):
        if name not in (charge.get("required") or []):
            drift.append(
                f"{OPERATING_MODEL_SCHEMA.name} (Charge does not require {name})")
    formulas = ((charge.get("properties") or {}).get("formula_id") or {}).get("enum")
    if formulas != _module_tuple("services/api/axiom/simulation/formulas.py",
                                 "SUPPORTED_FORMULAS"):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Charge.formula_id enum is not "
            "formulas.SUPPORTED_FORMULAS)")

    obligations = properties.get("omissions") or {}
    if obligations.get("minItems") != 1:
        drift.append(f"{OPERATING_MODEL_SCHEMA.name} (omissions may be empty)")

    totals = defs.get("Totals") or {}
    if not {"revenue", "costs", "net", "receivables",
            "cash_received"} <= set(totals.get("required") or []):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Totals does not carry both bases' "
            "figures)")

    capacity = defs.get("Capacity") or {}
    for name in ("per_driver_unit", "driver_unit", "driver_cap"):
        if name not in (capacity.get("required") or []):
            drift.append(
                f"{OPERATING_MODEL_SCHEMA.name} (Capacity does not declare "
                f"{name})")

    money = (defs.get("Money") or {}).get("pattern")
    if money != r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$":
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (Money is not the decimal-string "
            "pattern; a JSON number is a binary float in every consumer)")

    clauses = (defs.get("Statement") or {}).get("allOf") or []
    if not any(
            (clause.get("if") or {}).get("properties", {})
            .get("conclusion", {}).get("const") == "infeasible_capacity"
            and "capacity" in (clause.get("then") or {}).get("required", ())
            for clause in clauses):
        drift.append(
            f"{OPERATING_MODEL_SCHEMA.name} (an infeasible statement need not "
            "name the capacity that made it infeasible)")
    return drift


def check_alternative_schema() -> list[str]:
    """The alternatives contract, checked for the rot a schema silently acquires.

    Same shape as the other eight, plus the seven properties this artifact exists
    for. Each one is a clause of M6.4, and each would be easy to weaken by a
    well-meaning edit the code would happily agree with:

    * **the seven fields are all required on an alternative** — payer, actor,
      control_rights, quality_floor, cost_or_liability_transfer, required_demand
      and decision_flipping_assumption. An "optional" decision-flipping assumption
      is the field that makes a refusal a dead end;
    * **the kinds and the transformations are closed** — compared against
      `reconstruct.ALTERNATIVE_KINDS` and `reconstruct.TRANSFORMATIONS` from the
      module, and the two `allOf` clauses make "the current workflow performs a
      transformation" and "an entrant performs none" unrepresentable;
    * **a partner names at least two actors** — otherwise the kind is an incumbent
      adjustment wearing an entrant's label;
    * **a removed regulated sign-off cannot be expressed** — `ControlRight`'s
      clause pins `preserved` to true for `regulated_sign_off` and
      `exception_approval`, which is clause 1 made structural;
    * **a precedent cannot be admissible demand** — `DemandRecord`'s clauses pin
      `admissible` to false for `named_precedent` and `assumed`, and
      `DemandAssessment.precedent_contribution` is `const "none"`;
    * **a design carries exactly three alternatives** — `minItems` and `maxItems`
      are both 3, because "at least one" would let a generator drop the baseline;
    * **an overturn says so** — `AutomationComparison.overturned` is required, and
      `AutomationCase` requires both `sign_off_labour` and `exception_labour` even
      when they are 0.00.

    The live behaviour is proven against the Accounting intake in
    `tests/acceptance/test_m6_4.py`; this runs without a database and without
    importing the service package, so the contract can be checked on its own.
    """
    if not ALTERNATIVE_SCHEMA.exists():
        return [f"{ALTERNATIVE_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(ALTERNATIVE_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{ALTERNATIVE_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{ALTERNATIVE_SCHEMA.name} ($defs.{name} -> {ref})")
    for index, clause in enumerate(schema.get("oneOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(f"{ALTERNATIVE_SCHEMA.name} (oneOf[{index}] -> {ref})")

    alternative = defs.get("Alternative") or {}
    required = {
        "alternative_id", "label", "kind", "transformation", "payer", "actor",
        "control_rights", "quality_floor", "cost_or_liability_transfer",
        "required_demand", "decision_flipping_assumption", "economics",
        "net_benefit", "eligible", "ineligible_because", "rank",
    }
    if not required <= set(alternative.get("required") or []):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (Alternative does not require every field "
            "the ticket names)")

    props = alternative.get("properties") or {}
    kinds = (props.get("kind") or {}).get("enum")
    if kinds != _module_tuple("services/api/axiom/reasoning/reconstruct.py",
                              "ALTERNATIVE_KINDS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (kind enum is not "
            "reconstruct.ALTERNATIVE_KINDS)")
    if kinds != ["current_workflow", "incumbent_adjustment", "partner_or_entrant"]:
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (kind cannot express the three-way "
            "comparison)")

    transformations = (props.get("transformation") or {}).get("enum")
    if transformations != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "TRANSFORMATIONS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (transformation enum is not "
            "reconstruct.TRANSFORMATIONS)")
    for name in ("batching", "standardizing", "redistributing"):
        if name not in (transformations or []):
            drift.append(
                f"{ALTERNATIVE_SCHEMA.name} (transformation cannot express {name})")

    reasons = (props.get("ineligible_because") or {}).get("items") or {}
    if reasons.get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py",
            "INELIGIBILITY_REASONS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (ineligible_because enum is not "
            "reconstruct.INELIGIBILITY_REASONS)")

    right = defs.get("ControlRight") or {}
    right_props = right.get("properties") or {}
    if right_props.get("right", {}).get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "CONTROL_RIGHTS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (ControlRight.right enum is not "
            "reconstruct.CONTROL_RIGHTS)")
    if right_props.get("removable", {}).get("const") is not False:
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (ControlRight.removable is not const false)")
    pinned = [
        clause for clause in right.get("allOf") or []
        if (clause.get("if") or {}).get("properties", {})
        .get("right", {}).get("enum") == ["regulated_sign_off",
                                         "exception_approval"]
    ]
    if not pinned:
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (a regulated sign-off may be recorded as "
            "removed)")

    floor = (defs.get("QualityFloor") or {}).get("properties", {}).get("basis") or {}
    if floor.get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "QUALITY_FLOORS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (QualityFloor.basis enum is not "
            "reconstruct.QUALITY_FLOORS)")

    transfer = (defs.get("CostTransfer") or {}).get("properties") or {}
    if (transfer.get("direction") or {}).get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "TRANSFER_DIRECTIONS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (CostTransfer.direction enum is not "
            "reconstruct.TRANSFER_DIRECTIONS)")
    for name in ("amount", "charge", "effective_cost"):
        if name not in ((defs.get("CostTransfer") or {}).get("required") or []):
            drift.append(
                f"{ALTERNATIVE_SCHEMA.name} (CostTransfer does not carry {name}; a "
                "cost that moves is not a cost that disappears)")

    record = defs.get("DemandRecord") or {}
    if (record.get("properties") or {}).get("basis", {}).get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "DEMAND_EVIDENCE_KINDS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (DemandRecord.basis enum is not "
            "reconstruct.DEMAND_EVIDENCE_KINDS)")
    pinned = [
        clause for clause in record.get("allOf") or []
        if (clause.get("if") or {}).get("properties", {})
        .get("basis", {}).get("const") in ("named_precedent", "assumed")
        and ((clause.get("then") or {}).get("properties", {})
             .get("admissible", {}).get("const") is False)
    ]
    if len(pinned) != 2:
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (a precedent may be recorded as admissible "
            "paying demand)")

    refusal = (defs.get("DemandRefusal") or {}).get("properties", {}).get("code") or {}
    if refusal.get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "REFUSAL_CODES"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (DemandRefusal.code enum is not "
            "reconstruct.REFUSAL_CODES)")

    assessment = defs.get("DemandAssessment") or {}
    assessment_props = assessment.get("properties") or {}
    if assessment_props.get("precedent_contribution", {}).get("const") != "none":
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (DemandAssessment.precedent_contribution "
            "is not none)")
    if assessment_props.get("decision", {}).get("enum") != _module_tuple(
            "services/api/axiom/reasoning/reconstruct.py", "DEMAND_DECISIONS"):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (DemandAssessment.decision enum is not "
            "reconstruct.DEMAND_DECISIONS)")
    statuses = assessment_props.get("claimed_status", {}).get("enum")
    if statuses != _module_epistemic():
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (claimed_status enum is not "
            "domain.commands.EPISTEMIC)")

    design = defs.get("Design") or {}
    alternatives = (design.get("properties") or {}).get("alternatives") or {}
    if alternatives.get("minItems") != 3 or alternatives.get("maxItems") != 3:
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (a design does not carry exactly three "
            "alternatives)")
    if "refusal" not in (design.get("required") or []):
        drift.append(f"{ALTERNATIVE_SCHEMA.name} (a design names no refusal)")

    case = defs.get("AutomationCase") or {}
    for name in ("sign_off_labour", "exception_labour"):
        if name not in (case.get("required") or []):
            drift.append(
                f"{ALTERNATIVE_SCHEMA.name} (AutomationCase does not report {name})")
    comparison = defs.get("AutomationComparison") or {}
    if "overturned" not in (comparison.get("required") or []):
        drift.append(
            f"{ALTERNATIVE_SCHEMA.name} (a comparison need not say whether the "
            "proposal was overturned)")

    # The two Charge shapes and the two Capacity shapes must be the same shape.
    other = _other_schema_defs("operating-model.schema.json")
    for name in ("Charge", "Capacity"):
        mine = sorted((defs.get(name) or {}).get("required") or [])
        theirs = sorted((other.get(name) or {}).get("required") or [])
        if mine != theirs:
            drift.append(
                f"{ALTERNATIVE_SCHEMA.name} ({name} required list differs from "
                "operating-model.schema.json)")
    return drift


def _module_epistemic() -> list[str]:
    """`domain.commands.EPISTEMIC`, read by AST from the module that defines it."""
    return _module_tuple("services/api/axiom/domain/commands.py", "EPISTEMIC")


def check_experiment_schema() -> list[str]:
    """The field-experiment contract, checked for the rot a schema silently acquires.

    Same shape as the other nine, plus the properties this artifact exists for. Each
    one is a clause of M6.5, and each would be easy to weaken by a well-meaning edit
    the code would happily agree with:

    * **three record kinds, closed and enumerated** — `RECORD_KINDS` is compared from
      the module, and `Payment` is the only definition carrying an `amount`, so an
      invitation cannot be given one and a gate cannot read interest as money;
    * **interest cannot satisfy the gate** — `interest_contribution` and
      `outcome_contribution` are `const "none"`, and `CommitmentAssessment`'s clauses
      pin `satisfied: true` to at least one accepted payment and a ceiling of
      `sourced_report` or better, so a payload claiming the test is funded with an
      empty `accepted` list cannot validate;
    * **a payment's commitment flag follows its state** — `refunded` pins
      `commitment: false` and `ceiling: "unknown"`, so a refund cannot be presented as
      a commitment;
    * **a stop rule names its dimension** — `cost_ceiling` must declare a currency
      and be measured in money, and the other three must not carry one, which is what
      stops a ceiling of 240 being read as 240 hours;
    * **a terminal record carries a closure, and a closure is terminal** — two `allOf`
      clauses make both mismatches unrepresentable, so a test cannot close silently
      or be closed while it is still running;
    * **a draft is started=false with no readings, and missing owner or authorization
      is reported** — the three `Declaration` clauses require `draft_reasons` to name
      whichever nullable field is null;
    * **the lifecycle is the module's own tuple** — `LIFECYCLE_STATES`,
      `TERMINAL_STATES`, `CLOSURE_REASONS`, `DRAFT_REASONS`, `REFUSAL_CODES` and the
      three record kinds are all compared from `experiments.py`, so adding a state to
      the code and not to the contract fails this check rather than shipping a schema
      that permits a string nothing computes.

    The live behaviour is proven against the committed case file in
    `tests/acceptance/test_m6_5.py`; this runs without a database and without
    importing the service package, so the contract can be checked on its own.
    """
    if not EXPERIMENT_SCHEMA.exists():
        return [f"{EXPERIMENT_SCHEMA.name} (missing)"]
    try:
        schema = json.loads(EXPERIMENT_SCHEMA.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        return [f"{EXPERIMENT_SCHEMA.name} (invalid JSON: {exc.msg})"]
    drift: list[str] = []
    defs = schema.get("$defs") or {}
    for name, definition in defs.items():
        for ref in _refs(definition):
            if ref not in defs:
                drift.append(f"{EXPERIMENT_SCHEMA.name} ($defs.{name} -> {ref})")
    for index, clause in enumerate(schema.get("oneOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(f"{EXPERIMENT_SCHEMA.name} (oneOf[{index}] -> {ref})")
    for index, clause in enumerate(schema.get("allOf") or []):
        for ref in _refs(clause):
            if ref not in defs:
                drift.append(f"{EXPERIMENT_SCHEMA.name} (allOf[{index}] -> {ref})")

    module = "services/api/axiom/reasoning/experiments.py"

    declaration = defs.get("Declaration") or {}
    required = {
        "experiment_id", "label", "question", "rival_predictions", "cutoff",
        "comparison", "owner", "authorization", "budget", "success_boundary",
        "stop_rules", "rollback", "declared_sources",
    }
    if not required <= set(declaration.get("required") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Declaration does not require every field "
            "the ticket names)")

    predictions = ((declaration.get("properties") or {})
                   .get("rival_predictions") or {})
    if predictions.get("minItems") != 2:
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a declaration may carry one rival "
            "prediction, which discriminates nothing)")

    for name in ("owner", "authorization"):
        block = (declaration.get("properties") or {}).get(name) or {}
        if "null" not in [item.get("type") for item in block.get("oneOf") or []]:
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} (Declaration.{name} cannot be null, so a "
                "draft is unrepresentable)")

    clauses = declaration.get("allOf") or []
    for name in ("owner", "authorization"):
        found = False
        for clause in clauses:
            condition = (clause.get("if") or {}).get("properties", {})
            if condition.get(name, {}).get("type") != "null":
                continue
            contained = ((clause.get("then") or {}).get("properties", {})
                         .get("draft_reasons", {}).get("contains") or {})
            if str(contained.get("const", "")).startswith("missing_"):
                found = True
        if not found:
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} (a declaration with no {name} need not "
                "say it is a draft)")

    record = defs.get("Record") or {}
    record_required = {
        "schema_version", "experiment_id", "state", "terminal", "draft_reasons",
        "started", "attached", "closure", "spend", "currency", "budget",
    }
    if not record_required <= set(record.get("required") or []):
        drift.append(f"{EXPERIMENT_SCHEMA.name} (Record document shape)")
    states = ((record.get("properties") or {}).get("state") or {}).get("enum")
    if states != _module_tuple(module, "LIFECYCLE_STATES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Record.state enum is not "
            "experiments.LIFECYCLE_STATES)")

    closure = defs.get("Closure") or {}
    closure_states = ((closure.get("properties") or {}).get("state") or {}).get("enum")
    if closure_states != _module_tuple(module, "TERMINAL_STATES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Closure.state enum is not "
            "experiments.TERMINAL_STATES)")
    reasons = ((closure.get("properties") or {}).get("reason") or {}).get("$ref")
    if reasons != "#/$defs/ClosureReason":
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Closure.reason is not a ClosureReason)")
    if ((defs.get("ClosureReason") or {}).get("enum")
            != _module_tuple(module, "CLOSURE_REASONS")):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (ClosureReason enum is not "
            "experiments.CLOSURE_REASONS)")

    # A terminal record must carry a closure, and a closure must be terminal. Both
    # directions, because either one alone leaves `closed_for_review` optional.
    record_clauses = record.get("allOf") or []
    terminal = _module_tuple(module, "TERMINAL_STATES")
    if not any(
            (clause.get("if") or {}).get("properties", {}).get("state", {})
            .get("enum") == terminal
            and "closure" in (clause.get("then") or {}).get("required", ())
            for clause in record_clauses):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a terminal record need not carry a closure, "
            "so a breached stop rule could close silently)")
    if not any(
            (clause.get("if") or {}).get("properties", {}).get("state", {})
            .get("enum") == list(terminal)
            and (clause.get("then") or {}).get("properties", {})
                .get("terminal", {}).get("const") is True
            for clause in record_clauses):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a terminal record need not report "
            "terminal=true)")

    payment = defs.get("Payment") or {}
    if "amount" not in (payment.get("required") or []):
        drift.append(f"{EXPERIMENT_SCHEMA.name} (Payment does not carry an amount)")
    invitation = defs.get("Invitation") or {}
    if "amount" in (invitation.get("properties") or {}):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Invitation may carry an amount, so interest "
            "could be written as money)")
    payment_states = ((payment.get("properties") or {}).get("state") or {}).get("enum")
    if payment_states != _module_tuple(module, "PAYMENT_STATES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Payment.state enum is not "
            "experiments.PAYMENT_STATES)")
    for name in ("committed", "collected", "refunded"):
        if name not in (payment_states or []):
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} (Payment.state cannot express {name})")
    if not any(
            (clause.get("if") or {}).get("properties", {}).get("state", {})
            .get("const") == "refunded"
            and (clause.get("then") or {}).get("properties", {})
                .get("commitment", {}).get("const") is False
            for clause in payment.get("allOf") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a refunded payment may be recorded as a "
            "commitment)")

    invitation_states = ((invitation.get("properties") or {})
                         .get("state") or {}).get("enum")
    if invitation_states != _module_tuple(module, "INVITATION_STATES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Invitation.state enum is not "
            "experiments.INVITATION_STATES)")
    outcome_states = (((defs.get("Outcome") or {}).get("properties") or {})
                      .get("state") or {}).get("enum")
    if outcome_states != _module_tuple(module, "OUTCOME_STATES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Outcome.state enum is not "
            "experiments.OUTCOME_STATES)")

    refusal = (defs.get("AssessmentRefusal") or {}).get("properties", {}).get("code", {})
    if refusal.get("enum") != _module_tuple(module, "REFUSAL_CODES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (AssessmentRefusal.code enum is not "
            "experiments.REFUSAL_CODES)")
    if "invitation_is_not_payment" not in (refusal.get("enum") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (the gate cannot refuse an invitation by "
            "name)")

    assessment = defs.get("CommitmentAssessment") or {}
    props = assessment.get("properties") or {}
    for name in ("interest_contribution", "outcome_contribution"):
        if props.get(name, {}).get("const") != "none":
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} (CommitmentAssessment.{name} is not none)")
    if props.get("decision", {}).get("enum") != _module_tuple(
            module, "COMMITMENT_DECISIONS"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (CommitmentAssessment.decision enum is not "
            "experiments.COMMITMENT_DECISIONS)")
    if (props.get("claimed_status") or {}).get("enum") != _module_epistemic():
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (claimed_status enum is not "
            "domain.commands.EPISTEMIC)")
    if not any(
            (clause.get("if") or {}).get("properties", {}).get("satisfied", {})
            .get("const") is True
            and (clause.get("then") or {}).get("properties", {})
                .get("accepted", {}).get("minItems") == 1
            for clause in assessment.get("allOf") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a funded test need not name a payment)")

    rule = defs.get("StopRule") or {}
    kinds = ((rule.get("properties") or {}).get("kind") or {}).get("enum")
    if kinds != _module_tuple(module, "STOP_RULE_KINDS"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (StopRule.kind enum is not "
            "experiments.STOP_RULE_KINDS)")
    for name in ("cost_ceiling", "time_limit", "error_count", "attempt_ceiling"):
        if name not in (kinds or []):
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} (StopRule.kind cannot express {name})")
    if not any(
            (clause.get("if") or {}).get("properties", {}).get("kind", {})
            .get("const") == "cost_ceiling"
            and "currency" in (clause.get("then") or {}).get("required", ())
            for clause in rule.get("allOf") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a cost ceiling need not name its currency)")

    for name, expected in (("PREDICTION_SIDES", "implies"),
                           ("COMPARATORS", "comparator")):
        block = (defs.get("Prediction") if name == "PREDICTION_SIDES"
                 else defs.get("SuccessBoundary")) or {}
        declared = (((block.get("properties") or {}).get(expected) or {})
                    .get("enum"))
        if declared != _module_tuple(module, name):
            drift.append(
                f"{EXPERIMENT_SCHEMA.name} ({expected} enum is not "
                f"experiments.{name})")

    scopes = ((defs.get("Authorization") or {}).get("properties", {})
              .get("scopes") or {}).get("items", {}).get("enum")
    if scopes != _module_tuple(module, "AUTHORIZATION_SCOPES"):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Authorization.scopes enum is not "
            "experiments.AUTHORIZATION_SCOPES)")

    budget = defs.get("Budget") or {}
    if not {"max_cost", "max_attempts", "max_hours"} <= set(
            budget.get("required") or []):
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Budget does not carry all three dimensions)")

    simulation = defs.get("Simulation") or {}
    if ((simulation.get("properties") or {}).get("transport") or {}).get(
            "const") != "none":
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (Simulation.transport is not const none)")
    proof = (simulation.get("properties") or {}).get("commitment_proof") or {}
    if ((proof.get("properties") or {}).get("agrees") or {}).get(
            "const") is not True:
        drift.append(
            f"{EXPERIMENT_SCHEMA.name} (a simulation may report that the gate "
            "disagrees with itself)")
    return drift



def _other_schema_defs(name: str) -> dict[str, Any]:
    """One sibling contract's `$defs`, or an empty map if it is absent."""
    path = HERE / name
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("$defs") or {}
    except json.JSONDecodeError:
        return {}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    contract = load_contract()
    EXAMPLES.mkdir(parents=True, exist_ok=True)
    drift: list[str] = (list(check_source_schema())
                        + list(check_evidence_schema())
                        + list(check_retrieval_schema())
                        + list(check_frontier_schema())
                        + list(check_objection_schema())
                        + list(check_revision_schema())
                        + list(check_reasoning_schema())
                        + list(check_calculation_schema())
                        + list(check_operating_model_schema())
                        + list(check_alternative_schema())
                        + list(check_experiment_schema()))

    types = emit_types(contract)
    TS_OUT.parent.mkdir(parents=True, exist_ok=True)
    current = TS_OUT.read_text(encoding="utf-8") if TS_OUT.exists() else ""
    if args.check:
        if current != types:
            drift.append(str(TS_OUT.relative_to(ROOT)))
    else:
        TS_OUT.write_text(types, encoding="utf-8")

    examples = collect_examples(contract)
    for name, payload in sorted(examples.items()):
        target = EXAMPLES / f"{name}.json"
        blob = json.dumps(payload, indent=2, sort_keys=True) + "\n"
        if args.check:
            if not target.exists() or target.read_text(encoding="utf-8") != blob:
                drift.append(str(target.relative_to(ROOT)))
        else:
            target.write_text(blob, encoding="utf-8")

    index = {
        "contract_version": contract["info"]["version"],
        "openapi": contract["openapi"],
        "examples": sorted(examples),
    }
    index_path = EXAMPLES / "index.json"
    blob = json.dumps(index, indent=2) + "\n"
    if args.check:
        if not index_path.exists() or index_path.read_text(encoding="utf-8") != blob:
            drift.append(str(index_path.relative_to(ROOT)))
    else:
        index_path.write_text(blob, encoding="utf-8")

    if drift:
        print("contract drift detected:", file=sys.stderr)
        for item in drift:
            print(f"  {item}", file=sys.stderr)
        print("run: python packages/contracts/generate.py", file=sys.stderr)
        return 1
    print(f"contract ok: {len(examples)} examples, types at {TS_OUT.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
