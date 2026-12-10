"""AI-1 skill registry: one inspectable contract per skill, as data plus validation.

Handbook AI-1 asks for more than a prompt: every skill must publish the shape it
accepts, the permission scope it runs under, the outcomes it may return, the
tests that hold it, its version and the person who owns it. This module is the
registry, and it is deliberately importable without FastAPI or a provider, so a
test, a route and the web panel read the same facts.

Validation is split in two:

* `validate_registry()` checks structure and the closed vocabulary. It runs at
  import, so a malformed registry cannot be served;
* `validate_test_cases(repo_root)` checks that every named test still exists in
  the named module. It needs the checkout, so only the tests call it (a wheel
  does not ship the test tree).

Nothing here calls a model or writes a branch. A contract describes a preview.
"""

from __future__ import annotations

import copy
import hashlib
import json
import re
from pathlib import Path
from typing import Any, Iterable, Mapping

REGISTRY_VERSION = "v1-2026-12-10"

#: Every outcome a skill may return. The response envelope reports the one that
#: happened, so "fallback" cannot be read as "validated" and an abstention is
#: not silently counted as an invalid draft (D-42).
OUTCOMES = frozenset(
    {
        "draft",
        "abstention",
        "template_fallback",
        "envelope_refusal",
        "unavailable",
    }
)

#: What may leave the machine under the provider envelope's permission scope.
SENDABLE = frozenset(
    {
        "public_card_fields",
        "issued_excerpts",
        "requested_args",
        "retrieval_order",
    }
)

WITHHOLDABLE = frozenset(
    {
        "private_sources",
        "private_observations",
        "evidence_prose",
        "modeled_quantities_when_restricted",
        "withdrawn_claims",
        "blocked_cards",
        "raw_field_logs",
        "drill_answers",
        "source_text_outside_the_issued_span",
    }
)

EVIDENCE_KINDS = frozenset({"issued_excerpt", "evidence_card"})

CONTRACT_KEYS = frozenset(
    {
        "skill_id",
        "title",
        "summary",
        "version",
        "owner",
        "input_schema",
        "permission_scope",
        "allowed_outcomes",
        "rubric",
        "reason",
        "test_cases",
    }
)

SCOPE_KEYS = frozenset(
    {
        "envelope",
        "sends",
        "withholds",
        "mutates_branch",
        "max_excerpts",
        "max_excerpt_chars",
        "budget",
    }
)

VERSION_PATTERN = re.compile(r"^v\d+-\d{4}-\d{2}-\d{2}$")

#: The rubric labels are the evaluation instrument's criteria names, not prose.
#: `evaluation._criteria` uses exactly these strings, and a test compares both.
RUBRICS: dict[str, tuple[str, ...]] = {
    "deconstruct": ("usable process", "scoped open question"),
    "challenge": (
        "named rival",
        "discriminating question",
        "who can answer",
        "answer that would change the decision",
    ),
    "rewire": ("applicable patch", "owner", "burden", "rollback"),
    "drill": ("requested family", "requested phase", "blind answer"),
    "battle-card": ("permitted claim ids", "permitted risk ids", "permitted action ids"),
    "stress": ("named condition", "falsifiable prediction", "measurable check", "reversal"),
    "audit": (
        "five-case coverage",
        "permitted node ids",
        "missing fact for each hold",
        "release names its evidence",
    ),
    "teach-defend": (
        "teach-back prompt",
        "bounded model answer",
        "named rival",
        "evidence that would change it",
        "self-mark",
    ),
}

#: The skills this release serves. `actions.MODELS` must have exactly these keys
#: (asserted in `api/tests/test_skills.py`), so a new action cannot ship without
#: a contract and a contract cannot describe an action nobody serves.
SKILL_IDS: tuple[str, ...] = (
    "deconstruct",
    "challenge",
    "rewire",
    "stress",
    "audit",
    "teach-defend",
    "drill",
    "battle-card",
)


def _input(
    properties: Mapping[str, Any], required: Iterable[str] = ()
) -> dict[str, Any]:
    """A compact JSON Schema for the skill's `args` object."""
    return {
        "type": "object",
        "properties": dict(properties),
        "required": list(required),
        "additionalProperties": False,
    }


