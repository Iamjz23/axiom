"""Isolated transfer/2 records. These fixtures are not participant evidence."""
import pytest

from axiom import drawer, field, protocol
from axiom.errors import ApiProblem
from test_field import ELEMENTS, add_source, cohort, enrol, first_day, make_db, transfer


def prepare(tmp_path, *, role="independent", observer="grader-819", observed="2025-05-09T10:20:00Z",
            prompts=None, assisted=None, marks=5, key=False, consent="granted", eligible="eligible",
            evidence=True, at="2025-05-09T10:00:00Z", synthetic=False, inconsistent=False):
    db, bp, branch, _ = make_db(tmp_path)
    study = cohort(db, bp)
    participant = enrol(db, bp, study["id"], "learner", "reader-418", participant_ref="reader-418",
                         consent_at="2025-05-01T09:00:00Z", eligibility=eligible, eligibility_reason="Test fixture",
                         recorded_by="scribe-831", synthetic=synthetic)
    first = first_day(db, bp, participant["id"], started_at="2025-05-01T10:00:00Z", recorded_by="scribe-831")
    source = add_source(db, bp, "Isolated transcript")
    marked = [{"element": e, "unaided": i < marks} for i, e in enumerate(ELEMENTS)]
    payload = {"session_id": "validation", "case_key": "case-b", "branch_id": branch}
    protocol.save_session(db, bp, {
        **payload, "answers":{"decision":"Hold for a dock slot."}, "observer":observer,
        "started_at":"2025-05-09T10:01:00Z", "assistance": assisted or [],
        "marks":{} if inconsistent else {m["element"]:m["unaided"] for m in marked},
        "evidence_source_ids":[source["id"]] if evidence else [],
        "record":{"passed":marks>=4, "marks":marked},
    })
    final = {**payload, "observed_at":observed, "consent":consent, "reviewer_role":role,
             "recorded_by":"scribe-831", "prompts":prompts or [], "evidence_visibility":"private"}
    grade = protocol.finalize_session(db,bp,final)
    attempt = transfer(db,bp,participant["id"],first["id"],grade["id"],attempted_at=at,key_shown=key,
                       recorded_by="scribe-831")
    return db,bp,study["id"],participant["id"],first,source,final,attempt


def attest(info, **updates):
    from axiom.transfer_qualification import record_attestation
    db,*_,attempt = info
    return record_attestation(db,attempt["id"],{
        "assessment_id":attempt["protocol_assessment_id"],"assessor_ref":"grader-819","first_day_id":info[4]["id"],
        "unseen":True,"blind_to_method":True,"independent":True,"real_evidence":True,**updates,
    })


def report(info):
    return field.denominators(info[0],info[1])["cohorts"][0]["qualified_retention"]


def denied(info):
    with pytest.raises(ApiProblem) as err:
        attest(info)
    assert err.value.status in (409,422)
    assert report(info)["assessed"] == 0


def test_grade_cannot_predate_return(tmp_path):
    info=prepare(tmp_path,observed="2025-05-09T11:30:00+02:00")
    assert info[-1]["result"]=="passed"  # unchanged legacy judgement
    denied(info)


def test_self_grade_cannot_qualify(tmp_path):
    info=prepare(tmp_path,role="self")
    assert info[-1]["result"]=="passed"
    denied(info)


@pytest.mark.parametrize("change",[
    dict(role="operator"),dict(role="practitioner"),dict(eligible="unknown"),dict(synthetic=True),
    dict(evidence=False),dict(inconsistent=True),dict(key=True),dict(assisted=["Hint"]),
    dict(prompts=["A suggestion"]),dict(consent="not_recorded"),
    dict(at="2025-05-08T09:59:59Z"),dict(at="2025-05-09"),dict(observed="2025-05-09"),
    dict(observed="2025-05-09T10:13:59Z"),dict(observed="2099-01-01T01:00:00Z"),
])
def test_no_credit_without_every_condition(tmp_path,change):
    denied(prepare(tmp_path,**change))


@pytest.mark.parametrize("person",["reader-418","scribe-831"])
def test_normalized_codes_must_represent_distinct_people(tmp_path,person):
    info=prepare(tmp_path,observer=person.upper().replace("-","  ") + ".")
    with pytest.raises(ApiProblem):
        attest(info,assessor_ref=person)
    assert report(info)["assessed"]==0


@pytest.mark.parametrize("flag",["blind_to_method","unseen","independent","real_evidence"])
@pytest.mark.parametrize("value",[None,False])
def test_no_default_attestation_and_no_overwriting_a_negative(tmp_path,flag,value):
    info=prepare(tmp_path)
    result=attest(info,**{flag:value})
    assert result["attested"] and not result["assessed"] and result["status"]=="unqualified"
    denied(info)


def test_attestation_is_versioned_not_identity_verification_and_does_not_backfill_amendments(tmp_path):
    info=prepare(tmp_path)
    db,bp,_,_,_,_,final,attempt=info
    assert report(info)["assessed"]==0
    saved=attest(info)
    assert saved["status"]=="passed" and saved["assessed"]
    assert attest(info,assessor_ref="GRADER_819")==saved
    with db.connection() as tx:
        rows=tx.execute("SELECT * FROM field_transfer_attestations").fetchall()
        assert len(rows)==1 and len(rows[0]["assessor_key"])==64 and "grader" not in str(dict(rows[0]))
    with pytest.raises(ApiProblem):
        attest(info,assessor_ref="other-457")
    amended=protocol.finalize_session(db,bp,{**final,"supersedes_id":attempt["protocol_assessment_id"]})
    denied(info)
    assert attest(info,assessment_id=amended["id"])["status"]=="passed"


