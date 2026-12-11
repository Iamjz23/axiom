"""W7b / D-69: the post-artifact log and the answer route.

The expected states are written as literals from a hand-built record set: a
decline, a silence and an unobserved slot are kept apart, a rehearsal never adds
to a deployment count, and a career outcome is never attributed to the app.

The router is included into the test app explicitly, because this worker does not
edit main.py; the include line is the one reported with the change:

    from .artifacts_api import router as artifacts_router
    app.include_router(artifacts_router)
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom import field, proof, store
from axiom.artifacts_api import router as artifacts_router
from axiom.config import Settings
from axiom.main import create_app

BUYER = {"track": "buyer", "scope": "Pilot conversation", "evidence_label": "Call notes"}
CAREER = {"track": "career", "scope": "AP analyst posting, dated 2026-12-01", "evidence_label": "Posting"}


def make_app(tmp_path: Path) -> TestClient:
    app = create_app(Settings.for_test(tmp_path))
    app.include_router(artifacts_router)
    return TestClient(app)


def make_blueprint(client: TestClient, title: str = "W7b") -> str:
    made = client.post("/api/blueprints", json={"title": title, "mode": "business"})
    assert made.status_code == 201
    return made.json()["blueprint"]["id"]


def buyer_chain(client: TestClient, blueprint_id: str, through: str = "scoped_offer", trial_id: str | None = None, **extra) -> str:
    """A buyer engagement up to `through`; the first record starts it."""
    kinds = ["customer_problem", "sample_shared", "scoped_offer", "signed_order", "invoice", "cash_receipt"]
    engagement_id = None
    for kind in kinds[: kinds.index(through) + 1]:
        dated = {"occurred_on": "2026-11-02"} if kind in ("invoice", "cash_receipt", "refund") else {}
        body = {**BUYER, "kind": kind, "engagement_id": engagement_id, "trial_id": trial_id, **dated, **extra}
        made = client.post(f"/api/blueprints/{blueprint_id}/artifacts", json=body)
        assert made.status_code == 201, made.text
        engagement_id = made.json()["id"]
    return engagement_id


def slots(tracking: dict) -> dict[str, dict]:
    return {slot["key"]: slot for slot in tracking["slots"]}


# ------------------------------------------------------------------- pilot
def test_an_open_offer_keeps_its_silence_as_unobserved(tmp_path):
    """Expected: an offer with no answer is unobserved, not declined and not accepted; the
    decision maker is read from the offer record; nothing observed by nobody is filled in."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    engagement_id = buyer_chain(client, blueprint_id, "scoped_offer")
    made = client.post(
        f"/api/blueprints/{blueprint_id}/offers",
        json={
            "shape": "diagnostic",
            "payer": "Shop owner",
            "paid_unit": "one replay of the exception queue",
            "buyer_alternative": "keep the current spreadsheet",
            "switching_cost": "one week of setup",
            "purchase_authority": "Financial controller",
            "quoted_scope": "one two-hour replay of last week",
            "kill_question": "Would you pay for a second replay?",
            "fee_minor": "6000",
            "currency": "CAD",
            "engagement_id": engagement_id,
        },
    )
    assert made.status_code == 201, made.text

    read = client.get(f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=pilot")
    assert read.status_code == 200
    view = read.json()
    found = slots(view)
    assert found["offer"]["state"] == "recorded"
    assert found["decision_maker"]["state"] == "recorded"
    assert "Financial controller" in found["decision_maker"]["detail"]
    assert found["decline_or_no_response"]["state"] == "unobserved"
    assert "Silence is not a decline" in found["decline_or_no_response"]["detail"]
    assert found["signed_scope"]["state"] == "unobserved"
    assert found["fee_invoiced"]["state"] == "unobserved"
    assert found["collection_or_refund"]["state"] == "unobserved"
    assert found["delivery_effort"]["state"] == "unobserved"
    assert found["buyer_confirmed_outcome"]["state"] == "unobserved"
    assert view["counts"]["unobserved"] >= 5
    assert view["preserved"] == ["declined", "no_response", "unobserved"]


def test_a_decline_and_a_no_response_are_recorded_as_their_own_rows(tmp_path):
    """Expected: the answer route appends the existing state machine and names the decision
    maker; a decline and a silence both stay in the log; one does not replace the other."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    declined = buyer_chain(client, blueprint_id, "scoped_offer")
    silent = buyer_chain(client, blueprint_id, "scoped_offer")

    made = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            "audience": "pilot",
            "answer": "declined",
            "engagement_id": declined,
            "scope": "Not this quarter",
            "decision_maker": "Financial controller",
            "recorded_by": "Ana",
            "observed_on": "2026-12-10",
        },
    )
    assert made.status_code == 201, made.text
    record = made.json()["record"]
    assert record["state"] == "declined"
    assert record["history"][-1]["scope"].endswith("decision maker: Financial controller")

    made = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            "audience": "pilot",
            "answer": "no_response",
            "engagement_id": silent,
            "scope": "Two emails unanswered",
            "decision_maker": "Shop owner",
            "recorded_by": "Ana",
            "observed_on": "2026-12-11",
        },
    )
    assert made.status_code == 201, made.text
    view = made.json()["tracking"]
    assert view["headline"].startswith("2 pilot offer(s)")
    assert "1 declined" in view["headline"] and "1 no response" in view["headline"]
    found = slots(view)
    assert found["decline_or_no_response"]["state"] == "declined"
    assert "Not this quarter" in found["decline_or_no_response"]["detail"]
    assert view["counts"]["declined"] == 1


def test_a_decline_keeps_the_date_it_was_observed(tmp_path):
    """Expected: the refusal is dated 2026-11-02 in the record and the tracking
    log even though it was entered later; created_at stays the entry time, and an
    as-of read before the entry does not backdate it into the report."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    engagement_id = buyer_chain(client, blueprint_id, "scoped_offer")
    made = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            "audience": "pilot",
            "answer": "declined",
            "engagement_id": engagement_id,
            "scope": "Not this quarter",
            "decision_maker": "Financial controller",
            "recorded_by": "Ana",
            "observed_on": "2026-11-02",
        },
    )
    assert made.status_code == 201, made.text
    record = made.json()["record"]
    answer = record["history"][-1]
    detail = slots(made.json()["tracking"])["decline_or_no_response"]["detail"]
    assert "Not this quarter" in detail
    assert "(2026-11-02)" in detail
    entered = str(answer["created_at"])[:10]
    if entered != "2026-11-02":
        assert f"({entered})" not in detail
    assert answer["observed_on"] == "2026-11-02"
    # created_at is the recording time; it is a different field and not borrowed.
    assert answer["created_at"] != answer["observed_on"]

    # The log prints the observation date; the as-of cutoff stays the entry time,
    # so a row typed later is not backdated into a report written before it.
    earlier = client.get(
        f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=pilot&as_of=2026-11-30"
    )
    assert earlier.status_code == 200, earlier.text
    assert slots(earlier.json())["decline_or_no_response"]["state"] == "unobserved"
    later = client.get(
        f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=pilot&as_of=2026-12-31"
    )
    assert later.status_code == 200, later.text
    found = slots(later.json())["decline_or_no_response"]
    assert found["state"] == "declined"
    assert "(2026-11-02)" in found["detail"]


