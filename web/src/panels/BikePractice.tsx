import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  BIKE_BRIEF, BIKE_PREDICTIONS, BIKE_CAUSES, BIKE_CHECKS, BIKE_INTERVENTIONS, BIKE_AUTHORITIES, BIKE_FLIPS,
  bikeWitness, type BikeSession, type BikeCause, type BikeExcerpt, type BikeRevision, type BikeWitness,
} from "../domain/bikePractice";
import { useBikePractice } from "../state/bikePractice";
import { Choices } from "./APPractice";
import "../styles/bikePractice.css";

const prompts = [
  { key:"cause", question:"What stopped order 4?", options:BIKE_CAUSES },
  { key:"check", question:"What would you check next?", options:BIKE_CHECKS },
  { key:"intervention", question:"Which change would you try?", options:BIKE_INTERVENTIONS },
  { key:"authority", question:"Who can release the bike?", options:BIKE_AUTHORITIES },
  { key:"flip", question:"What would change your explanation?", options:BIKE_FLIPS },
] as const;
const label = (options: readonly {value:string;label:string}[], value:string|null) =>
  options.find(item=>item.value===value)?.label ?? "Not recorded";
function complete(rows:BikeExcerpt[], initial=false) {
  return rows.map(r=>r.id).join() === (initial ? "B1,B2" : "B1,B2,B3,B4,B5") &&
    rows.every(r=>r.label.trim() && r.quote.trim());
}
function Unavailable() {
  return <p id="bike-error" role="alert">This case could not be verified. Return to the invoice and reopen the exercise.</p>;
}
function Records({rows,review}: {rows:BikeExcerpt[];review?:BikeSession["review"]}) {
  return <dl className="ap-documents">{rows.map(row=>{
    const relation=review?.relations.find(x=>x.id===row.id)?.relation;
    return <div key={row.id} data-exhibit={row.id}>
      <dt>{row.id} · {row.label}</dt><dd>{row.quote}
        {relation && <small data-support={relation}>{{
          supports:"Supports your explanation",contradicts:"Contradicts your explanation",
          insufficient:"Not enough on its own",out_of_scope:"A rule, not the cause of the stop",
        }[relation]}</small>}
      </dd>
    </div>;
  })}</dl>;
}

export function BikePrediction({witnesses,predict}:{
  witnesses:BikeExcerpt[]; predict:(answer:BikeCause)=>void;
}) {
  const [choice,choose]=useState<BikeCause>();
  if (!complete(witnesses,true)) return <Unavailable/>;
  return <section id="bike-start" aria-labelledby="bike-title" className="ap-paper bike-spread">
    <div className="ap-file">
      <span className="ap-kicker">Bike service · Synthetic case</span>
      <h1 id="bike-title">{BIKE_BRIEF.split(". ")[0]}.</h1>
      <Records rows={witnesses}/>
    </div>
    <div>
      <Choices<BikeCause> id="bike-prediction" question="What’s your first explanation?" options={BIKE_PREDICTIONS}
        choice={choice} busy={false} onChoose={choose}/>
      <p className="ap-note">Your first answer stays on record. No AI request. Practice never counts as field evidence.</p>
      <div className="ap-actions">
        <button type="button" id="bike-predict" className="ap-primary" disabled={!choice}
          onClick={()=>choice && predict(choice)}>Save & see records</button>
      </div>
    </div>
  </section>;
}

