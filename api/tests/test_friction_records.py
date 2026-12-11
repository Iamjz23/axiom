"""D-72: friction records, information purchases and three alternatives.

These tests hold the persisted record to the D-72 module rather than to prose:
the stored packet names the actor, case, task, consequence and payer; the rival
stays standing; the observation type is one of four states; a record is only
written with a named permitter; the purchases rank by expected value; and the
three alternatives are exactly the three requested kinds.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import friction
from axiom.config import Settings
from axiom.db import SCHEMA_VERSION
from axiom.main import create_app

EMPTY_GRAPH = {"schema_version": 1, "nodes": [], "edges": []}


def make_client(root: Path) -> TestClient:
    app = create_app(Settings.for_test(root))
    paths = {getattr(route, "path", "") for route in app.routes}
    # The one-line registration in main.py is part of this worker's job; if it
    # is missing, the test says so instead of quietly mounting a private app.
    assert "/api/blueprints/{blueprint_id}/friction-records" in paths
    return TestClient(app)


def create_blueprint(client: TestClient, title: str = "Friction board") -> str:
    response = client.post(
        "/api/blueprints", json={"title": title, "mode": "business", "graph": EMPTY_GRAPH}
    )
    assert response.status_code == 201, response.text
    return response.json()["blueprint"]["id"]


def purchase(
    question: str,
    answerer: str,
    minutes: int,
    outcomes: list[tuple[str, int, int]],
) -> dict:
    return {
        "question": question,
        "answerer": answerer,
        "evidence_cost_minutes": minutes,
        "loaded_rate_cents_per_hour": 6_000,
        "candidate_outcomes": [
            {
                "outcome": outcome,
                "probability_bps": probability,
                "decision_swing_cents": swing,
            }
            for outcome, probability, swing in outcomes
        ],
        "next_action": "Ask for the missing field on the next case.",
    }


def record_payload(**overrides) -> dict:
    """Three purchases with a known expected-value order: C, A, B."""
    payload = {
        "actor": "Reviewer on the late packet",
        "case_ref": "AP-1042",
        "task": "sign the packet after the first-pass check",
        "consequence": "The packet goes out after the promised cutoff and the buyer notices.",
        "paid_by": "The reviewer, in an unpaid 25-minute evening recovery",
        "source_version": "packet-log@2026-12-10",
        "observed_on": "2026-12-10",
        "observation_type": "observed",
        "rival": "Late source files, not the checking step, explain the missed cutoff.",
        "permitted_by": "The operations lead",
        "purchases": [
            purchase(
                "Which field is missing most often?",
                "The reviewer",
                10,
                [("missing", 6_000, 3_000), ("present", 4_000, 1_000)],
            ),
            purchase(
                "Would a checklist change the cutoff?",
                "The dispatch lead",
                60,
                [("yes", 5_000, 10_000), ("no", 5_000, 2_000)],
            ),
            purchase(
                "How often is the packet already late at intake?",
                "The intake clerk",
                5,
                [("often", 10_000, 2_000)],
            ),
        ],
    }
    payload.update(overrides)
    return payload


def create_record(client: TestClient, blueprint_id: str, payload: dict) -> dict:
    response = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=payload
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_a_record_is_stored_with_ranked_purchases_and_three_alternatives(
    tmp_path: Path,
) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    packet = create_record(client, blueprint_id, record_payload())

    # The record is the observation the operator wrote, with the D-72 names.
    assert packet["friction"] == {
        "actor": "Reviewer on the late packet",
        "case": "AP-1042",
        "task": "sign the packet after the first-pass check",
        "consequence": "The packet goes out after the promised cutoff and the buyer notices.",
        "who_paid": "The reviewer, in an unpaid 25-minute evening recovery",
        "source_version": "packet-log@2026-12-10",
        "event_time": "2026-12-10",
        "observation_type": "observed",
        "possible_rival": "Late source files, not the checking step, explain the missed cutoff.",
        # Schema 37: none of the step-1 facts was stated, so none is invented.
        "cost_category": None,
        "observed_numerator": None,
        "observed_denominator": None,
        "observed_period": None,
        "incident_ref": None,
        "incident_kind": None,
    }
    assert len(packet["gaps"]) == 3
    assert packet["permitted_by"] == "The operations lead"
    assert packet["blueprint_id"] == blueprint_id

    # Expected value is the stated-prior swing minus the evidence cost; the rank
    # order therefore follows those arithmetic facts, not insertion order.
    assert [row["question"] for row in packet["information_purchases"]] == [
        "How often is the packet already late at intake?",
        "Which field is missing most often?",
        "Would a checklist change the cutoff?",
    ]
    assert [row["rank"] for row in packet["information_purchases"]] == [1, 2, 3]
    assert [row["expected_value_cents"] for row in packet["information_purchases"]] == [
        1_500,
        1_200,
        0,
    ]
    assert [row["evidence_cost_cents"] for row in packet["information_purchases"]] == [
        500,
        1_000,
        6_000,
    ]

    # Three alternatives, exactly the requested kinds and tied to this record.
    assert [item["kind"] for item in packet["alternatives"]] == list(
        friction.ALTERNATIVE_KINDS
    )
    assert {item["kind"] for item in packet["alternatives"]} == {
        "upstream_artifact",
        "human_routing",
        "ai_assisted",
    }
    assert all(
        "AP-1042" in item["title"]
        or "AP-1042" in item["summary"]
        or "AP-1042" in item["trigger"]
        for item in packet["alternatives"]
    )
    assert packet["human_steps"]

    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT * FROM friction_records WHERE id=?", (packet["id"],)
        ).fetchone()
    assert row["blueprint_id"] == blueprint_id
    assert row["case_ref"] == "AP-1042"
    assert row["paid_by"].startswith("The reviewer")
    assert row["permitted_by"] == "The operations lead"
    assert row["observation_type"] == "observed"
    assert json.loads(row["purchases_json"])[0]["question"] == (
        "Which field is missing most often?"
    )


def test_list_and_get_return_the_same_stored_packet(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    created = create_record(client, blueprint_id, record_payload())

    listing = client.get(f"/api/blueprints/{blueprint_id}/friction-records")
    assert listing.status_code == 200, listing.text
    body = listing.json()
    assert body["count"] == 1
    assert [item["id"] for item in body["items"]] == [created["id"]]
    assert body["items"][0] == created

    one = client.get(
        f"/api/blueprints/{blueprint_id}/friction-records/{created['id']}"
    )
    assert one.status_code == 200, one.text
    assert one.json() == created

    # A second record is newer; the list is newest first and both stay readable.
    second = create_record(
        client,
        blueprint_id,
        record_payload(case_ref="AP-1043", actor="Second reviewer"),
    )
    listed = client.get(f"/api/blueprints/{blueprint_id}/friction-records").json()
    assert [item["id"] for item in listed["items"]] == [second["id"], created["id"]]
    assert listed["count"] == 2


def test_the_api_accepts_the_d72_names_and_stores_one_name(tmp_path: Path) -> None:
    """The wire may say case/who_paid/event_time/possible_rival; the row has one name."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    canonical = record_payload()
    aliased = {
        "actor": canonical["actor"],
        "case": canonical["case_ref"],
        "task": canonical["task"],
        "consequence": canonical["consequence"],
        "who_paid": canonical["paid_by"],
        "source_version": canonical["source_version"],
        "event_time": canonical["observed_on"],
        "observation_type": canonical["observation_type"],
        "possible_rival": canonical["rival"],
        "permitted_by": canonical["permitted_by"],
        "purchases": canonical["purchases"],
    }
    packet = create_record(client, blueprint_id, aliased)
    assert packet["friction"]["case"] == "AP-1042"
    assert packet["friction"]["who_paid"].startswith("The reviewer")
    assert packet["friction"]["event_time"] == "2026-12-10"
    assert packet["friction"]["possible_rival"].startswith("Late source files")
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT case_ref, paid_by, observed_on, rival FROM friction_records WHERE id=?",
            (packet["id"],),
        ).fetchone()
    assert tuple(row) == (
        "AP-1042",
        "The reviewer, in an unpaid 25-minute evening recovery",
        "2026-12-10",
        "Late source files, not the checking step, explain the missed cutoff.",
    )


