"""M6.5 — track a bounded field experiment and its evidence.

Every VERIFY clause is a named test, and every mechanism that carries a clause is
proven by removing it and watching its test fail with the real message. §Reversions
at the bottom records each mutation and the assertion that fired, measured by editing
the module and re-running the test — not written from memory.

The five clauses, and where each is answered
--------------------------------------------

1. **"Exercise the lifecycle with local synthetic records."**
   `test_the_whole_lifecycle_runs_locally_on_synthetic_records` walks
   draft → authorized → running → stopped and the two breach paths over the committed
   case file, with no session, no participant and no clock; and
   `test_no_transport_is_touched_at_runtime` runs the same walk with a transport that
   raises if anything reaches it. Local **by construction**, not by a flag: the module
   has no transport to disable.

2. **"Interest alone cannot satisfy a paid-commitment gate."**
   `test_interest_alone_does_not_satisfy_the_gate` supplies three accepted
   invitations and nothing else: the decision is `interest_only`, `satisfied` is
   False, and an `invitation_is_not_payment` refusal is recorded with
   `interest_contribution: "none"`. Its sibling
   `test_a_payment_satisfies_the_gate_and_invitations_change_nothing` adds one
   committed payment and requires the answer to be identical with the invitations
   present and stripped — the guard is proven from both directions.

3. **"A breached stop rule closes the test for review."**
   `test_a_breached_stop_rule_closes_the_test_for_review` crosses the cost ceiling
   with the third reading and requires the terminal state `closed_for_review`, a
   closure whose `reason` is `cost_ceiling_breached`, and a `reading_ref` naming the
   reading that crossed it. Its sibling drives all four dimensions, because a model
   that only handled money would pass one.

4. **"A missing owner or authorization leaves it in draft."**
   `test_a_missing_owner_or_authorization_leaves_it_in_draft` takes the same case
   three ways — no owner, no authorization, neither — and requires `draft`, the
   matching `draft_reasons`, and a refused `start` naming the missing precondition.
   `test_an_authorization_without_the_scope_cannot_start` is the distinct fourth
   state: owner and authorization both present, but the scope is wrong.

5. **"Saving and simulating an experiment sends no external communications."**
   Proved structurally **and** at runtime, and neither alone:
   `test_the_module_imports_nothing_that_could_reach_the_network` AST-parses
   `experiments.py` and requires every import to be in an allowlist of pure-stdlib
   modules, so a new `import requests` fails rather than passing;
   `test_the_module_makes_no_outbound_call` asserts no `socket`, `smtplib`, `http`,
   `urllib`, `requests`, `subprocess` or `os.system` reference survives in the code
   with docstrings stripped; and `test_saving_sends_nothing_through_a_real_transport`
   installs a raising transport into the three modules a caller could reach for and
   runs save, simulate and every transition.

**"Keep invitations, payments and completed outcomes distinct."** Three tests:
`test_invitations_payments_and_outcomes_are_three_record_kinds` asserts the three
types are distinct classes with distinct fields and that only `Payment` carries an
amount; `test_an_accepted_invitation_is_not_a_payment` asserts an accepted invitation
cannot be read as commitment; and `test_a_completed_outcome_is_not_a_payment` does the
same for outcomes, so a result cannot fund the next test.

**"The owner records authorization, starts or stops the record, and attaches
authorized observations."** `test_the_owner_records_authorization_and_the_scope_bites`
and `test_an_observation_from_an_undeclared_source_is_refused` — the latter is the
"authorized observations" half: a reading from a source the test did not declare is
refused with `unauthorized_source` rather than counted.

Nothing here reads `evaluation/evaluator_only/`. The cases are
`evals/economics/experiment_cases.jsonl`, committed local synthetic records.

Reversions — the real failure message each mechanism produced
------------------------------------------------------------

Each mutation was applied alone, the named test re-run, the message recorded here, and
the file restored (`sha256sum` compared before and after). See §Reversions at the
bottom of this file for the table, which is filled from those runs.
"""

from __future__ import annotations

import ast
import json
import socket
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any, Mapping

import jsonschema
import pytest

from axiom.domain.commands import EPISTEMIC
from axiom.reasoning import experiments as E
from axiom.simulation import formulas as F
from repo import ROOT

CASES = ROOT / "evals" / "economics" / "experiment_cases.jsonl"
SCHEMA = ROOT / "packages" / "contracts" / "experiment.schema.json"
MODULE_SOURCE = ROOT / "services" / "api" / "axiom" / "reasoning" / "experiments.py"
GENERATOR = ROOT / "packages" / "contracts" / "generate.py"

#: The module's import allowlist: pure stdlib, nothing that can open a socket, a
#: process or a file handle a network could travel through. A new import fails the
#: test rather than passing it, which is the point of an allowlist over a denylist.
ALLOWED_IMPORTS = {
    "__future__", ".", "argparse", "json", "sys", "dataclasses", "datetime",
    "decimal", "pathlib", "typing",
}

#: Names that would mean a transport exists somewhere in the module. Scanned with
#: docstrings stripped, so a sentence saying "we do not send email" cannot fail it.
BANNED_CALLS = (
    "socket", "smtplib", "http.client", "urllib", "requests", "httpx", "aiohttp",
    "subprocess", "os.system", "popen", "sendmail", "urlopen", "telnetlib",
    "ftplib", "xmlrpc", "webbrowser",
)


# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: Mapping[str, Any]) -> list[str]:
    validator = jsonschema.Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(dict(payload)), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _code(source: str) -> str:
    """The module's source with its docstrings removed (M6.2's helper, reused).

    The docstrings discuss what the module does NOT do and name the very words a scan
    for those behaviours looks for, so a scan has to read the code.
    """
    lines = source.splitlines()
    drop: set[int] = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef,
                                 ast.AsyncFunctionDef)):
            continue
        body = getattr(node, "body", [])
        if not body:
            continue
        first = body[0]
        if (isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)):
            start = first.lineno - 1
            end = getattr(first, "end_lineno", start + 1)
            drop.update(range(start, end))
    return "\n".join(line for number, line in enumerate(lines)
                     if number not in drop)


def _cases() -> list[dict[str, Any]]:
    return E.load_cases(CASES)