def test_an_answer_needs_a_named_decision_maker_and_the_right_chain(tmp_path):
    """Expected: a silence against nobody is refused; a wrong-track or unknown chain is
    refused; a move the state machine does not allow keeps its named 409."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    engagement_id = buyer_chain(client, blueprint_id, "scoped_offer")
    body = {
        "audience": "pilot",
        "answer": "no_response",
        "engagement_id": engagement_id,
        "scope": "Two emails unanswered",
        "decision_maker": "unknown",
        "recorded_by": "Ana",
        "observed_on": "2026-12-11",
    }
    refused = client.post(f"/api/blueprints/{blueprint_id}/artifact-tracking/answers", json=body)
    assert refused.status_code == 422 and refused.json()["code"] == "decision_maker_required"

    missing = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={**body, "decision_maker": "Shop owner", "engagement_id": "art_missing"},
    )
    assert missing.status_code == 404

    career = client.post(f"/api/blueprints/{blueprint_id}/artifacts", json={**CAREER, "kind": "submission"})
    assert career.status_code == 201
    wrong = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            **body,
            "decision_maker": "Shop owner",
            "engagement_id": career.json()["id"],
        },
    )
    assert wrong.status_code == 422 and wrong.json()["code"] == "wrong_track"

    # A first record cannot be a decline: the state machine names what may follow.
    fresh = client.post(f"/api/blueprints/{blueprint_id}/artifacts", json={**BUYER, "kind": "customer_problem"})
    illegal = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={**body, "decision_maker": "Shop owner", "engagement_id": fresh.json()["id"]},
    )
    assert illegal.status_code == 409 and illegal.json()["code"] == "invalid_transition"


def test_an_as_of_read_keeps_a_later_answer_out_of_an_earlier_report(tmp_path):
    """Expected: the same date reports the same state; a record entered after it contributes
    to nothing, so a no-response is not backdated into an earlier report."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    engagement_id = buyer_chain(client, blueprint_id, "scoped_offer")
    made = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            "audience": "pilot",
            "answer": "no_response",
            "engagement_id": engagement_id,
            "scope": "Two emails unanswered",
            "decision_maker": "Shop owner",
            "recorded_by": "Ana",
            "observed_on": "2026-12-11",
        },
    )
    assert made.status_code == 201, made.text
    earlier = client.get(
        f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=pilot&as_of=2026-01-01"
    )
    assert earlier.status_code == 200
    found = slots(earlier.json())
    assert found["offer"]["state"] == "unobserved"
    assert found["decline_or_no_response"]["state"] == "unobserved"
    assert earlier.json()["as_of"] == "2026-01-01"