def test_another_blueprint_cannot_read_or_list_the_record(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    owner = create_blueprint(client, "Owner")
    stranger = create_blueprint(client, "Stranger")
    packet = create_record(client, owner, record_payload())

    # The same record id under another notebook is simply not there.
    missing = client.get(
        f"/api/blueprints/{stranger}/friction-records/{packet['id']}"
    )
    assert missing.status_code == 404
    assert missing.json()["code"] == "not_found"

    stranger_list = client.get(f"/api/blueprints/{stranger}/friction-records")
    assert stranger_list.status_code == 200
    assert stranger_list.json()["items"] == [] and stranger_list.json()["count"] == 0
    assert stranger_list.json()["demand"]["mentions"] == 0

    owner_get = client.get(
        f"/api/blueprints/{owner}/friction-records/{packet['id']}"
    )
    assert owner_get.status_code == 200
    assert owner_get.json()["id"] == packet["id"]

    unknown = client.post("/api/blueprints/no-such-blueprint/friction-records", json=record_payload())
    assert unknown.status_code == 404 and unknown.json()["code"] == "not_found"


@pytest.mark.parametrize("permitted_by", ["", "   "])
def test_a_record_without_permission_is_refused_with_a_reason(
    tmp_path: Path, permitted_by: str
) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    without_permission = record_payload(permitted_by=permitted_by)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=without_permission
    )
    assert response.status_code == 422
    assert response.json()["code"] == "permission_required"
    assert "without permission" in response.json()["message"]
    assert client.get(f"/api/blueprints/{blueprint_id}/friction-records").json()["count"] == 0