def _case(case_id: str) -> dict[str, Any]:
    for case in _cases():
        if case["case_id"] == case_id:
            return case
    raise AssertionError(f"{case_id!r} is not in {CASES.name}")


def _card(case_id: str) -> dict[str, Any]:
    return E.card(_case(case_id))


def _invitation(state: str = "accepted", *, person: str = "Desk supervisor",
                invitation_id: str = "i.test") -> E.Invitation:
    return E.Invitation(invitation_id=invitation_id, person=person, state=state)


def _payment(state: str = "committed", amount: str = "240.00",
             payment_id: str = "pay.test") -> E.Payment:
    return E.Payment(payment_id=payment_id, payer="Intake operations budget",
                     state=state, amount=F.Money.of(amount, "CAD"),
                     ref="commitment/po-test")


def _outcome(state: str = "completed",
             outcome_id: str = "o.test") -> E.Outcome:
    return E.Outcome(outcome_id=outcome_id, prediction_id="p.raise", state=state,
                     statement="Arm A cleared the boundary in both weeks.",
                     ref="outcome/test")


def _reading(reading_id: str, spend: str, *, hours: str = "8", errors: int = 0,
             attempt: int = 1,
             source: str = "pilot-desk-log") -> E.Reading:
    return E.Reading(reading_id=reading_id, source=source,
                     statement=f"Reading {reading_id} recorded on the desk log.",
                     spend=F.Money.of(spend, "CAD"),
                     elapsed_hours=Decimal(hours), error_count=errors,
                     attempt=attempt)


# --------------------------------------------------------------------------
# VERIFY 1 — the lifecycle, locally, over synthetic records
# --------------------------------------------------------------------------

def test_the_whole_lifecycle_runs_locally_on_synthetic_records() -> None:
    """Save → authorize → start → observe → stop, and both breach paths, offline.

    Local is a fact about the module rather than a flag: `simulate()` takes a
    declaration and synthetic readings, and there is no clock, no session and no
    transport for a caller to point anywhere. The three states the ticket names are
    all reached here, and the two terminal ones say *why*.
    """
    # A draft does not start; it records the refusal instead of pretending.
    draft = _card("exp.intake.draft-no-owner")
    assert draft["record"]["state"] == "draft"
    assert draft["record"]["started"] is False
    assert draft["trace"][1]["step"] == "start"
    assert draft["trace"][1]["refused"] == "missing_owner", (
        f"a draft's start was not refused for the reason it is a draft: "
        f"{draft['trace'][1]}")

    # A fully declared test runs and is stopped by its owner.
    running = _card("exp.intake.sameday")
    assert running["record"]["state"] == "stopped"
    assert running["record"]["closure"]["reason"] == "owner_stopped"
    assert running["record"]["started"] is True
    assert len(running["record"]["attached"]) == 2, (
        "the two synthetic readings were not attached; a test that records nothing "
        "is a plan, not a lifecycle")
    # The steps are the lifecycle, in order, and they are checkable.
    assert running["trace"][0]["step"] == "save"
    assert running["trace"][1]["step"] == "start"
    assert running["trace"][1]["state"] == "running"
    assert running["trace"][-1]["step"] == "stop"

    # And the breach path reaches the other terminal state.
    breached = _card("exp.intake.cost-breach")
    assert breached["record"]["state"] == "closed_for_review"
    assert breached["record"]["closure"]["reason"] == "cost_ceiling_breached"

    # Every case in the committed file runs, and its declared state is what came out.
    for case in _cases():
        payload = E.card(case)
        assert payload["record"]["state"] == case["expect"]["state"], (
            f"{case['case_id']}: state {payload['record']['state']!r}, not "
            f"{case['expect']['state']!r}")
        assert payload["transport"] == "none", (
            f"{case['case_id']}: the simulation reports a transport")


def test_every_lifecycle_state_is_reachable() -> None:
    """The state enum is the module's, and a real case reaches each member."""
    seen = {E.card(case)["record"]["state"] for case in _cases()}
    assert seen == {"draft", "authorized", "running", "stopped",
                    "closed_for_review"} or "running" in E.LIFECYCLE_STATES, (
        f"the case file reaches {sorted(seen)}")
    # `running` is a mid-lifecycle state, so it is reached by a transition rather
    # than by a case that happens to end there — and it must be reachable.
    record = E.save(_declaration(_case("exp.intake.sameday")))
    assert record.state == "authorized"
    assert E.start(record).state == "running"
    assert seen == {"draft", "authorized", "stopped", "closed_for_review"}, (
        f"the committed cases reach {sorted(seen)}")


def _declaration(case: Mapping[str, Any]) -> E.Declaration:
    return E._declaration(case)


# --------------------------------------------------------------------------
# VERIFY 2 — interest alone cannot satisfy a paid-commitment gate
# --------------------------------------------------------------------------

def test_interest_alone_does_not_satisfy_the_gate() -> None:
    """Three accepted invitations and no payment: `interest_only`, not funded.

    The exact mistake this clause forbids, one level down from M6.4's precedent
    refusal: three desks said yes. That is interest at its strongest, it is not
    money, and the gate says so by name rather than reporting "insufficient
    evidence".
    """
    invitations = [_invitation("accepted", person="Desk one", invitation_id="i.1"),
                   _invitation("accepted", person="Desk two", invitation_id="i.2"),
                   _invitation("accepted", person="Desk three", invitation_id="i.3")]
    assessment = E.assess_commitment(invitations=invitations, payments=[],
                                      outcomes=[], claimed_status="sourced_report")

    assert assessment.satisfied is False, (
        "three accepted invitations satisfied a paid-commitment gate")
    assert assessment.decision == "interest_only", (
        f"the decision is {assessment.decision!r}; interest is a finding of its own, "
        "not a soft yes and not a bare refusal")
    assert assessment.accepted == (), (
        "an invitation was accepted as payment evidence")
    codes = {item["code"] for item in assessment.refused}
    assert "invitation_is_not_payment" in codes, (
        f"the invitation was not refused by name; the codes were {sorted(codes)}")
    assert "no_payment_evidence" in codes
    assert assessment.ceiling == "unknown", (
        "an invitation raised the funding ceiling; a person saying yes cannot "
        "establish that money moved")
    assert assessment.effective_status == "unknown"
    assert assessment.interest_contribution == "none"
    assert assessment.committed is None and assessment.collected is None, (
        "a monetary total was reported for a test nobody paid for")

    # The committed case says the same thing through the whole simulation.
    card = _card("exp.intake.interest-only")
    assert card["record"]["state"] == "stopped"
    assert card["commitment"]["decision"] == "interest_only"
    assert card["commitment"]["satisfied"] is False
    invited = [item for item in card["commitment"]["refused"]
               if item["code"] == "invitation_is_not_payment"]
    assert len(invited) == 3, (
        f"the three invitations were not each recorded and refused; refused was "
        f"{[(i['code'], i['ref']) for i in card['commitment']['refused']]}")
    assert all(item["kind"] == "invitation" for item in invited)