export function BikeRevisionCard({prediction,witnesses,submit}:{
  prediction:BikeCause; witnesses:BikeExcerpt[]; submit:(answers:BikeRevision)=>void;
}) {
  const [position,go]=useState(0);
  const [answers,answer]=useState<Partial<BikeRevision>>({});
  const {key,question,options}=prompts[position];
  const panel=useRef<HTMLDivElement>(null);
  const first=useRef(true);
  useLayoutEffect(()=>{
    if (!first.current) panel.current?.scrollIntoView?.({block:"nearest"});
    first.current=false;
  },[position]);
  if (!complete(witnesses)) return <Unavailable/>;
  const last=position===prompts.length-1;
  return <section id="bike-reveal" aria-labelledby="bike-title" className="ap-paper bike-spread">
    <div className="ap-file">
      <span className="ap-kicker">Bike service · Order 4</span>
      <h1 id="bike-title">Inside the workshop</h1>
      <p className="ap-first"><span>Your first explanation</span>{label(BIKE_PREDICTIONS,prediction)}</p>
      <Records rows={witnesses.slice(2)}/>
      <details><summary>Original report · B1 & B2</summary><Records rows={witnesses.slice(0,2)}/></details>
    </div>
    <div ref={panel}>
      <span className="ap-kicker">Review · {position+1} of {prompts.length}</span>
      <Choices<string> id={"bike-"+key} key={key} question={question} options={options}
        choice={answers[key]} busy={false} onChoose={value=>answer(all=>({...all,[key]:value}))}/>
      <div className="ap-actions">
        <button id="bike-prev" type="button" disabled={!position} onClick={()=>go(position-1)}>Back</button>
        {last ? <button id="bike-submit" type="button" className="ap-primary" disabled={!answers[key]}
          onClick={()=>{
            const {cause,check,intervention,authority,flip}=answers;
            if (cause && check && intervention && authority && flip) submit({cause,check,intervention,authority,flip});
          }}>Save & test the model</button> :
          <button id="bike-next" type="button" className="ap-primary" disabled={!answers[key]} onClick={()=>go(position+1)}>Continue</button>}
      </div>
      {last && <p className="ap-note">Use Back to revise. Saving makes all five decisions final.</p>}
    </div>
  </section>;
}

function Witness({row}:{row:BikeWitness}) {
  type Test = "base" | "inspector" | "technician" | "authority";
  const [choice,test]=useState<Test>("base");
  const {withTechnician:tech,withInspector:ins,withoutApproval:hold}=row;
  const options: [Test,string][]=[
    ["base","Original"],["technician","Technician +"+row.technician.requiredSeconds+" s"],
    ["inspector","Inspector +"+row.inspector.requiredSeconds+" s"],["authority","Same extra inspector time, no confirmed approval"],
  ];
  const scenario={base:row,technician:tech,inspector:ins,authority:hold}[choice];
  const extra=choice==="authority";
  return <section id="bike-witness" aria-label="Order 4 replay" className="ap-file">
    <span className="ap-kicker">Original · Order {row.ordinal} deferred</span>
    <h2>One check needs both people.</h2>
    <p>Order {row.retry.ordinal} took {row.retry.attempts} checks, using {row.retry.inspectorSeconds} seconds of inspector time.</p>
    <table><caption>Order {row.ordinal} at the inspection step</caption>
      <thead><tr><th scope="col">Time</th><th scope="col">Needed</th><th scope="col">Left</th><th scope="col">Used</th></tr></thead>
      <tbody>{(["technician","inspector"] as const).map(role=><tr key={role} data-resource={role}>
        <th scope="row">{role==="technician"?"Technician":"Inspector"}</th>
        <td>{row[role].requiredSeconds} s</td><td data-short={row[role].remainingSeconds<row[role].requiredSeconds}>
          {row[role].remainingSeconds} s</td><td>{row[role].chargedSeconds} s</td>
      </tr>)}</tbody>
    </table>
    <p>No partial booking. Order {row.ordinal} keeps {row.priorSeconds} s of earlier work.</p>
    <div className="bike-tests" role="group" aria-label="Test a different assumption">
      {options.map(([key,text])=><button id={"bike-"+key} key={key} type="button"
        aria-pressed={choice===key} onClick={()=>test(key)}>{text}</button>)}
    </div>
    <div id="bike-result" data-test={choice} role="status">
      <strong>{scenario.completed} of {row.arrived} completed</strong>
      <span>{extra ? hold.held+" held: "+hold.ordinals.map(n=>"#"+n).join(" and ")+". "+ins.capacity+" s of inspector capacity."
        : choice==="base" ? row.deferred+" deferred. Both bookings were required."
        : choice==="technician" ? tech.capacity+" s of technician capacity. Inspector time still runs out."
        : ins.capacity+" s of inspector capacity. Every required check still applies."}</span>
    </div>
    <p className="ap-note">Modeled only. No branch or real approval changes.</p>
  </section>;
}