def test_deleting_the_blueprint_removes_its_friction_records(tmp_path: Path) -> None:
    """The record belongs to one notebook; the foreign key is a cascade, not an orphan."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    create_record(client, blueprint_id, record_payload())
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        before = connection.execute(
            "SELECT COUNT(*) FROM friction_records WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()[0]
        connection.execute("DELETE FROM blueprints WHERE id=?", (blueprint_id,))
        after = connection.execute(
            "SELECT COUNT(*) FROM friction_records WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()[0]
    assert (before, after) == (1, 0)


@pytest.mark.parametrize(
    "change",
    [
        {"observed_on": "not-a-date"},
        {"observation_type": "guessed"},
        {"actor": "   "},
        {"consequence": ""},
    ],
)
def test_validation_refuses_an_unreadable_observation(tmp_path: Path, change: dict) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    payload = record_payload(**change)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=payload
    )
    assert response.status_code == 422, response.text
    assert client.get(f"/api/blueprints/{blueprint_id}/friction-records").json()["count"] == 0


def test_validation_refuses_purchases_whose_priors_do_not_sum(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    payload = record_payload()
    payload["purchases"][0]["candidate_outcomes"][0]["probability_bps"] = 5_000
    response = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=payload
    )
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_friction"
    assert "sum to 10000" in response.json()["message"]


def test_a_purchase_without_a_question_names_the_task(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    payload = record_payload()
    del payload["purchases"][0]["question"]
    packet = create_record(client, blueprint_id, payload)
    row = next(
        item
        for item in packet["information_purchases"]
        if item["answerer"] == "The reviewer"
    )
    assert "sign the packet after the first-pass check" in row["question"]
    assert "AP-1042" in row["question"]


def test_schema_35_has_the_friction_table_and_its_columns(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    assert SCHEMA_VERSION >= 36
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        columns = {
            row[1]: row[2]
            for row in connection.execute("PRAGMA table_info(friction_records)")
        }
        index = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='index' AND name='friction_records_by_blueprint'"
        ).fetchone()
    assert set(columns) == {
        "id",
        "blueprint_id",
        "actor",
        "case_ref",
        "task",
        "consequence",
        "paid_by",
        "source_version",
        "observed_on",
        "observation_type",
        "rival",
        "permitted_by",
        "purchases_json",
        "created_at",
        "cost_category",
        "observed_numerator",
        "observed_denominator",
        "observed_period",
        "incident_ref",
        "incident_kind",
    }
    assert columns["id"] == "TEXT"
    assert columns["observation_type"] == "TEXT"
    assert index is not None

    # The permission gate is also a schema rule, not only a route check.
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        with pytest.raises(sqlite3.IntegrityError):
            connection.execute(
                """INSERT INTO friction_records(
                       id, blueprint_id, actor, case_ref, task, consequence, paid_by,
                       source_version, observed_on, observation_type, rival,
                       permitted_by)
                   VALUES('bad',?,'a','c','t','x','p','v','2026-12-10',
                          'observed','r','   ')""",
                (blueprint_id,),
            )

def test_a_derived_question_fits_the_contract_at_maximum_inputs(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    payload = record_payload(
        task="t" * 500,
        case_ref="c" * 500,
        purchases=[
            {
                "answerer": "The reviewer",
                "evidence_cost_minutes": 5,
                "loaded_rate_cents_per_hour": 6_000,
                "candidate_outcomes": [
                    {"outcome": "yes", "probability_bps": 5_000, "decision_swing_cents": 100},
                    {"outcome": "no", "probability_bps": 5_000, "decision_swing_cents": 0},
                ],
                "next_action": "Ask on the next case.",
            }
        ],
    )
    packet = create_record(client, blueprint_id, payload)
    question = packet["information_purchases"][0]["question"]
    assert len(question) <= 1_000
    assert question.startswith("What would answer")


def test_an_identical_purchase_is_stored_and_ranked_once(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    same = purchase(
        "Which field is missing most often?",
        "The reviewer",
        10,
        [("missing", 6_000, 3_000), ("present", 4_000, 1_000)],
    )
    packet = create_record(client, blueprint_id, record_payload(purchases=[same, dict(same)]))
    assert len(packet["information_purchases"]) == 1
    assert len({entry["rank"] for entry in packet["information_purchases"]}) == 1

def test_the_same_purchase_with_reversed_outcomes_is_still_one_purchase(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    forward = purchase(
        "Which field is missing most often?",
        "The reviewer",
        10,
        [("missing", 6_000, 3_000), ("present", 4_000, 1_000)],
    )
    reversed_outcomes = {
        **forward,
        "candidate_outcomes": list(reversed(forward["candidate_outcomes"])),
    }
    packet = create_record(
        client, blueprint_id, record_payload(purchases=[forward, reversed_outcomes])
    )
    assert len(packet["information_purchases"]) == 1


def test_an_unpaired_surrogate_is_refused_before_sqlite(tmp_path: Path) -> None:
    from axiom import store
    from axiom.errors import ApiProblem

    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    payload = record_payload(task="sign the packet \ud800 after the check")
    # A JSON client cannot encode a lone surrogate; the store is the boundary that
    # must turn it into a named 422 rather than letting sqlite raise a 500.
    with pytest.raises(ApiProblem) as raised:
        store.create_friction_record(client.app.state.database, blueprint_id, payload)
    assert raised.value.status == 422
    assert raised.value.code == "invalid_friction"


# ------------------------------------------------------------ W8f1: the handbook's method steps


def test_a_record_states_where_the_cost_lands_and_an_observed_denominator(tmp_path: Path) -> None:
    """Step 1: cost category and 'six of 28 eligible requests last month'."""
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    packet = create_record(
        client,
        blueprint_id,
        record_payload(
            cost_category="waiting",
            observed_numerator=6,
            observed_denominator=28,
            observed_period="last month",
        ),
    )
    shown = packet["friction"]
    assert shown["cost_category"] == "waiting"
    assert (shown["observed_numerator"], shown["observed_denominator"], shown["observed_period"]) == (
        6,
        28,
        "last month",
    )
    assert not any("cost category" in gap or "denominator" in gap for gap in packet["gaps"])
    for bad in (
        {"cost_category": "because"},
        {"observed_numerator": 6},  # a numerator alone is not a denominator
        {"observed_numerator": 30, "observed_denominator": 28, "observed_period": "last month"},
        {"observed_numerator": 1, "observed_denominator": 0, "observed_period": "last month"},
    ):
        response = client.post(
            f"/api/blueprints/{blueprint_id}/friction-records", json=record_payload(**bad)
        )
        assert response.status_code == 422, bad


def test_repeated_mentions_of_one_buyer_are_one_incident_not_independent_demand(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    for note in ("first call", "second call", "chasing email"):
        create_record(
            client,
            blueprint_id,
            record_payload(
                cost_category="unserved_demand",
                incident_ref="Buyer: Northwind AP",
                incident_kind="buyer",
                consequence=f"Northwind asked again ({note}).",
            ),
        )
    # The same buyer spelled differently is still that buyer.
    create_record(
        client, blueprint_id, record_payload(cost_category="unserved_demand", incident_ref="buyer:  NORTHWIND ap", incident_kind="buyer")
    )
    create_record(client, blueprint_id, record_payload(incident_ref="Buyer: Contoso", incident_kind="buyer"))
    create_record(client, blueprint_id, record_payload())  # an unlinked mention stands alone
    demand = client.get(f"/api/blueprints/{blueprint_id}/friction-records").json()["demand"]
    assert demand["mentions"] == 6
    # Northwind (4 mentions) + Contoso + the unlinked one.
    assert demand["independent_incidents"] == 3
    assert demand["unlinked_mentions"] == 1
    northwind = [row for row in demand["linked_incidents"] if "northwind" in row["ref"].lower()]
    assert [row["mentions"] for row in northwind] == [4]
    # An incident_kind with nothing to link to is refused.
    bad = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=record_payload(incident_kind="buyer")
    )
    assert bad.status_code == 422


def test_probabilities_are_optional_and_the_purchase_still_shows_what_each_answer_changes(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    deferred = {
        "question": "What is the exception mix?",
        "answerer": "The intake clerk",
        "evidence_cost_minutes": 15,
        "candidate_outcomes": [
            {"outcome": "mostly missing fields", "changes_next_action": "Fix the intake template"},
            {"outcome": "mostly late files", "changes_next_action": "Route late files to the dispatcher"},
        ],
        "next_action": "Sample the last 28 requests.",
    }
    stated = purchase("Would a checklist help?", "Dispatch lead", 5, [("yes", 5_000, 4_000), ("no", 5_000, 0)])
    packet = create_record(client, blueprint_id, record_payload(purchases=[deferred, stated]))
    by_question = {row["question"]: row for row in packet["information_purchases"]}
    shown = by_question["What is the exception mix?"]
    assert shown["probability_status"] == "deferred" and shown["expected_value_cents"] is None
    assert shown["answerer"] == "The intake clerk" and shown["evidence_cost_minutes"] == 15
    assert [o["changes_next_action"] for o in shown["candidate_outcomes"]] == [
        "Fix the intake template",
        "Route late files to the dispatcher",
    ]
    assert all(o["probability_bps"] is None for o in shown["candidate_outcomes"])
    # Nothing is guessed: a deferred purchase ranks after one that states its own prior.
    assert packet["information_purchases"][-1]["question"] == "What is the exception mix?"
    # It survives a read back.
    again = client.get(f"/api/blueprints/{blueprint_id}/friction-records/{packet['id']}").json()
    assert again["information_purchases"] == packet["information_purchases"]


def test_a_partial_prior_is_refused_rather_than_completed(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    half = {
        "answerer": "The clerk",
        "evidence_cost_minutes": 5,
        "candidate_outcomes": [
            {"outcome": "a", "probability_bps": 10_000, "decision_swing_cents": 100},
            {"outcome": "b"},
        ],
        "next_action": "Ask.",
    }
    response = client.post(
        f"/api/blueprints/{blueprint_id}/friction-records", json=record_payload(purchases=[half])
    )
    assert response.status_code == 422 and "every candidate outcome or for none" in response.json()["message"]


def test_generated_alternatives_assume_no_resource_and_every_trigger_names_the_record(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    blueprint_id = create_blueprint(client)
    packet = create_record(client, blueprint_id, record_payload())
    for item in packet["alternatives"]:
        assert item["resource_status"] == "assumption", item["kind"]
        assert item["resource"].startswith("Assumption, not verified"), item["kind"]
        assert item["unknowns"], item["kind"]
        # The record's own case or task is in every trigger, so a template cannot be pasted on.
        assert "AP-1042" in item["trigger"] or "sign the packet" in item["trigger"], item["kind"]
    assisted = next(item for item in packet["alternatives"] if item["kind"] == "ai_assisted")
    assert "already reserved" not in assisted["resource"]
    assert "provider budget exists" in assisted["resource"]
    assert any("provider budget" in unknown for unknown in assisted["unknowns"])
    upstream = next(item for item in packet["alternatives"] if item["kind"] == "upstream_artifact")
    assert "no new headcount" not in upstream["resource"]


def test_migration_037_keeps_a_legacy_friction_row_readable_with_its_gaps(tmp_path: Path) -> None:
    import sqlite3

    from axiom import db as dbmod
    from axiom import store
    from axiom.db import Database

    path = tmp_path / "legacy.db"
    connection = sqlite3.connect(path)
    connection.executescript((Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8"))
    connection.close()
    connection = dbmod.connect(path)
    for step in range(2, 37):
        dbmod.apply_migration(connection, step, dbmod.migration_script(step).read_text(encoding="utf-8"))
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','t','business')")
    connection.execute(
        """INSERT INTO friction_records(id,blueprint_id,actor,case_ref,task,consequence,paid_by,
             source_version,observed_on,observation_type,rival,permitted_by,purchases_json)
           VALUES('f1','bp','a','c','t','x','p','v','2026-12-10','observed','r','lead',
             '[{"question":"q","answerer":"a","evidence_cost_minutes":5,"loaded_rate_cents_per_hour":6000,
               "candidate_outcomes":[{"outcome":"y","probability_bps":10000,"decision_swing_cents":100}],
               "next_action":"n"}]')"""
    )
    connection.commit()
    connection.close()
    database = Database(path)
    database.initialize()
    packet = store.get_friction_record(database, "bp", "f1")
    assert packet["friction"]["cost_category"] is None
    assert len(packet["gaps"]) == 3
    assert packet["information_purchases"][0]["expected_value_cents"] == 100 - 500