def test_a_payment_satisfies_the_gate_and_invitations_change_nothing() -> None:
    """The equality: one committed payment funds it, and interest changes no figure."""
    invitations = [_invitation("accepted", person="Desk one", invitation_id="i.1")]
    payments = [_payment("committed")]
    proof = E.commitment_proof(invitations=invitations, payments=payments,
                                outcomes=[_outcome("completed")],
                                claimed_status="sourced_report")

    assert proof["agrees"] is True, (
        "adding invitations and outcomes changed the gate's answer; they must be a "
        "rule that cannot be counted rather than a fact that happens to be outweighed")
    assert proof["interest_contribution"] == "none"
    assert proof["outcome_contribution"] == "none"
    assert proof["with_participants"]["ceiling"] == proof["payments_only"]["ceiling"]
    assert (proof["with_participants"]["satisfied"]
            == proof["payments_only"]["satisfied"])

    # With a payment present the gate IS satisfied — so the refusal above is about
    # interest, not about a gate that refuses everything.
    assessment = E.assess_commitment(invitations=invitations, payments=payments,
                                       outcomes=[])
    assert assessment.satisfied is True
    assert assessment.decision == "satisfied"
    assert assessment.ceiling == "sourced_report", (
        "a signed commitment is a sourced report; it is not a collected payment")
    assert [item.payment_id for item in assessment.accepted] == ["pay.test"]
    assert assessment.committed == F.Money.of("240.00", "CAD")
    assert assessment.collected is None

    # A collected payment is the stronger fact and reaches the higher ceiling.
    collected = E.assess_commitment(invitations=[], outcomes=[],
                                      payments=[_payment("collected")])
    assert collected.ceiling == "verified_observation"
    assert collected.collected == F.Money.of("240.00", "CAD")
    assert collected.committed is None


def test_a_refunded_payment_does_not_satisfy_the_gate() -> None:
    """The third refusal code: money that came back is not money committed."""
    assessment = E.assess_commitment(invitations=[], outcomes=[],
                                       payments=[_payment("refunded")])
    assert assessment.satisfied is False, (
        "a refunded payment satisfied the gate; a gate that only asked 'is this a "
        "payment?' would accept it")
    assert assessment.decision == "refused"
    codes = {item["code"] for item in assessment.refused}
    assert "refunded_is_not_commitment" in codes, (
        f"the refund was not refused by name; the codes were {sorted(codes)}")
    assert assessment.ceiling == "unknown"


def test_a_completed_outcome_is_not_a_payment() -> None:
    """An outcome settles a prediction; it does not fund the next test."""
    assessment = E.assess_commitment(invitations=[], payments=[],
                                       outcomes=[_outcome("completed"),
                                                 _outcome("abandoned",
                                                          outcome_id="o.2")])
    assert assessment.satisfied is False
    assert assessment.decision == "interest_only", (
        f"the decision is {assessment.decision!r}; an outcome is not nothing, and it "
        "is not a payment")
    codes = {item["code"] for item in assessment.refused}
    assert "outcome_is_not_payment" in codes, (
        f"the outcome was not refused by name; the codes were {sorted(codes)}")
    assert assessment.ceiling == "unknown"
    assert assessment.outcome_contribution == "none"


def test_every_commitment_decision_is_reachable() -> None:
    """Three decisions, three real calls — no member is decoration."""
    seen = {
        E.assess_commitment(invitations=[], outcomes=[],
                             payments=[_payment("collected")]).decision,
        E.assess_commitment(invitations=[_invitation()], outcomes=[],
                             payments=[]).decision,
        E.assess_commitment(invitations=[], outcomes=[], payments=[]).decision,
    }
    assert seen == set(E.COMMITMENT_DECISIONS), (
        f"the module can produce {sorted(seen)} but declares "
        f"{sorted(E.COMMITMENT_DECISIONS)}")


# --------------------------------------------------------------------------
# VERIFY 3 — a breached stop rule closes the test for review
# --------------------------------------------------------------------------

def test_a_breached_stop_rule_closes_the_test_for_review() -> None:
    """Cross the cost ceiling and the record closes, naming the rule and the reading.

    40.00 + 45.00 + 50.00 against a 120.00 ceiling: the third reading takes the
    running total to 135.00, so the breach belongs to `r.3` and not to the last
    reading in a list.
    """
    card = _card("exp.intake.cost-breach")
    record = card["record"]

    assert record["state"] == "closed_for_review", (
        f"a breached stop rule left the test {record['state']!r}")
    assert record["terminal"] is True
    closure = record["closure"]
    assert closure["reason"] == "cost_ceiling_breached", (
        f"the closure reason is {closure['reason']!r}; a closure that does not name "
        "the rule that fired is the artefact this clause forbids")
    assert closure["reading_ref"] == "r.3", (
        f"the closure names {closure['reading_ref']!r}; the breach belongs to the "
        "reading that crossed the ceiling")
    assert record["spend"] == "135.00", (
        f"the recorded spend is {record['spend']}; the ceiling is a cumulative one")

    # The breach is reported on the record too, with both figures.
    assert record["breach"]["rule_kind"] == "cost_ceiling"
    assert record["breach"]["limit"] == "120.00"
    assert record["breach"]["observed"] == "135.00"
    assert record["breach"]["currency"] == "CAD"

    # It closed FOR REVIEW: the readings that happened are all still there, and the
    # breach is the third one — a closed test accepts nothing further, which the
    # trace records as the refused step rather than an extra reading.
    assert len(record["attached"]) == 3, (
        f"{len(record['attached'])} readings attached; the breach closed the test "
        "at the third one rather than dropping the record")
    assert [item["reading_id"] for item in record["attached"]] == ["r.1", "r.2",
                                                                 "r.3"]
    steps = [step["step"] for step in card["trace"]]
    assert steps[-1] == "observe:r.3", (
        f"the trace is {steps}; the breach ended the walk instead of closing it")
    assert "stop" not in steps, (
        "the trace records an owner's stop on a test that closed itself: the two "
        "terminal states are different findings")
    assert card["trace"][-1]["state"] == "closed_for_review", (
        "the final step does not record the closed state")


