import { create } from "zustand";
import { bikeApi } from "../api/bikePractice";
import type { BikeCause, BikeRevision, BikeSession } from "../domain/bikePractice";
import { useAPPractice } from "./apPractice";
import { useBlueprint } from "./blueprint";

type State = {
  stage:"idle"|"loading"|"error"|BikeSession["stage"];
  session:BikeSession|null;
  error:string|null;
  blueprintId:string|null;
  resume:(id:string)=>Promise<void>;
  predict:(cause:BikeCause)=>Promise<void>;
  submit:(answer:BikeRevision)=>Promise<void>;
  close:()=>void;
};

const empty={stage:"idle" as const,session:null,error:null,blueprintId:null};
const digest=(v:string)=>/^[a-f0-9]{64}$/.test(v);
let sequence=0;

function active(id:string) {
  const board=useBlueprint.getState(), ap=useAPPractice.getState();
  return board.blueprintId===id && board.studioMeta?.practice==="ap-practice/1" && board.rev===0 &&
    board.branchId===board.practiceBranchId && ap.blueprintId===id && ap.branchId===board.branchId &&
    ap.stage==="review";
}

function valid(next:BikeSession, id:string, prior:BikeSession|null) {
  if(!next || next.blueprintId!==id || next.branchId!==useBlueprint.getState().practiceBranchId ||
      next.baseRev!==0 || !digest(next.decisionId) || !digest(next.evidenceRevision)) return false;
  if(prior && (next.decisionId!==prior.decisionId || next.evidenceRevision!==prior.evidenceRevision ||
    !prior.witnesses.every((w,i)=>next.witnesses[i]?.label===w.label && next.witnesses[i]?.quote===w.quote))) return false;
  const received=next.witnesses.map(w=>w.id).join();
  if(next.stage==="predict") return received==="B1,B2" && !next.prediction && !next.review && !next.revision;
  if(received!=="B1,B2,B3,B4,B5" || !next.prediction) return false;
  if(next.stage==="reveal") return !next.review && !next.revision;
  const r=next.review;
  return next.stage==="review" && !!next.revision && !!r && r.ordinal===4 && digest(r.graphFingerprint)
    && digest(r.policyRevision) && r.engineVersion==="routed-week/3" && r.runnerVersion==="axiom-replay/8";
}

export const useBikePractice=create<State>((set,get)=>{
  async function load(id:string, prior:BikeSession|null, action:()=>Promise<BikeSession>,
    accepts:(s:BikeSession)=>boolean) {
    const token=++sequence;
    if(!active(id)) return set(empty);
    set({...empty,stage:"loading",blueprintId:id});
    try {
      const next=await action();
      if(token!==sequence) return;
      if(!active(id)) return set(empty);
      if(!valid(next,id,prior) || !accepts(next)) throw new Error();
      set({stage:next.stage,session:next,error:null,blueprintId:id});
    } catch {
      if(token===sequence) set(active(id) ? {...empty,blueprintId:id,stage:"error",
        error:"This case could not be verified. Reopen the saved exercise."} : empty);
    }
  }
  return {
    ...empty,
    close(){sequence++;set(empty);},
    resume:(id)=>load(id,null,()=>bikeApi.resume(id),()=>true),
    async predict(cause){
      const s=get().session;
      if(s?.stage==="predict") await load(s.blueprintId,s,()=>bikeApi.predict(s.blueprintId,s.decisionId,cause),
        next=>next.stage==="reveal" && next.prediction===cause);
    },
    async submit(answer){
      const s=get().session;
      if(s?.stage==="reveal") await load(s.blueprintId,s,()=>bikeApi.submit(s.blueprintId,s.decisionId,answer),
        next=>next.stage==="review" && next.prediction===s.prediction &&
          (Object.keys(answer) as (keyof BikeRevision)[]).every(k=>next.revision?.[k]===answer[k]));
    },
  };
});