def test_corrected_day_rejects_stale_submission_even_when_outcome_is_identical(tmp_path):
    info=prepare(tmp_path)
    db,bp,_,person,day,*_=info
    assert attest(info)["passed"]
    newer = first_day(db,bp,person,started_at=day["started_at"],supersedes_id=day["id"],
                      correction_reason="Omission correction",recorded_by="scribe-831")
    denied(info)
    assert attest(info,first_day_id=newer["id"])["passed"]


@pytest.mark.parametrize("kind",["first_attempt","first_assessment"])
def test_correction_cannot_turn_an_exposed_answer_into_a_fresh_test(tmp_path,kind):
    info=prepare(tmp_path,key=kind=="first_attempt",prompts=["A hint"] if kind=="first_assessment" else [])
    db,bp,_,person,day,_,final,attempt=info
    if kind=="first_attempt":
        newer=transfer(db,bp,person,day["id"],attempt["protocol_assessment_id"],
                       attempted_at=attempt["attempted_at"],supersedes_id=attempt["id"],key_shown=False,
                       correction_reason="Corrected record",recorded_by="scribe-831")
        info=(*info[:-1],newer)
    else:
        newer=protocol.finalize_session(db,bp,{**final,"supersedes_id":attempt["protocol_assessment_id"],"prompts":[]})
        info=(*info[:-1],{**attempt,"protocol_assessment_id":newer["id"]})
    denied(info)


def test_later_task_cannot_replace_earlier_primary_endpoint(tmp_path):
    info=prepare(tmp_path)
    db,bp,_,person,day,_,_,attempt=info
    assert attest(info)["passed"]
    transfer(db,bp,person,day["id"],transfer_case_key="case-c",
             attempted_at="2025-05-10T10:00:00Z",recorded_by="scribe-831")
    assert report(info)["passes"]==1
    assert report(info)["due"]==1


@pytest.mark.parametrize("what",["permission","consent","first","replacement","branch"])
def test_stale_or_withdrawn_source_never_counts_again(tmp_path,what):
    info=prepare(tmp_path)
    db,bp,_,person,day,source,*_=info
    assert attest(info)["passed"]
    if what=="permission":
        drawer.withdraw(db,bp,dict(subject_kind="source",subject_id=source["id"],reason="Test",actor="Record owner"))
    elif what=="consent":
        field.record_enrolment_event(db,person,dict(kind="withdrew",note="Test",recorded_by="scribe-831"))
    elif what=="replacement":
        from axiom import store
        store.add_source(db,bp,title="New test",text="Updated.",source_key=source["source_key"])
    elif what=="branch":
        from axiom import store
        from axiom.graph import GraphIn
        store.save_branch(db,info[6]["branch_id"],base_rev=0,graph=GraphIn(nodes=[],edges=[]))
    else:
        first_day(db,bp,person,started_at="2025-05-04T10:00:00Z",supersedes_id=day["id"],
                  correction_reason="Later start",recorded_by="scribe-831")
    denied(info)
    row=field.overview(db,bp)["transfers"][0]
    assert row["qualification"]["passed"] is False and row["standing"]["passed"]


@pytest.mark.parametrize("marks",[3,5])
def test_keep_nonreturns_open_and_unqualified_in_the_due_denominator(tmp_path,marks):
    info=prepare(tmp_path,marks=marks)
    db,bp,cid,*_=info
    assert attest(info)["status"]==("passed" if marks==5 else "failed")
    for role in ["open","unknown","nonreturn","synthetic"]:
        p=enrol(db,bp,cid,"learner","fixture-"+role,synthetic=role=="synthetic")
        day=first_day(db,bp,p["id"],started_at="2025-05-01T10:00:00Z")
        if role=="nonreturn":
            field.record_enrolment_event(db,p["id"],dict(kind="did_not_return",note="Test",recorded_by="scribe-831"))
        if role=="unknown":
            transfer(db,bp,p["id"],day["id"],attempted_at="2025-05-10T10:00:00Z")
    r=report(info)
    assert [r[k] for k in ("due","returned","non_returns","due_open","returned_unqualified","assessed")]==[4,2,1,1,1,1]
    assert r["passes"]==int(marks==5) and r["failures"]==int(marks==3)
    assert r["passes_over_due"]["rate"]==(.25 if marks==5 else 0)
    assert r["passes_over_assessed"]["rate"]==(1 if marks==5 else 0)


def refusal(db,bp,person):
    return field.record_use_decision(db,bp,{
        "enrolment_id":person,"decided_on":"2025-05-01","decision":"declined","decision_ref":"Counterexample",
        "model_corrections":"Wrong authority","refusal_reason":"No policy approval","missing_observation":"Handoffs",
        "missing_observation_reason":"A staffing risk","evidence_held_at":"Test vault","recorded_by":"scribe-831",
    })


def test_operator_decision_stops_on_withdrawal(tmp_path):
    db,bp,*_=make_db(tmp_path)
    cid=cohort(db,bp,"field_use")["id"]
    person=enrol(db,bp,cid,"operator","op-12")["id"]
    assert refusal(db,bp,person)["closes_ticket"]
    field.record_enrolment_event(db,person,dict(kind="withdrew",note="Test",recorded_by="scribe-831"))
    assert field.overview(db,bp)["use_decisions"][0]["closes_ticket"] is False


@pytest.mark.parametrize(("role","eligibility","closed"),[("lead","eligible",True),("other","eligible",False),
                                                           ("operator","unknown",False)])
def test_eligible_lead_or_operator_only(tmp_path,role,eligibility,closed):
    db,bp,*_=make_db(tmp_path)
    cid=cohort(db,bp,"field_use")["id"]
    p=enrol(db,bp,cid,role,"op-12",eligibility=eligibility,eligibility_reason="Fixture")
    assert refusal(db,bp,p["id"])["closes_ticket"] is closed