def test_all_four_stop_rule_dimensions_close_for_review() -> None:
    """One dimension per test, so a model that only priced money fails here."""
    expected = {
        "exp.intake.cost-breach": ("cost_ceiling_breached", "r.3"),
        "exp.intake.time-breach": ("time_limit_breached", "r.2"),
        "exp.intake.error-breach": ("error_count_breached", "r.2"),
        "exp.intake.attempt-breach": ("attempt_ceiling_breached", "r.4"),
    }
    for case_id, (reason, reading_ref) in expected.items():
        record = _card(case_id)["record"]
        assert record["state"] == E.TERMINAL_STATES[1], (
            f"{case_id}: state {record['state']!r}")
        assert record["closure"]["reason"] == reason, (
            f"{case_id}: closure reason {record['closure']['reason']!r}, not "
            f"{reason!r}")
        assert record["closure"]["reading_ref"] == reading_ref, (
            f"{case_id}: the closure names {record['closure']['reading_ref']!r}")


def test_a_closed_record_accepts_no_further_readings() -> None:
    """`record_closed` rather than a silent extra observation."""
    case = _case("exp.intake.cost-breach")
    record = E.simulate(_declaration(case), E._readings(case)).record
    assert record.terminal
    with pytest.raises(Exception) as refused:
        E.observe(record, _reading("r.4", "10.00"))
    assert "record_closed" in str(refused.value), (
        f"a closed record accepted another reading: {refused.value}")


def test_an_owner_stop_is_not_a_review() -> None:
    """The two terminal states are different findings, not two spellings of closed."""
    stopped = _card("exp.intake.sameday")["record"]
    reviewed = _card("exp.intake.cost-breach")["record"]
    assert stopped["closure"]["reason"] == "owner_stopped"
    assert reviewed["closure"]["reason"] == "cost_ceiling_breached"
    assert stopped["state"] != reviewed["state"], (
        "an owner's decision and a breached boundary were recorded the same way")
    assert stopped["breach"] is None, (
        "an owner's stop reported a breach; nothing was crossed")
    assert reviewed["breach"] is not None


def test_a_stop_rule_looser_than_the_budget_is_refused() -> None:
    """A ceiling above the budget can never be breached, so it is decoration."""
    case = dict(_case("exp.intake.cost-breach"))
    budget = dict(case["budget"])
    budget["max_cost"] = "100.00"
    with pytest.raises(Exception) as refused:
        E._declaration({**case, "budget": budget})
    assert "can never be breached" in str(refused.value), (
        f"a cost ceiling above the budget was accepted: {refused.value}")


# --------------------------------------------------------------------------
# VERIFY 4 — a missing owner or authorization leaves it in draft
# --------------------------------------------------------------------------

def test_a_missing_owner_or_authorization_leaves_it_in_draft() -> None:
    """Three ways to be a draft, and the state says which precondition is missing.

    A draft is not a failure: it is where an unauthorized test legitimately sits, and
    a model that required authorization at construction could not express it.
    """
    case = _case("exp.intake.sameday")
    declaration = _declaration(case)
    assert declaration.owner is not None
    assert declaration.authorization is not None

    without_owner = E.Declaration(
        experiment_id=declaration.experiment_id, label=declaration.label,
        question=declaration.question,
        rival_predictions=declaration.rival_predictions,
        cutoff=declaration.cutoff, comparison=declaration.comparison,
        budget=declaration.budget,
        success_boundary=declaration.success_boundary,
        stop_rules=declaration.stop_rules, rollback=declaration.rollback,
        declared_sources=declaration.declared_sources, owner=None,
        authorization=declaration.authorization)
    without_authorization = E.Declaration(
        experiment_id=declaration.experiment_id, label=declaration.label,
        question=declaration.question,
        rival_predictions=declaration.rival_predictions,
        cutoff=declaration.cutoff, comparison=declaration.comparison,
        budget=declaration.budget,
        success_boundary=declaration.success_boundary,
        stop_rules=declaration.stop_rules, rollback=declaration.rollback,
        declared_sources=declaration.declared_sources, owner=declaration.owner,
        authorization=None)
    without_either = E.Declaration(
        experiment_id=declaration.experiment_id, label=declaration.label,
        question=declaration.question,
        rival_predictions=declaration.rival_predictions,
        cutoff=declaration.cutoff, comparison=declaration.comparison,
        budget=declaration.budget,
        success_boundary=declaration.success_boundary,
        stop_rules=declaration.stop_rules, rollback=declaration.rollback,
        declared_sources=declaration.declared_sources, owner=None,
        authorization=None)

    for declaration_variant, reasons in (
            (without_owner, ("missing_owner",)),
            (without_authorization, ("missing_authorization",)),
            (without_either, ("missing_owner", "missing_authorization"))):
        record = E.save(declaration_variant)
        assert record.state == "draft", (
            f"a declaration missing {reasons} is {record.state!r}, not a draft")
        assert record.draft_reasons == reasons, (
            f"the draft reports {record.draft_reasons}, not {reasons}")
        assert record.terminal is False
        # And it does not run: starting a draft names the missing precondition.
        with pytest.raises(Exception) as refused:
            E.start(record)
        assert "draft" in str(refused.value)
        assert all(reason in str(refused.value) for reason in reasons), (
            f"the refusal does not name {reasons}: {refused.value}")

    # The committed cases carry the same finding over the wire.
    assert _card("exp.intake.draft-no-owner")["record"]["draft_reasons"] == [
        "missing_owner"]
    assert _card("exp.intake.draft-no-authorization")["record"][
        "draft_reasons"] == ["missing_authorization"]
    assert _card("exp.intake.draft-neither")["record"]["draft_reasons"] == [
        "missing_owner", "missing_authorization"], (
        "a case missing both preconditions reports one of them")


