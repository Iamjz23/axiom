"""W3c / PROOF-3, M6.3: explicit outcome search across notebooks.

A search retrieves failed, inconclusive and favourable results together, shows the
context, sample, period, adverse cases and portability limits of each, pools only
results counted the same way (numerator over denominator, never an average of
percentages), says "no matching field outcomes" when nothing matches, and never
returns a withdrawn pattern.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import outcomes, store
from axiom.config import Settings
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.main import create_app


def _world(tmp_path: Path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    database = client.app.state.database  # type: ignore[attr-defined]
    ids = []
    for title in ("Notebook one", "Notebook two"):
        created = store.create_blueprint(
            database, title=title, mode="business", graph=GraphIn(nodes=[], edges=[])
        )
        ids.append(created["blueprint"]["id"])
    return client, database, ids


def _payload(**overrides) -> dict:
    return {
        "title": "Prefilled evidence before the queue",
        "mechanism": "collect_earlier",
        "sector": "finance operations",
        "cohort": "duplicate-flag exceptions",
        "unit": "invoice exception",
        "scale": "ten cases per week",
        "constraint": "reviewer minutes",
        "proof_level": "observed",
        "outcome": "failed",
        "pattern": "Moving the receipt check earlier helped only when the receipt already existed.",
        "limitations": "Ten synthetic exceptions; it cannot show a result at another scale.",
        **overrides,
    }


def _create(client, blueprint_id: str, **overrides):
    return client.post(f"/api/blueprints/{blueprint_id}/outcomes", json=_payload(**overrides))


def _search(client, **params):
    response = client.get("/api/outcomes/search", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def test_an_empty_search_says_there_are_no_matching_field_outcomes(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    nothing = _search(client)
    assert nothing["items"] == []
    assert nothing["empty"] is True
    assert nothing["message"] == "no matching field outcomes"
    _create(client, ids[0])
    miss = _search(client, mechanism="no_such_mechanism")
    assert miss["empty"] is True and miss["message"] == "no matching field outcomes"
    hit = _search(client, mechanism="collect_earlier")
    assert hit["empty"] is False and hit["message"] is None


def test_a_search_spans_notebooks_and_keeps_failed_and_inconclusive_results(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    assert _create(client, ids[0], outcome="favorable", title="Worked").status_code == 201
    assert _create(client, ids[1], outcome="failed", title="Did not work").status_code == 201
    assert _create(client, ids[1], outcome="inconclusive", title="Could not tell").status_code == 201

    everything = _search(client, mechanism="collect_earlier")
    assert everything["counts"] == {"failed": 1, "inconclusive": 1, "favorable": 1}
    assert {item["title"] for item in everything["items"]} == {"Worked", "Did not work", "Could not tell"}
    # The per-notebook list sees only its own; the search is what spans.
    own = client.get(f"/api/blueprints/{ids[1]}/outcomes").json()
    assert {item["title"] for item in own["items"]} == {"Did not work", "Could not tell"}
    # A losing outcome is only filtered out when the caller asks for one outcome.
    losses = _search(client, mechanism="collect_earlier", outcome="failed")
    assert [item["title"] for item in losses["items"]] == ["Did not work"]
    mine = _search(client, blueprint_id=ids[1])
    assert sorted(item["own_notebook"] for item in mine["items"]) == [False, True, True]


def test_each_match_shows_context_sample_period_adverse_cases_and_portability(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    created = _create(
        client,
        ids[0],
        numerator=7,
        denominator=40,
        measure_key="reopened_within_14_days",
        period="2026-Q3",
        sample_note="Two sites, ten weeks.",
        adverse_cases="Three duplicates were released twice before the check moved.",
        transferable=True,
    )
    assert created.status_code == 201, created.text
    item = _search(client, constraint="reviewer")["items"][0]
    assert item["context"] == {
        "mechanism": "collect_earlier",
        "sector": "finance operations",
        "cohort": "duplicate-flag exceptions",
        "unit": "invoice exception",
        "scale": "ten cases per week",
        "constraint": "reviewer minutes",
    }
    assert item["sample"] == {
        "numerator": 7,
        "denominator": 40,
        "measure_key": "reopened_within_14_days",
        "period": "2026-Q3",
        "note": "Two sites, ten weeks.",
    }
    assert item["adverse_cases"].startswith("Three duplicates")
    assert item["portability"]["limitations"].startswith("Ten synthetic")
    assert item["portability"]["transferable"] is True
    assert item["applicability_questions"]
    # Nothing that names a notebook or a trial travels with a match.
    assert "blueprint_id" not in item and "trial_id" not in item


def test_pooling_adds_numerators_and_denominators_and_never_averages_rates(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    same = {"measure_key": "reopened_within_14_days", "period": "2026-Q3"}
    _create(client, ids[0], title="Small site", numerator=1, denominator=2, **same)
    _create(client, ids[1], title="Large site", numerator=10, denominator=90, **same)
    # Same cohort and unit, but another period: it must not be folded in.
    _create(client, ids[1], title="Other period", numerator=5, denominator=5, measure_key=same["measure_key"], period="2026-Q4")
    # No sample at all: findable, never pooled.
    _create(client, ids[0], title="No sample")

    result = _search(client, mechanism="collect_earlier")
    assert len(result["items"]) == 4
    [group] = result["pooled"]["groups"]
    assert (group["numerator"], group["denominator"]) == (11, 92)
    assert len(group["ids"]) == 2
    # 11/92 is about 12 percent; the average of 50 percent and 11 percent is not what is shown.
    reasons = {entry["id"]: entry["reason"] for entry in result["pooled"]["not_pooled"]}
    assert len(reasons) == 2
    assert any("no sample" in reason for reason in reasons.values())
    assert any("same definition, period, unit and cohort" in reason for reason in reasons.values())


def test_ranking_orders_by_evidence_and_never_hides_a_loss(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    _create(client, ids[0], title="Assumed win", outcome="favorable", proof_level="assumed")
    _create(client, ids[0], title="Reviewed loss", outcome="failed", proof_level="reviewed")
    _create(client, ids[0], title="Observed tie", outcome="inconclusive", proof_level="observed")
    titles = [item["title"] for item in _search(client)["items"]]
    assert titles == ["Reviewed loss", "Observed tie", "Assumed win"]


def test_filters_are_case_insensitive_and_exact_where_they_should_be(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    _create(client, ids[0])
    assert len(_search(client, sector="FINANCE")["items"]) == 1
    assert len(_search(client, cohort="duplicate")["items"]) == 1
    assert _search(client, proof_level="reviewed")["empty"] is True
    assert len(_search(client, q="receipt")["items"]) == 1
    # A percent sign is a character to look for, not a wildcard.
    assert _search(client, sector="%")["empty"] is True


def test_a_withdrawn_pattern_is_not_retrieved_and_cannot_travel(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    pattern = _create(client, ids[0]).json()
    client.post(f"/api/outcomes/{pattern['id']}/review", json={"reviewer": "Priya"})
    kept = _create(client, ids[0], title="Kept").json()
    withdrawn = client.post(
        f"/api/blueprints/{ids[0]}/withdrawals",
        json={
            "subject_kind": "outcome_pattern",
            "subject_id": pattern["id"],
            "reason": "the cohort definition was wrong",
            "actor": "Priya",
        },
    )
    assert withdrawn.status_code == 201, withdrawn.text
    result = _search(client)
    assert [item["id"] for item in result["items"]] == [kept["id"]]
    assert result["withdrawn_excluded"] == 1
    transfer = client.get(f"/api/outcomes/{pattern['id']}/transfer")
    assert transfer.status_code == 409 and transfer.json()["code"] == "pattern_withdrawn"
    seeded = client.post(f"/api/blueprints/{ids[1]}/outcomes/{pattern['id']}/hypotheses")
    assert seeded.status_code == 409 and seeded.json()["code"] == "pattern_withdrawn"
    listed = client.get(f"/api/blueprints/{ids[0]}/outcomes").json()
    assert {item["id"]: item["withdrawn"] for item in listed["items"]} == {
        pattern["id"]: True,
        kept["id"]: False,
    }


def test_a_sample_is_a_whole_numerator_over_a_positive_denominator(tmp_path: Path) -> None:
    client, database, ids = _world(tmp_path)
    for numerator, denominator in ((5, None), (None, 5), (6, 5), (0, 0)):
        response = _create(client, ids[0], numerator=numerator, denominator=denominator)
        assert response.status_code in (422,), (numerator, denominator, response.text)
    ok = _create(client, ids[0], numerator=0, denominator=12)
    assert ok.status_code == 201
    assert ok.json()["sample"]["numerator"] == 0 and ok.json()["sample"]["denominator"] == 12
    with pytest.raises(ApiProblem):
        outcomes.create_pattern(
            database, ids[0], {**_payload(), "numerator": 1.5, "denominator": 3}
        )


def test_the_new_fields_are_redacted_like_the_rest(tmp_path: Path) -> None:
    client, _database, ids = _world(tmp_path)
    for field, text in (
        ("adverse_cases", "Cost the buyer $4,200 in one week."),
        ("period", "saved 12 hours"),
        ("sample_note", "Result was 40% better"),
    ):
        response = _create(client, ids[0], **{field: text})
        assert response.status_code == 422, (field, response.text)
        assert response.json()["code"] == "redaction_required"


def _record_notebook_names(client, blueprint_id: str) -> None:
    """Put every kind of private name a notebook can hold into one notebook."""
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Northwind Q3 operations review", "text": "Twelve releases; two holds."},
    )
    assert source.status_code == 201, source.text
    offer = client.post(
        f"/api/blueprints/{blueprint_id}/offers",
        json={
            "shape": "diagnostic",
            "payer": "Northwind Traders",
            "paid_unit": "one exception review",
            "buyer_alternative": "A part-time clerk already on staff",
            "switching_cost": "Two weeks of setup before the first review",
            "purchase_authority": "The operations director signs it",
            "quoted_scope": "One site, four weeks of exceptions",
            "kill_question": "Would you pay for this again next quarter?",
        },
    )
    assert offer.status_code == 201, offer.text
    cohort = client.post(
        f"/api/blueprints/{blueprint_id}/field/cohorts",
        json={
            "kind": "interview",
            "name": "Exception interviews",
            "eligibility_rule": "People who handled a released exception",
            "definition": "The person who walked the last ordinary release",
            "observation_window": "One calendar week",
            "grader": "Ana Ortiz",
            "criteria": "Their own account of the hold",
            "declared_by": "Ana Ortiz",
        },
    )
    assert cohort.status_code == 201, cohort.text
    enrolment = client.post(
        f"/api/blueprints/{blueprint_id}/field/enrolments",
        json={
            "cohort_id": cohort.json()["id"],
            "role": "lead",
            "participant_label": "Marisol Vega",
            "participant_ref": "crm-7734",
            "consent": "granted",
            "consent_scope": "An interview about the release hold",
            "consent_at": "2026-11-02",
            "eligibility": "eligible",
            "recorded_by": "Ana Ortiz",
        },
    )
    assert enrolment.status_code == 201, enrolment.text
    interview = client.post(
        f"/api/blueprints/{blueprint_id}/field/interviews",
        json={
            "enrolment_id": enrolment.json()["id"],
            "interviewed_at": "2026-11-03",
            "period_start": "2026-10-26",
            "period_end": "2026-11-01",
            "costly_time": "Two hours a week",
            "stop_errors": "A missing receipt stops the release",
            "cases": [
                {
                    "kind": "last_ordinary_release",
                    "basis": "reported_practice",
                    "case_ref": "CASE-4471",
                    "practice_statement": "We wait for the receipt before releasing.",
                }
            ],
            "recorded_by": "Ana Ortiz",
        },
    )
    assert interview.status_code == 201, interview.text
    artifact = client.post(
        f"/api/blueprints/{blueprint_id}/artifacts",
        json={
            "track": "buyer",
            "kind": "customer_problem",
            "scope": "Signed order for the exception review",
            "evidence_label": "Northwind Traders budget owner",
            "created_by": "Ana Ortiz",
        },
    )
    assert artifact.status_code == 201, artifact.text


def test_a_buyer_name_is_refused_without_a_trial_link(tmp_path: Path) -> None:
    """F-03: a pattern from the app links no trial; the notebook names still travel."""
    client, _database, ids = _world(tmp_path)
    offer = client.post(
        f"/api/blueprints/{ids[0]}/offers",
        json={
            "shape": "diagnostic",
            "payer": "Northwind Traders",
            "paid_unit": "one exception review",
            "buyer_alternative": "A part-time clerk already on staff",
            "switching_cost": "Two weeks of setup before the first review",
            "purchase_authority": "The operations director signs it",
            "quoted_scope": "One site, four weeks of exceptions",
            "kill_question": "Would you pay for this again next quarter?",
        },
    )
    assert offer.status_code == 201, offer.text
    for field, text in (
        ("title", "Northwind Traders receipt check"),
        ("pattern", "It worked for Northwind Traders."),
        ("cohort", "northwind traders exceptions"),
        ("limitations", "One week at Northwind Traders."),
        ("adverse_cases", "Northwind Traders lost two cases."),
        ("applicability_questions", ["Did Northwind Traders approve this?"]),
    ):
        refused = _create(client, ids[0], **{field: text})
        assert refused.status_code == 422, (field, refused.text)
        assert refused.json()["code"] == "redaction_required", field
        assert "name" in refused.json()["message"], field
    # The same notebook still accepts a pattern that names nobody, with no trial.
    kept = _create(client, ids[0], title="Receipt check", pattern="It helped when the receipt existed.")
    assert kept.status_code == 201, kept.text


def test_the_notebook_holds_private_tokens_without_a_trial(tmp_path: Path) -> None:
    """F-03: enrolments, payers, case references, artefacts and sources are private."""
    client, database, ids = _world(tmp_path)
    _record_notebook_names(client, ids[0])
    with database.connection() as connection:
        tokens = {
            token.casefold()
            for token in outcomes._private_tokens(connection, None, ids[0])  # noqa: SLF001
        }
    for expected in (
        "Marisol Vega",
        "crm-7734",
        "Northwind Traders",
        "CASE-4471",
        "Signed order for the exception review",
        "Northwind Traders budget owner",
        "Northwind Q3 operations review",
    ):
        assert expected.casefold() in tokens, expected
    # A different notebook shares no names with this one.
    with database.connection() as connection:
        elsewhere = {
            token.casefold()
            for token in outcomes._private_tokens(connection, None, ids[1])  # noqa: SLF001
        }
    assert "marisol vega" not in elsewhere and "northwind traders" not in elsewhere


def test_a_pattern_is_checked_again_when_it_is_marked_reviewed(tmp_path: Path) -> None:
    """F-03: a draft cannot be reviewed once the notebook has learned a name in it."""
    client, _database, ids = _world(tmp_path)
    pattern = _create(client, ids[0], title="Receipt check at the second site", pattern="It helped.")
    assert pattern.status_code == 201, pattern.text
    source = client.post(
        f"/api/blueprints/{ids[0]}/sources",
        json={"title": "Receipt check at the second site", "text": "Two releases; one hold."},
    )
    assert source.status_code == 201, source.text
    refused = client.post(f"/api/outcomes/{pattern.json()['id']}/review", json={"reviewer": "Priya"})
    assert refused.status_code == 422, refused.text
    assert refused.json()["code"] == "redaction_required"
    listed = client.get(f"/api/blueprints/{ids[0]}/outcomes").json()
    assert [item["review_status"] for item in listed["items"]] == ["draft"]
    # A draft that names nobody is still reviewable in the same notebook.
    clean = _create(client, ids[0], title="Receipt check", pattern="It helped.")
    reviewed = client.post(f"/api/outcomes/{clean.json()['id']}/review", json={"reviewer": "Priya"})
    assert reviewed.status_code == 201, reviewed.text
    assert reviewed.json()["review_status"] == "reviewed"


def test_counts_and_pooling_cover_every_match_but_the_list_is_capped(tmp_path: Path) -> None:
    """F-09: 201 matches; the counts and the pool cover all of them, the list shows 200."""
    client, _database, ids = _world(tmp_path)
    sample = {"numerator": 1, "denominator": 2, "measure_key": "reopened", "period": "2026-Q3"}
    names = ("failed", "inconclusive", "favorable")
    for index in range(201):
        created = _create(client, ids[0], title=f"Case {index}", outcome=names[index % 3], **sample)
        assert created.status_code == 201, created.text
    result = _search(client, mechanism="collect_earlier")
    assert result["total"] == 201
    assert len(result["items"]) == 200
    assert result["truncated"] is True
    # The three counts sum to the total, not to the rendered page of 200.
    assert result["counts"] == {"failed": 67, "inconclusive": 67, "favorable": 67}
    assert sum(result["counts"].values()) == result["total"]
    # The sample beyond the cut is still pooled, as counts and never as a rate.
    [group] = result["pooled"]["groups"]
    assert (group["numerator"], group["denominator"], len(group["ids"])) == (201, 402, 201)
    assert result["pooled"]["not_pooled"] == []
    # A search that fits says it was not cut.
    assert _search(client, mechanism="collect_earlier", outcome="failed")["truncated"] is False