def _scope(
    sends: Iterable[str],
    withholds: Iterable[str],
    *,
    max_excerpts: int = 3,
    max_excerpt_chars: int = 12_000,
) -> dict[str, Any]:
    return {
        "envelope": "provider",
        "sends": sorted(sends),
        "withholds": sorted(withholds),
        "mutates_branch": False,
        "max_excerpts": max_excerpts,
        "max_excerpt_chars": max_excerpt_chars,
        "budget": "daily_budget_microusd",
    }


_BASE_SENDS = ("public_card_fields", "issued_excerpts", "requested_args")
_BASE_WITHHOLDS = (
    "private_sources",
    "private_observations",
    "evidence_prose",
    "modeled_quantities_when_restricted",
    "withdrawn_claims",
    "blocked_cards",
)


def _contract(
    skill_id: str,
    title: str,
    summary: str,
    input_schema: dict[str, Any],
    outcomes: Iterable[str],
    test_cases: Iterable[tuple[str, str, str]],
    *,
    sends: Iterable[str] = _BASE_SENDS,
    withholds: Iterable[str] = _BASE_WITHHOLDS,
    version: str = REGISTRY_VERSION,
) -> dict[str, Any]:
    return {
        "skill_id": skill_id,
        "title": title,
        "summary": summary,
        "version": version,
        "owner": "AXIOM W6c - AI-1 skill registry",
        "input_schema": input_schema,
        "permission_scope": _scope(sends, withholds),
        "allowed_outcomes": list(outcomes),
        "rubric": list(RUBRICS[skill_id]),
        "reason": {
            "node": "required",
            "evidence": "required_when_permitted",
            "ids": sorted(EVIDENCE_KINDS),
        },
        "test_cases": [
            {"id": case_id, "module": module, "test": test}
            for case_id, module, test in test_cases
        ],
    }


_SKILLS_TEST = "api/tests/test_skills.py"
_EVAL_TEST = "api/tests/test_evaluation_corpus.py"