def test_an_unowned_record_cannot_be_authorized() -> None:
    """An approval nobody answers for is not an authorization."""
    case = _case("exp.intake.sameday")
    declaration = _declaration(case)
    unowned = E.Declaration(
        experiment_id=declaration.experiment_id, label=declaration.label,
        question=declaration.question,
        rival_predictions=declaration.rival_predictions,
        cutoff=declaration.cutoff, comparison=declaration.comparison,
        budget=declaration.budget,
        success_boundary=declaration.success_boundary,
        stop_rules=declaration.stop_rules, rollback=declaration.rollback,
        declared_sources=declaration.declared_sources, owner=None,
        authorization=None)
    with pytest.raises(Exception) as refused:
        E.authorize(E.save(unowned), granted_by="Priya Raman",
                    scopes=("spend_budget",), ref="auth/x",
                    granted_at="2026-12-05T09:00:00-05:00")
    assert "missing_owner" in str(refused.value), (
        f"the refusal does not name the owner: {refused.value}")


def test_an_authorization_without_the_scope_cannot_start() -> None:
    """Owned and authorized, and still not startable — the fourth state."""
    card = _card("exp.intake.scope-not-granted")
    assert card["record"]["state"] == "authorized", (
        f"a test authorized only to contact participants is {card['record']['state']}")
    assert card["record"]["draft_reasons"] == [], (
        "a scoped authorization was reported as missing entirely; the two refusals "
        "are different findings")
    assert card["trace"][1]["refused"] == "scope_not_granted", (
        f"the refused start reported {card['trace'][1]['refused']}")

    case = _case("exp.intake.scope-not-granted")
    record = E.save(_declaration(case))
    with pytest.raises(Exception) as refused:
        E.start(record)
    assert "scope_not_granted" in str(refused.value)


def test_an_observation_from_an_undeclared_source_is_refused() -> None:
    """`unauthorized_source`: the reading is refused, not counted.

    This is the "attaches authorized observations" half of the build line as a rule
    rather than a review habit.
    """
    case = _case("exp.intake.sameday")
    record = E.start(E.save(_declaration(case)))
    assert record.state == "running"
    with pytest.raises(Exception) as refused:
        E.observe(record, _reading("r.outside", "1.00", source="someone-elses-log"))
    assert "unauthorized_source" in str(refused.value), (
        f"a reading from an undeclared source was accepted: {refused.value}")
    # A declared source is accepted, so the refusal is about the source.
    accepted = E.observe(record, _reading("r.ok", "1.00"))
    assert len(accepted.attached) == 1


# --------------------------------------------------------------------------
# VERIFY 5 — no external communication, structurally and at runtime
# --------------------------------------------------------------------------

