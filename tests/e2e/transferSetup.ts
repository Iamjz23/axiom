import { expect, type Page } from "@playwright/test";
import { openSeed } from "./open";

/** Only for a temporary test database. Simulates submitted field records to
 * exercise the non-rehearsal path; this is not a study or real validation. */
export async function transferSetup(page:Page) {
  await openSeed(page);
  const state=await (await page.request.get("/api/state")).json();
  const blueprintId:string=state.blueprint.id, branch_id:string=state.branch.id;
  const bp="/api/blueprints/"+blueprintId;
  async function create(path:string,data:object):Promise<string>{
    const reply=await page.request.post(bp+path,{data});
    expect(reply.ok(),reply.ok()?"":await reply.text()).toBe(true);
    return (await reply.json()).id;
  }
  const recorded_by="scribe-831", assessorRef="grader-819";
  const consent="granted", reviewer_role="independent", evidence_visibility="private";
  const cohort_id=await create("/field/cohorts",{
    name:"Isolated test cohort",kind:"learning",declared_delay_days:7,eligibility_rule:"First-time readers",
    definition:"Test fixtures only",observation_window:"Day one, then seven days later",grader:"Separate coded observer",
    criteria:"Four unaided including the binding constraint",declared_by:recorded_by,
  });
  const enrolmentId=await create("/field/enrolments",{
    role:"learner",cohort_id,participant_label:"reader-418",participant_ref:"reader-418",consent,
    consent_scope:"Test-only record of the explanation and evidence.",consent_at:"2025-05-01T09:00:00Z",
    eligibility:"eligible",recorded_by,
  });
  const first_day_id=await create("/field/first-day",{
    enrolment_id:enrolmentId,case_key:"test-first",started_at:"2025-05-01T10:00:00Z",
    whole_session_minutes:90,practitioner_exception:false,omissions:"No cost estimate",recorded_by,
  });
  const sourceId=await create("/sources",{
    title:"Redacted exercise transcript",text:"TEST-ONLY: hold the booking until a dispatch slot is confirmed.",share_scope:"private",
  });
  const session_id="isolated-session",case_key="test-return",observed_at="2025-05-09T10:20:00Z";
  const elements=["payer_or_output","accountable_handoff","binding_constraint","alternative_tradeoff","reversing_observation"];
  const marks=elements.map(element=>({element,unaided:true,note:""}));
  const draft=await page.request.put(bp+"/protocol-session",{data:{
    case_key,session_id,branch_id,observer:assessorRef,started_at:"2025-05-09T10:01:00Z",assistance:[],
    evidence_source_ids:[sourceId],answers:{decision:"Hold for a dispatch slot."},marks:Object.fromEntries(elements.map(k=>[k,true])),
    notes:{},context:{reviewer_role,consent,observed_at,evidence_visibility},
    record:{passed:true,unanswered:"",nextEvidence:"",marks},
  }});
  expect(draft.ok(),draft.ok()?"":await draft.text()).toBe(true);
  const assessmentId=await create("/protocol-assessments",{
    case_key,session_id,branch_id,reviewer_role,consent,evidence_visibility,observed_at,prompts:[],recorded_by,
  });
  const transferId=await create("/field/transfers",{
    first_day_id,enrolment_id:enrolmentId,transfer_case_key:case_key,attempted_at:"2025-05-09T10:00:00Z",
    key_shown:false,changed_surface:"Dispatch",changed_resource:"Loading dock",changed_authority:"Dispatcher",
    latency_minutes:14,reasoning:"No dock slot left.",justified_hold:"yes",protocol_assessment_id:assessmentId,recorded_by,
  });
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  return {blueprintId,enrolmentId,transferId,firstDayId:first_day_id,assessmentId,sourceId,assessorRef};
}