export function BikeReview({session}:{session:BikeSession}) {
  const [reply,setReply]=useState<{session:BikeSession; row:BikeWitness|null}>();
  const title=useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    let live=true;
    if (session.stage==="review" && session.review && session.revision && complete(session.witnesses)) {
      void bikeWitness(session).then(row=>{
        if (live && useBikePractice.getState().session===session) setReply({session,row});
      });
    }
    return ()=>{live=false;};
  },[session]);
  useEffect(()=>{title.current?.focus();},[reply]);
  const {review,revision}=session;
  if (!review || !revision || !complete(session.witnesses)) return <Unavailable/>;
  if (reply?.session!==session) return <p role="status">Checking the saved decision…</p>;
  if (!reply.row) return <Unavailable/>;
  return <section id="bike-review" aria-labelledby="bike-title" className="ap-paper bike-spread" data-verdict={review.status}>
    <div>
      <span className="ap-kicker">Bike service · Synthetic practice</span>
      <h1 id="bike-title" tabIndex={-1} ref={title}>{{
        supported:"Your explanation fits the records.",needs_review:"Revisit the stop.",abstained:"What the records show",
      }[review.status]}</h1>
      <p>{review.finding}</p>
      <p className="bike-rule" data-unsafe={review.unsafe}>{review.authority}</p>
      <h2>Next check</h2><p>{review.next_check}</p>
      <details id="bike-evidence"><summary>Your decisions & the five records</summary>
        <p className="ap-first"><span>First explanation</span>{label(BIKE_PREDICTIONS,session.prediction)}</p>
        {prompts.map(({key,options},i)=><p className="ap-first" key={key}>
          <span>{["Now","Next check","Change","Release","Would reverse"][i]}</span>{label(options,revision[key])}</p>)}
        <p>{review.flip}</p>
        <Records rows={session.witnesses} review={review}/>
      </details>
      <p className="ap-note">This is a practice decision, not a qualified field result.</p>
    </div>
    <Witness row={reply.row}/>
  </section>;
}

/** Mounted instead of the invoice workspace, never on top of a hidden live
 * graph. A fresh scoped read precedes every entry; leaving cancels late work. */
export function BikePractice({project,branch,onBack}:{project:string;branch:string;onBack:()=>void}) {
  const {stage,session,predict,submit}=useBikePractice();
  const [opened,markOpened]=useState(false);
  useLayoutEffect(()=>{
    const store=useBikePractice.getState();
    void store.resume(project);
    markOpened(true);
    return ()=>store.close();
  },[project,branch]);
  const checking=!opened || stage==="loading";
  const ok=session && session.blueprintId===project && session.branchId===branch && session.baseRev===0 &&
    session.stage===stage;
  return <main id="bike-practice" className="app-shell studio-workspace ap-reading"
    data-hydrated={!checking} onKeyDown={e=>{if (e.key==="Escape") onBack();}}>
    <header><strong>AXIOM</strong><span>Practice</span>
      <button type="button" id="bike-back-ap" onClick={onBack}>Back to invoice</button>
    </header>
    <div className="ap-canvas" key={stage}>
      {checking ? <p role="status">Opening practice…</p> : !ok ? <Unavailable/> :
        session.stage==="predict" ? <BikePrediction witnesses={session.witnesses} predict={prediction=>void predict(prediction)}/> :
        session.stage==="reveal" && session.prediction ?
          <BikeRevisionCard witnesses={session.witnesses} prediction={session.prediction} submit={answer=>void submit(answer)}/> :
          session.stage==="review" ? <BikeReview session={session}/> : <Unavailable/>}
    </div>
  </main>;
}