# ------------------------------------------------------------------ product
def test_a_product_deployment_counts_an_operator_measurement_and_excludes_a_rehearsal(tmp_path):
    """Expected (M8.2): one operator-measured deployment, the rehearsal listed apart, the
    retention measurement dated after the window, and no buyer decline invented."""
    client = make_app(tmp_path)
    created = client.post("/api/blueprints", json={"title": "Product", "mode": "business"}).json()
    blueprint_id = created["blueprint"]["id"]
    branch_id = created["branch_id"]
    database = client.app.state.database
    child = store.fork_branch(database, branch_id, child_id=f"br_{blueprint_id}", name="Fork", base_rev=0)
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=branch_id,
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "ready"},
        legacy_unchecked=True,
    )

    cohort = field.create_cohort(
        database,
        blueprint_id,
        {
            "kind": "destination",
            "name": "December destinations",
            "eligibility_rule": "Operators who ran the template",
            "definition": "Independent deployments of version ap-exception/3",
            "observation_window": "30 days",
            "grader": "Independent reviewer",
            "criteria": "Operator-measured deployment and retention",
            "declared_by": "Ana",
        },
    )
    operator = field.create_enrolment(
        database,
        blueprint_id,
        {
            "cohort_id": cohort["id"],
            "role": "operator",
            "participant_label": "OP",
            "consent": "granted",
            "consent_scope": "A deployment measurement is recorded.",
            "eligibility": "eligible",
            "recorded_by": "Ana",
        },
    )
    rehearsal = field.create_enrolment(
        database,
        blueprint_id,
        {
            "cohort_id": cohort["id"],
            "role": "operator",
            "participant_label": "REH",
            "consent": "granted",
            "consent_scope": "A rehearsal is recorded and counted nowhere.",
            "eligibility": "eligible",
            "synthetic": True,
            "recorded_by": "Ana",
        },
    )
    trial = store.create_trial(
        database,
        blueprint_id,
        {
            "basis": "operator_replay",
            "decision_run_id": run["id"],
            "owner_role": "AP lead",
            "question": "Does the template keep its handling time?",
            "eligible": "Released exceptions",
            "excluded": "Urgent same-day items",
            "sample_rule": "Every released case",
            "prediction": "Nine minutes of handling",
            "rival": "The queue waits for approval",
            "measures": ["handling minutes"],
            "stop_if": "A duplicate release",
            "threshold": "At least 8 percent fewer reopened cases",
            "baseline": "The last four weeks of the current route",
            "comparison_method": "Same cohort, before and after, per week",
            "schedule": "Four weeks from the first release",
            "data_custodian": "Finance operations lead",
            "shifted_burden": "Reviewer minutes per released case",
            "next_review": "2026-12-20",
        },
    )
    definition = proof.create_definition(
        database,
        blueprint_id,
        {
            "definition_key": "handling",
            "kind": "handling_time",
            "unit": "minutes",
            "direction": "lower_is_better",
            "eligible_population": "Released exceptions",
            "aggregation": "mean",
            "inclusion": "Released cases",
            "time_window": "Four weeks",
            "missing_data": "exclude_and_report",
            "created_by": "Ana",
        },
    )
    source = store.add_source(database, blueprint_id, title="Handling export", text="handling export rows")
    measurement = proof.record_measurement(
        database,
        trial["id"],
        {
            "definition_id": definition["id"],
            "role": "intervention",
            "period_start": "2026-12-15",
            "period_end": "2027-01-12",
            "quantity": "9.5",
            "attribution_limits": "Single site",
            "recorded_by": "Ana",
            "sources": [{"source_id": source["id"], "row_locator": "rows 2-40"}],
        },
    )
    # A process result cites a measurement an independent reviewer reproduced (W9-R1).
    proof.record_review(
        database,
        blueprint_id,
        {
            "subject_type": "trial_measurement", "subject_id": measurement["id"],
            "proposed_verdict": "9.5 minutes mean handling time", "signed_off_scope": "Four weeks, one site",
            "reviewer_role": "independent", "reviewer": "Priya Nair", "decision": "accepted",
            "rationale": "Reproduced from the export rows.", "reproduced_quantity": "9.5",
        },
    )
    # The buyer chain links the trial, so the same measurement is the support effort.
    signed_source = store.add_source(database, blueprint_id, title="Signed scope", text="signed scope")
    buyer_chain(
        client,
        blueprint_id,
        "signed_order",
        trial_id=trial["id"],
        evidence_source_id=signed_source["id"],
    )

    deployed = field.record_destination_proof(
        database,
        blueprint_id,
        {
            "enrolment_id": operator["id"],
            "destination": "product_transfer",
            "outcome": "measured",
            "trial_measurement_id": measurement["id"],
            "observed_on": "2026-12-09",
            "retention_basis": "Retention measured after 30 days",
            "recorded_by": "Ana",
        },
    )
    assert deployed["support_kind"] == "operator_measurement"
    field.record_destination_proof(
        database,
        blueprint_id,
        {
            "enrolment_id": rehearsal["id"],
            "destination": "product_transfer",
            "outcome": "measured",
            "trial_measurement_id": measurement["id"],
            "observed_on": "2026-12-09",
            "recorded_by": "Ana",
        },
    )

    read = client.get(f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=product_transfer")
    assert read.status_code == 200, read.text
    view = read.json()
    found = slots(view)
    assert found["independent_deployments"]["state"] == "recorded"
    assert "OP · operator measurement" in found["independent_deployments"]["detail"]
    assert "1 rehearsal(s) listed apart" in found["independent_deployments"]["detail"]
    assert "REH" not in found["independent_deployments"]["detail"]
    assert found["retention_after_window"]["state"] == "recorded"
    assert found["buyer_declines"]["state"] == "unobserved"
    assert "not evidence that every buyer accepted" in found["buyer_declines"]["detail"]
    assert view["headline"] == "1 independent deployment(s), 0 decline(s), 1 rehearsal(s) excluded."


# ------------------------------------------------------------------- career
def test_a_career_chain_keeps_stages_separate_and_never_attributes_the_outcome(tmp_path):
    """Expected: submission, invitation, interview and offer are separate; a silent chain
    keeps its no-response; the attribution sentence refuses temporal order."""
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    engagement_id = None
    for kind in ("submission",):
        made = client.post(f"/api/blueprints/{blueprint_id}/artifacts", json={**CAREER, "kind": kind})
        assert made.status_code == 201, made.text
        engagement_id = made.json()["id"]
    silent = client.post(
        f"/api/blueprints/{blueprint_id}/artifact-tracking/answers",
        json={
            "audience": "interview",
            "answer": "no_response",
            "engagement_id": engagement_id,
            "scope": "No reply after two weeks",
            "decision_maker": "Hiring manager",
            "recorded_by": "Ana",
            "observed_on": "2026-12-11",
        },
    )
    assert silent.status_code == 201, silent.text
    view = silent.json()["tracking"]
    found = slots(view)
    assert found["submission"]["state"] == "recorded"
    assert found["invitation"]["state"] == "no_response"
    assert "ends in no response" in found["invitation"]["detail"]
    assert found["interview"]["state"] == "unobserved"
    assert found["follow_up_or_offer"]["state"] == "no_response"
    assert found["interviewer_feedback"]["state"] == "unobserved"
    assert "Never attribute a job outcome to this app" in view["attribution"]
    assert "their order is not evidence" in view["attribution"]
    assert view["counts"]["no_response"] >= 2
    assert view["counts"]["unobserved"] >= 2


def test_an_unknown_audience_is_named_and_a_missing_blueprint_is_404(tmp_path):
    client = make_app(tmp_path)
    blueprint_id = make_blueprint(client)
    bad = client.get(f"/api/blueprints/{blueprint_id}/artifact-tracking?audience=nonsense")
    assert bad.status_code == 422 and bad.json()["code"] == "invalid_audience"
    missing = client.get("/api/blueprints/bp_missing/artifact-tracking?audience=pilot")
    assert missing.status_code == 404