SKILLS: tuple[dict[str, Any], ...] = (
    _contract(
        "deconstruct",
        "Deconstruct",
        "Turn a topic, lens and issued excerpts into a route draft: payer, trigger, "
        "outcome, ordered steps, one scoped open question, and one reason tied to a "
        "node and a permitted evidence identifier.",
        _input(
            {
                "topic": {"type": "string", "minLength": 1, "maxLength": 2000},
                "mode": {
                    "type": "string",
                    "enum": ["business", "career", "workflow"],
                    "default": "business",
                },
            },
            ["topic"],
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("deconstruct-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("deconstruct-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
            ("deconstruct-unit-of-work", _EVAL_TEST, "test_unit_of_work_is_preserved_through_the_route"),
        ],
        sends=(*_BASE_SENDS, "retrieval_order"),
        withholds=(*_BASE_WITHHOLDS, "source_text_outside_the_issued_span"),
    ),
    _contract(
        "challenge",
        "Challenge",
        "Name one falsifiable rival mechanism for a process card, who can answer it, "
        "the answer that would change the decision, and the failure if it is ignored.",
        _input({}),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("challenge-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("challenge-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
    ),
    _contract(
        "rewire",
        "Re-Wire",
        "Propose typed edits that test a desired outcome, with an owner, the burden, "
        "the guard, the evidence requirement and the rollback.",
        _input(
            {
                "desired_outcome": {"type": ["string", "null"], "maxLength": 500},
                "option": {
                    "type": "string",
                    "enum": ["default", "incumbent_responds", "borrow_mechanism"],
                    "default": "default",
                },
            }
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal", "unavailable"],
        [
            ("rewire-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("rewire-unavailable", _SKILLS_TEST, "test_a_fallback_that_cannot_reference_the_branch_is_a_refusal"),
            ("rewire-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
    ),
    _contract(
        "stress",
        "Stress",
        "Pick the condition whose failure most changes the recommendation, with an "
        "observable prediction, a measurable check and the result that would reverse it. "
        "Given a frozen contract, a candidate patch, a scenario suite and a budget, also "
        "return a deterministic result per scenario and the unmodeled obstacles that need evidence.",
        _input(
            {
                "lever": {
                    "type": "string",
                    "enum": ["capacity", "demand", "handoff", "price"],
                    "default": "capacity",
                },
                "magnitude_bps": {
                    "type": "integer",
                    "minimum": 500,
                    "maximum": 10000,
                    "default": 2000,
                },
                "contract": {
                    "type": "object",
                    "description": "Frozen weekly demand_units and capacity_units.",
                },
                "candidate_patch": {
                    "type": "object",
                    "description": "capacity_delta_bps the candidate patch changes capacity by.",
                },
                "scenarios": {
                    "type": "array",
                    "maxItems": 12,
                    "description": "Scenario suite: id, kind (spike, skeptical_buyer, "
                    "slow_handoff, price_cut) and magnitude_bps.",
                },
                "budget": {"type": "object", "description": "max_scenarios."},
                "willingness_to_buy": {
                    "type": "object",
                    "description": "A sourced constraint: the excerpt_id of an issued excerpt.",
                },
            }
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("stress-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("stress-spike-fails-capacity", _SKILLS_TEST, "test_a_spike_can_fail_capacity_and_a_skeptical_buyer_opens_a_demand_question"),
            ("stress-provider-checked", _SKILLS_TEST, "test_a_provider_stress_that_passes_a_failing_spike_is_replaced"),
            ("stress-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
    ),
    _contract(
        "audit",
        "Audit",
        "Build a five-case ambiguity audit: a hold or release decision per card, the "
        "missing fact that would resolve each hold, and the evidence state behind each release; "
        "list unsupported statements, missing checks, stale decisions and linked corrections.",
        _input(
            {
                "scope": {
                    "type": "string",
                    "enum": ["evidence", "gates", "ownership"],
                    "default": "evidence",
                },
                "statements": {
                    "type": "array",
                    "maxItems": 8,
                    "description": "Statements to audit: id, claim_topic, text and the "
                    "excerpt_id of the quote cited for it.",
                },
                "decisions": {
                    "type": "array",
                    "maxItems": 8,
                    "description": "Review decisions: id and the decided_rev the caller believes. The server reads "
                    "frozen decision runs; a caller value can only narrow, never override.",
                },
            }
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("audit-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("audit-quote-for-cash", _SKILLS_TEST, "test_a_supported_wait_time_quote_cannot_support_a_cash_claim"),
            ("audit-provider-checked", _SKILLS_TEST, "test_a_provider_audit_that_accepts_quote_for_cash_is_replaced"),
            ("audit-valid-zero", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
    ),
    _contract(
        "teach-defend",
        "Teach/defend",
        "Ask one teach-back prompt, give a bounded model answer, name the strongest "
        "rival and the evidence that would change the answer, and a self-mark.",
        _input(
            {
                "mode": {
                    "type": "string",
                    "enum": ["teach", "defend"],
                    "default": "teach",
                }
            }
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("teach-defend-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("teach-defend-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
        withholds=(*_BASE_WITHHOLDS, "drill_answers"),
    ),
    _contract(
        "drill",
        "Drill",
        "Choose one offered family and the requested phase, and write a lead-in that "
        "does not reveal the answer.",
        _input(
            {
                "phase": {
                    "type": "string",
                    "enum": ["mechanism", "transfer"],
                    "default": "mechanism",
                },
                "families": {
                    "type": "array",
                    "items": {
                        "type": "string",
                        "enum": [
                            "capacity_and_bottleneck",
                            "accountable_handoff",
                            "missing_input",
                            "cross_sector",
                        ],
                    },
                    "minItems": 1,
                    "maxItems": 4,
                },
            }
        ),
        ["draft", "template_fallback"],
        [
            ("drill-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("drill-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
        withholds=(*_BASE_WITHHOLDS, "drill_answers"),
    ),
    _contract(
        "battle-card",
        "Battle-card",
        "Select permitted claim, risk, question and candidate identifiers for the "
        "requested document format, and refuse when none is permitted.",
        _input(
            {
                "format": {
                    "type": "string",
                    "enum": ["interview", "pilot"],
                    "default": "interview",
                }
            }
        ),
        ["draft", "abstention", "template_fallback", "envelope_refusal"],
        [
            ("battle-card-contract", _SKILLS_TEST, "test_every_action_returns_a_permitted_reason"),
            ("battle-card-held-out", _EVAL_TEST, "test_each_held_out_condition_is_present_and_scored"),
        ],
    ),
)

BY_ID: dict[str, dict[str, Any]] = {contract["skill_id"]: contract for contract in SKILLS}


class SkillRegistryError(ValueError):
    """The registry is incomplete or inconsistent; the app must not serve it."""


def skill_ids() -> tuple[str, ...]:
    return tuple(contract["skill_id"] for contract in SKILLS)


def contract_for(skill_id: str) -> dict[str, Any]:
    """A deep copy, so a response cannot mutate the registry by accident."""
    try:
        return copy.deepcopy(BY_ID[skill_id])
    except KeyError as missing:
        raise KeyError(f"no skill named {skill_id!r}") from missing


def all_contracts() -> list[dict[str, Any]]:
    return [contract_for(skill_id) for skill_id in skill_ids()]


def registry_digest() -> str:
    payload = json.dumps(list(SKILLS), sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _is_text(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def validate_registry(contracts: Iterable[Mapping[str, Any]] = SKILLS) -> list[str]:
    """Return every structural problem; raise with all of them when non-empty."""
    problems: list[str] = []
    seen: set[str] = set()
    case_ids: set[str] = set()
    for contract in contracts:
        name = contract.get("skill_id") if isinstance(contract, Mapping) else None
        where = f"skill {name!r}"
        if not isinstance(contract, Mapping):
            problems.append("a contract is not a mapping")
            continue
        keys = set(contract)
        if keys != CONTRACT_KEYS:
            problems.append(
                f"{where}: keys differ: missing {sorted(CONTRACT_KEYS - keys)}, "
                f"unexpected {sorted(keys - CONTRACT_KEYS)}"
            )
            continue
        if not _is_text(name):
            problems.append(f"{where}: skill_id is empty")
        elif name in seen:
            problems.append(f"{where}: duplicate skill id")
        seen.add(str(name))
        if name not in SKILL_IDS:
            problems.append(f"{where}: skill is not in SKILL_IDS")
        for key in ("title", "summary", "owner"):
            if not _is_text(contract.get(key)):
                problems.append(f"{where}: {key} is empty")
        if not VERSION_PATTERN.match(str(contract.get("version", ""))):
            problems.append(f"{where}: version is not vN-YYYY-MM-DD")

        schema = contract.get("input_schema")
        if not isinstance(schema, dict):
            problems.append(f"{where}: input_schema is not an object")
        else:
            if schema.get("type") != "object":
                problems.append(f"{where}: input_schema type is not object")
            properties = schema.get("properties")
            required = schema.get("required")
            if not isinstance(properties, dict):
                problems.append(f"{where}: input_schema has no properties object")
            if not isinstance(required, list):
                problems.append(f"{where}: input_schema has no required list")
            elif not isinstance(properties, dict) or not set(required) <= set(properties):
                problems.append(f"{where}: a required arg has no property")
            if schema.get("additionalProperties") is not False:
                problems.append(f"{where}: input_schema does not forbid extra args")

        scope = contract.get("permission_scope")
        if not isinstance(scope, dict):
            problems.append(f"{where}: permission_scope is not an object")
        else:
            if set(scope) != SCOPE_KEYS:
                problems.append(f"{where}: permission scope keys differ")
            if scope.get("envelope") != "provider":
                problems.append(f"{where}: permission scope is not a provider envelope")
            sends = scope.get("sends")
            withholds = scope.get("withholds")
            if not isinstance(sends, list) or not sends or not set(sends) <= SENDABLE:
                problems.append(f"{where}: sends is empty or outside the vocabulary")
            if (
                not isinstance(withholds, list)
                or not withholds
                or not set(withholds) <= WITHHOLDABLE
            ):
                problems.append(f"{where}: withholds is empty or outside the vocabulary")
            if scope.get("mutates_branch") is not False:
                problems.append(f"{where}: permission scope claims a branch mutation")
            if not isinstance(scope.get("max_excerpts"), int) or not 1 <= scope["max_excerpts"] <= 3:
                problems.append(f"{where}: max_excerpts is not 1..3")
            if (
                not isinstance(scope.get("max_excerpt_chars"), int)
                or scope["max_excerpt_chars"] <= 0
            ):
                problems.append(f"{where}: max_excerpt_chars is not positive")
            if not _is_text(scope.get("budget")):
                problems.append(f"{where}: no budget is named")

        outcomes = contract.get("allowed_outcomes")
        if not isinstance(outcomes, list) or not outcomes:
            problems.append(f"{where}: allowed_outcomes is empty")
        else:
            if len(set(outcomes)) != len(outcomes):
                problems.append(f"{where}: allowed_outcomes repeats")
            if not set(outcomes) <= OUTCOMES:
                problems.append(f"{where}: allowed_outcomes is outside the vocabulary")
            if "draft" not in outcomes:
                problems.append(f"{where}: allowed_outcomes cannot return a draft")

        rubric = contract.get("rubric")
        if not isinstance(rubric, list) or not rubric or not all(_is_text(item) for item in rubric):
            problems.append(f"{where}: rubric is empty or has a non-string")
        elif len(set(rubric)) != len(rubric):
            problems.append(f"{where}: rubric repeats")
        elif tuple(rubric) != RUBRICS.get(str(name), ()):
            problems.append(f"{where}: rubric does not match RUBRICS")

        reason = contract.get("reason")
        if not isinstance(reason, dict):
            problems.append(f"{where}: reason is not an object")
        else:
            if reason.get("node") != "required":
                problems.append(f"{where}: reason does not require a node")
            if reason.get("evidence") != "required_when_permitted":
                problems.append(f"{where}: reason does not require permitted evidence")
            ids = reason.get("ids")
            if not isinstance(ids, list) or set(ids) != EVIDENCE_KINDS:
                problems.append(f"{where}: reason ids are not the issued excerpt/card pair")

        cases = contract.get("test_cases")
        if not isinstance(cases, list) or len(cases) < 2:
            problems.append(f"{where}: fewer than two test cases")
            continue
        for case in cases:
            if not isinstance(case, Mapping):
                problems.append(f"{where}: a test case is not an object")
                continue
            case_id = case.get("id")
            if not _is_text(case_id):
                problems.append(f"{where}: a test case has no id")
            elif case_id in case_ids:
                problems.append(f"{where}: duplicate test case id {case_id!r}")
            case_ids.add(str(case_id))
            if not _is_text(case.get("module")) or not _is_text(case.get("test")):
                problems.append(f"{where}: test case {case_id!r} lacks module/test")
            if not str(case.get("test", "")).startswith("test_"):
                problems.append(f"{where}: test case {case_id!r} is not a test function")

    missing_skills = set(SKILL_IDS) - seen
    if missing_skills:
        problems.append(f"missing skills: {sorted(missing_skills)}")
    if problems:
        raise SkillRegistryError("; ".join(problems))
    return problems


def validate_test_cases(repo_root: str | Path) -> list[str]:
    """Assert every named test still exists in its named module.

    A registry that points at deleted tests is worse than none: it advertises a
    guarantee nobody checks. The module path is relative to the checkout root.
    """
    root = Path(repo_root).resolve()
    problems: list[str] = []
    for contract in SKILLS:
        for case in contract["test_cases"]:
            module = root / str(case["module"])
            if not module.is_file():
                problems.append(
                    f"{contract['skill_id']}/{case['id']}: {case['module']} is missing"
                )
                continue
            body = module.read_text(encoding="utf-8")
            if f"def {case['test']}(" not in body:
                problems.append(
                    f"{contract['skill_id']}/{case['id']}: "
                    f"{case['module']} has no {case['test']}()"
                )
    if problems:
        raise SkillRegistryError("; ".join(problems))
    return problems


# Fail fast: a malformed contract never reaches a response.
validate_registry()