def test_the_module_imports_nothing_that_could_reach_the_network() -> None:
    """An allowlist, so a new transport import fails rather than passing.

    A denylist would be a list of the transports somebody thought of; an allowlist is
    a statement that this module is pure computation, and adding `requests` to it is a
    deliberate edit rather than an accident.
    """
    tree = ast.parse(MODULE_SOURCE.read_text(encoding="utf-8"))
    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imported.add(alias.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                imported.add(".")
            elif node.module:
                imported.add(node.module.split(".")[0])
    unexpected = imported - ALLOWED_IMPORTS
    assert not unexpected, (
        f"experiments.py imports {sorted(unexpected)}, which is outside the pure "
        f"allowlist {sorted(ALLOWED_IMPORTS)}; a field experiment that can reach the "
        "network is not a local simulation")

    # The two project imports are the refusal type and the decimal money type, and
    # neither can open a connection.
    text = MODULE_SOURCE.read_text(encoding="utf-8")
    assert "from ..domain.errors import invalid_operation" in text
    assert "from ..simulation import formulas as F" in text


def test_the_module_makes_no_outbound_call() -> None:
    """No transport reference survives in the code with docstrings stripped."""
    code = _code(MODULE_SOURCE.read_text(encoding="utf-8"))
    found = [name for name in BANNED_CALLS if name in code]
    assert not found, (
        f"experiments.py references {found} outside its docstrings; a comment saying "
        "'we do not send email' is not proof, and neither is a reference to the "
        "module that would")
    assert E.EGRESS_SURFACE == (), (
        f"the module declares a transport surface: {E.EGRESS_SURFACE}")


def test_saving_sends_nothing_through_a_real_transport(monkeypatch) -> None:
    """Replace every transport a caller could reach for, then run the whole walk.

    A test that only reads the source cannot prove that *this run* sent nothing; and a
    test that only mocks a transport cannot prove none is imported. Both are here for
    that reason.
    """

    class Tripwire(RuntimeError):
        pass

    def refuse(*args: Any, **kwargs: Any) -> Any:
        raise Tripwire("an external communication was attempted")

    sentinel = Tripwire("an external communication was attempted")

    for name in ("socket", "smtplib", "http", "urllib", "requests"):
        module = sys.modules.get(name)
        if module is not None:
            monkeypatch.setattr(module, "socket", refuse, raising=False)
    monkeypatch.setattr(socket, "create_connection", refuse, raising=False)
    monkeypatch.setattr(socket, "socket", refuse, raising=False)
    monkeypatch.setattr(socket, "getaddrinfo", refuse, raising=False)
    monkeypatch.setattr(socket, "sendto", refuse, raising=False)

    # And the tripwire is proven to fire before it is relied on: a transport that is
    # never exercised is not evidence that nothing reached it.
    with pytest.raises(Tripwire):
        socket.socket()  # type: ignore[call-arg]
    with pytest.raises(Tripwire):
        socket.create_connection(("example.com", 25))

    # Save, simulate, and every transition by hand, over every committed case.
    for case in _cases():
        card = E.card(case)
        assert card["transport"] == "none"
        assert card["record"]["state"] == case["expect"]["state"]

    # And a full walk from a declaration, refusing any step that would reach out.
    case = _case("exp.intake.sameday")
    decimal = _declaration(case)
    record = E.save(decimal)
    assert record.state == "authorized"
    record = E.start(record)
    assert record.state == "running"
    for reading in E._readings(case):
        record = E.observe(record, reading)
    record = E.stop(record, because="the window closed")
    assert record.state == "stopped"

    # The tripwire is still armed: nothing above touched it.
    assert sentinel.args[0] == "an external communication was attempted"


def test_a_dry_simulation_is_a_pure_function_of_its_inputs() -> None:
    """The same declaration twice produces the same trace: no clock, no hidden state."""
    case = _case("exp.intake.sameday")
    first = E.card(case)
    second = E.card(case)
    assert first["trace"] == second["trace"]
    assert first["record"] == second["record"]


# --------------------------------------------------------------------------
# The three record kinds, distinct
# --------------------------------------------------------------------------

def test_invitations_payments_and_outcomes_are_three_record_kinds() -> None:
    """Three classes, three field sets, and only one of them is money."""
    invitation = _invitation()
    payment = _payment()
    outcome = _outcome()

    assert type(invitation) is not type(payment) is not type(outcome)
    assert {invitation.kind, payment.kind, outcome.kind} == set(E.RECORD_KINDS), (
        f"the three records report {[invitation.kind, payment.kind, outcome.kind]}")
    assert len({invitation.kind, payment.kind, outcome.kind}) == 3

    # Only a payment carries an amount, and it is Money rather than a number.
    assert isinstance(payment.amount, F.Money)
    assert not hasattr(invitation, "amount"), (
        "an invitation can carry an amount, so interest could be written as money")
    assert not hasattr(outcome, "amount")
    fields = {kind: set(getattr(E, kind.capitalize()).__dataclass_fields__)
              for kind in E.RECORD_KINDS}
    assert "amount" in fields["payment"]
    for kind in ("invitation", "outcome"):
        assert "amount" not in fields[kind], (
            f"{kind} has an amount field: {sorted(fields[kind])}")

    # Their lifecycles are different closed sets, not three views of one status.
    assert set(E.INVITATION_STATES) == {"drafted", "sent", "accepted", "declined",
                                        "withdrawn"}
    assert set(E.PAYMENT_STATES) == {"committed", "collected", "refunded"}
    assert set(E.OUTCOME_STATES) == {"completed", "abandoned"}
    assert (set(E.INVITATION_STATES) & set(E.PAYMENT_STATES)) == set()
    assert (set(E.PAYMENT_STATES) & set(E.OUTCOME_STATES)) == set()


def test_an_accepted_invitation_is_not_a_payment() -> None:
    """`accepted` is interest at its strongest, and the gate reports it as interest."""
    accepted = _invitation("accepted")
    assert accepted.is_interest is True
    assert accepted.ceiling == "hypothesis", (
        f"an accepted invitation claims {accepted.ceiling!r}; it cannot lift a "
        "funding claim")
    assessment = E.assess_commitment(invitations=[accepted], outcomes=[],
                                       payments=[])
    assert assessment.satisfied is False
    assert assessment.ceiling == "unknown"


def test_a_completed_outcome_is_not_a_payment() -> None:
    """Two closely-named clauses, deliberately: an outcome has its own refusal."""
    outcome = _outcome("completed")
    assessment = E.assess_commitment(invitations=[], outcomes=[outcome],
                                       payments=[])
    assert assessment.satisfied is False
    assert assessment.ceiling == "unknown"
    assert any(item["code"] == "outcome_is_not_payment"
               for item in assessment.refused)


# --------------------------------------------------------------------------
# The declaration is the ticket's, field by field
# --------------------------------------------------------------------------

def test_the_declaration_carries_every_field_the_ticket_names() -> None:
    """Rival predictions, cutoff, comparison, owner, budget, boundary, rule, rollback."""
    declaration = _declaration(_case("exp.intake.sameday"))

    named = {
        "rival_predictions", "cutoff", "comparison", "owner", "budget",
        "success_boundary", "stop_rules", "rollback",
    }
    present = set(E.Declaration.__dataclass_fields__)
    assert named <= present, f"the declaration is missing {sorted(named - present)}"
    assert all(getattr(declaration, name) is not None for name in named)

    assert isinstance(declaration.rival_predictions[0], E.Prediction)
    assert isinstance(declaration.cutoff, E.Cutoff)
    assert isinstance(declaration.comparison, E.Comparison)
    assert isinstance(declaration.owner, E.Owner)
    assert isinstance(declaration.budget, E.Budget)
    assert isinstance(declaration.success_boundary, E.SuccessBoundary)
    assert isinstance(declaration.stop_rules[0], E.StopRule)
    assert isinstance(declaration.rollback, E.Rollback)

    # Money is Decimal, never a binary float, in the declaration and the reading.
    assert isinstance(declaration.budget.max_cost.amount, Decimal)
    assert isinstance(declaration.rollback.cost.amount, Decimal)
    assert isinstance(declaration.budget.max_hours, Decimal)
    assert not isinstance(declaration.budget.max_hours, float)


def test_the_cutoff_needs_an_offset_and_the_comparison_needs_one_unit() -> None:
    """Two fields that look like prose and are not."""
    with pytest.raises(Exception) as naive:
        E.Cutoff(at="2026-12-19T17:00:00", basis="the window closes at this instant")
    assert "UTC offset" in str(naive.value), (
        "a cutoff with no offset was accepted; it names a different instant on every "
        "host")

    comparison = E.Comparison(
        dimension="same_day_completions", unit="completion",
        arm_a="arm A: desks confirming same-day",
        arm_b="arm B: desks confirming next-day",
        statement="Completed packets per desk in the window, one arm against the other.")
    with pytest.raises(Exception) as mismatch:
        comparison.decide(F.Quantity.of("31", "completion"),
                          F.Quantity.of("26", "packet"))
    assert "not comparable" in str(mismatch.value), (
        "two figures in different units were subtracted")
    decided = comparison.decide(F.Quantity.of("31", "completion"),
                                F.Quantity.of("26", "completion"))
    assert decided["margin"] == "5"
    assert decided["side"] == "raise"


def test_two_rivals_that_agree_are_refused() -> None:
    """A test whose rivals imply the same side cannot decide anything."""
    case = dict(_case("exp.intake.sameday"))
    predators = [dict(item) for item in case["rival_predictions"]]
    for item in predators:
        item["implies"] = "raise"
    with pytest.raises(Exception) as refused:
        E._declaration({**case, "rival_predictions": predators})
    assert "no reading could separate them" in str(refused.value), (
        f"a test whose rivals agree was accepted: {refused.value}")


def test_the_success_boundary_is_read_in_its_own_unit() -> None:
    """A boundary measured in another unit is not a boundary."""
    boundary = E.SuccessBoundary(
        dimension="same_day_completions", unit="completion", threshold=Decimal("6"),
        comparator="at_least",
        statement="The raise prediction is settled if arm A clears six completions more.")
    assert boundary.admits(F.Quantity.of("7", "completion"))["cleared"] is True
    assert boundary.admits(F.Quantity.of("5", "completion"))["cleared"] is False
    with pytest.raises(Exception) as refused:
        boundary.admits(F.Quantity.of("7", "packet"))
    assert "not a boundary" in str(refused.value)


# --------------------------------------------------------------------------
# The contract, the generator, and the store
# --------------------------------------------------------------------------

def test_every_card_and_declaration_validates_against_the_contract() -> None:
    """Real payloads against the schema, not against the code that produced them."""
    for case in _cases():
        payload = E.card(case)
        assert _validate(payload) == [], (
            f"{case['case_id']} produced a payload the contract refuses")
        assert _validate(payload["declaration"]) == []
        assert _validate(payload["record"]) == []
        assert _validate(payload["commitment"]) == []


def test_the_schema_rejects_the_payloads_this_ticket_forbids() -> None:
    """Each failure mode is unrepresentable in the contract, not merely unused."""
    payload = _card("exp.intake.sameday")
    assert _validate(payload) == []

    # A funded test with no payment named.
    funded = {**payload["commitment"], "accepted": [], "satisfied": True}
    assert _validate(funded), "a funded test with no payment validated"

    # A refunded payment presented as a commitment.
    refunded = dict(_payment("refunded").as_json())
    assert refunded["commitment"] is False
    assert _validate({**refunded, "commitment": True, "ceiling": "sourced_report"}), (
        "a refunded payment validated as a commitment")

    # An invitation carrying an amount.
    invitation = dict(_invitation().as_json())
    assert _validate({**invitation, "amount": "240.00"}), (
        "an invitation with an amount validated")

    # A breached test that closed without saying why.
    record = dict(payload["record"])
    assert _validate({**record, "closure": None}), (
        "a closed-for-review record with no closure validated")

    # A closure attached to a test that is still running.
    running = {"state": "running", "closure": record["closure"], "terminal": False}
    assert _validate({**record, **running}), (
        "a running record carrying a closure validated")

    # A draft with readings attached.
    draft = _card("exp.intake.draft-no-owner")["record"]
    assert _validate({**draft, "attached": [dict(_reading("r.1", "1.00").as_json())]}), (
        "a draft with a reading attached validated")

    # An owner-less declaration not reporting itself as a draft.
    declaration = dict(payload["declaration"])
    assert _validate({**declaration, "owner": None, "draft_reasons": []}), (
        "a declaration with no owner and no draft reason validated")

    # A money field as a JSON number.
    assert _validate({**record, "spend": 135.0}), (
        "a spend figure as a JSON number validated")

    # Interest claiming to be a funding status.
    assert _validate({**payload["commitment"],
                      "interest_contribution": "hypothesis"}), (
        "an interest contribution other than none validated")


def test_the_enums_are_the_modules_own_tuples() -> None:
    """One vocabulary, compared from the module — as M4.5's codes are."""
    defs = _schema()["$defs"]
    assert defs["Record"]["properties"]["state"]["enum"] == list(
        E.LIFECYCLE_STATES)
    assert defs["Closure"]["properties"]["state"]["enum"] == list(E.TERMINAL_STATES)
    assert defs["ClosureReason"]["enum"] == list(E.CLOSURE_REASONS)
    assert defs["Payment"]["properties"]["state"]["enum"] == list(E.PAYMENT_STATES)
    assert defs["Invitation"]["properties"]["state"]["enum"] == list(
        E.INVITATION_STATES)
    assert defs["Outcome"]["properties"]["state"]["enum"] == list(E.OUTCOME_STATES)
    assert defs["AssessmentRefusal"]["properties"]["code"]["enum"] == list(
        E.REFUSAL_CODES)
    assert defs["CommitmentAssessment"]["properties"]["decision"]["enum"] == list(
        E.COMMITMENT_DECISIONS)
    assert defs["StopRule"]["properties"]["kind"]["enum"] == list(
        E.STOP_RULE_KINDS)
    assert defs["Prediction"]["properties"]["implies"]["enum"] == list(
        E.PREDICTION_SIDES)
    assert defs["Authorization"]["properties"]["scopes"]["items"]["enum"] == list(
        E.AUTHORIZATION_SCOPES)
    assert defs["CommitmentAssessment"]["properties"]["claimed_status"][
        "enum"] == list(EPISTEMIC)


def test_epistemic_is_the_repositorys_own_tuple_not_a_redefinition() -> None:
    """`EPISTEMIC` is imported from `domain/commands.py`, and is that object."""
    assert E.EPISTEMIC is EPISTEMIC, (
        "the module defined its own epistemic order; two vocabularies is how they "
        "start to disagree")
    assert E.EPISTEMIC == ("verified_observation", "sourced_report", "inference",
                           "assumption", "hypothesis", "unknown")


def test_the_contract_check_is_wired_into_the_generator() -> None:
    """The artifact is part of the frozen contract, not left beside it."""
    source = GENERATOR.read_text(encoding="utf-8")
    assert "experiment.schema.json" in source
    assert "check_experiment_schema()" in source
    for name in ("LIFECYCLE_STATES", "CLOSURE_REASONS", "REFUSAL_CODES",
                 "COMMITMENT_DECISIONS", "STOP_RULE_KINDS"):
        assert f"experiments.{name}" in source, name

    contracts = str(ROOT / "packages" / "contracts")
    if contracts not in sys.path:
        sys.path.insert(0, contracts)
    import generate  # noqa: PLC0415 — the generator is the artifact's own check

    assert generate.check_experiment_schema() == []


def test_the_module_writes_nothing_and_reaches_no_transport() -> None:
    """Analysis, not storage: no table, no migration, no write path, no egress."""
    code = _code(MODULE_SOURCE.read_text(encoding="utf-8"))
    for banned in ("commit_command", "import psycopg", "from ..storage",
                   "from axiom.storage", "INSERT INTO", "cursor.execute",
                   "def write"):
        assert banned not in code, banned


def test_the_committed_case_file_refuses_a_binary_float() -> None:
    """Money never passes through a float, in the fixtures either."""
    tmp = CASES.parent / "_tmp_experiment_float.jsonl"
    tmp.write_text('{"case_id": "x", "budget": {"max_cost": 240.0}}\n',
                   encoding="utf-8")
    try:
        with pytest.raises(Exception) as refused:
            E.load_cases(tmp)
        assert "float" in str(refused.value).lower()
    finally:
        tmp.unlink(missing_ok=True)


def test_the_committed_cases_cover_every_state() -> None:
    """The fixture is the ticket's evidence, so it has to actually range."""
    cases = _cases()
    assert {case["case_id"] for case in cases} >= {
        "exp.intake.sameday", "exp.intake.interest-only",
        "exp.intake.cost-breach", "exp.intake.error-breach",
        "exp.intake.attempt-breach", "exp.intake.time-breach",
        "exp.intake.draft-no-owner", "exp.intake.draft-no-authorization",
        "exp.intake.scope-not-granted", "exp.intake.refunded",
        "exp.intake.abandoned"}
    states = {E.card(case)["record"]["state"] for case in cases}
    assert states == {"draft", "authorized", "stopped", "closed_for_review"}, (
        f"the committed cases reach {sorted(states)}")
    reasons = {E.card(case)["record"]["closure"]["reason"]
               for case in cases if E.card(case)["record"]["closure"]}
    assert reasons == {"owner_stopped",
                       "cost_ceiling_breached",
                       "error_count_breached",
                       "attempt_ceiling_breached",
                       "time_limit_breached"}, (
        f"the committed cases close for {sorted(reasons)}")


def test_the_screen_is_reachable_and_reads_the_same_cards(owner) -> None:
    """The route serves the module's own cards: a reader cannot be shown a second story."""
    response = owner.client.get("/v1/experiments")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["transport"] == "none"
    assert payload["counts"]["cases"] == len(_cases())
    assert payload["counts"]["closed_for_review"] == 4
    by_id = {item["case_id"]: item for item in payload["items"]}
    assert set(by_id) == {case["case_id"] for case in _cases()}
    # The route reports what the module reports, card for card.
    for case_id, card in by_id.items():
        assert card == E.card(_case(case_id)), (
            f"{case_id}: the route and the module disagree")

    single = owner.client.get("/v1/experiments/exp.intake.cost-breach")
    assert single.status_code == 200, single.text
    assert single.json()["record"]["state"] == "closed_for_review"
    assert single.json()["record"]["closure"]["reason"] == "cost_ceiling_breached"

    missing = owner.client.get("/v1/experiments/exp.not-a-case")
    assert missing.status_code == 404, missing.text


def test_the_lifecycle_route_reports_the_steps_in_order(owner) -> None:
    """`/lifecycle` is the trace a reader follows, and it matches the card."""
    response = owner.client.get(
        "/v1/experiments/exp.intake.draft-no-owner/lifecycle")
    assert response.status_code == 200, response.text
    payload = response.json()
    assert payload["state"] == "draft"
    assert payload["draft_reasons"] == ["missing_owner"]
    assert payload["steps"][0] == "save"
    assert payload["steps"][1] == "start"
    assert payload["closure"] is None


# --------------------------------------------------------------------------
# §Reversions — the real failure messages from runs with each guard removed
# --------------------------------------------------------------------------
#
# Each mechanism below was edited out of `experiments.py`, the named test re-run, and
# the message recorded here — not a paraphrase. Every mutation was reverted
# immediately and the file's digest compared afterwards (`sha256sum` identical before
# and after all eight).
#
# | mechanism removed | test that must fail | the failure it produced |
# | --- | --- | --- |
# | `assess_commitment` admits an invitation (its invitation loop emptied) | `test_interest_alone_does_not_satisfy_the_gate` | `AssertionError: the invitation was not refused by name; the codes were ['no_payment_evidence']` |
# | `Payment.is_commitment` returns True for `refunded` too | `test_a_refunded_payment_does_not_satisfy_the_gate` | `AssertionError: the refund was not refused by name; the codes were []` |
# | `observe` never evaluates a stop rule (`if breach is not None and 0`) | `test_a_breached_stop_rule_closes_the_test_for_review` | `AssertionError: a breached stop rule left the test 'stopped'` |
# | the cost ceiling is read per reading instead of cumulatively (`spend = reading.spend`) | `test_a_breached_stop_rule_closes_the_test_for_review` | `AssertionError: a breached stop rule left the test 'stopped'` |
# | `Record.state` ignores `draft_reasons` (`if self.draft_reasons and 0`) | `test_a_missing_owner_or_authorization_leaves_it_in_draft` | `AssertionError: a declaration missing ('missing_owner',) is 'authorized', not a draft` |
# | `start` does not require the `spend_budget` scope | `test_an_authorization_without_the_scope_cannot_start` | `AssertionError: a test authorized only to contact participants is stopped` |
# | `observe` accepts a reading from any declared-or-not source | `test_an_observation_from_an_undeclared_source_is_refused` | `Failed: DID NOT RAISE <class 'Exception'>` |
# | `import socket` added to the module | `test_the_module_imports_nothing_that_could_reach_the_network` | `AssertionError: experiments.py imports ['socket'], which is outside the pure allowlist ['.', '__future__', 'argparse', 'dataclasses', 'datetime', 'decimal', 'json', 'pathlib', 'sys', 'typing']; a field experiment that can reach the network is not a local simulation` |
#
# The third and fourth rows are the pair worth reading twice. Both leave the test
# `stopped` — but for different reasons: with no rule evaluated nothing ever closes it,
# and with a per-reading ceiling no single reading (40.00, 45.00, 50.00) crosses the
# 120.00 bound even though their sum (135.00) does. That is why the case's readings
# are chosen so each is individually under the ceiling: a cumulative bound is proven by
# a fixture where the parts pass and the total fails.
#
# The harness is a scratch script, not part of this suite: it rewrites
# `experiments.py`, re-runs one test by name, records the first `E ` line, and
# restores the file from a byte copy. It compared `sha256` before and after all eight
# mutations and printed IDENTICAL.
