import {useLayoutEffect,useRef,useSyncExternalStore} from "react";
import {useBlueprint} from "../state/blueprint";
import {useWorkspace} from "../state/workspace";

function binding() {
  const s=useBlueprint.getState(), w=useWorkspace.getState();
  return [s.blueprintId,s.branchId,s.parentId,s.rev,s.graphVersion,s.nodes,s.edges,s.requestedUnits,
    s.studioMeta,s.sources,s.logs,s.privateLogCount,s.intentRev,s.pendingSource,s.selectedId,
    s.whatIf,s.saveState,s.saveUnconfirmed,s.deletingBranchId,s.predictOpen,s.prediction,
    w.layer,w.panel,w.selectedEdgeId,w.trial];
}
let cached:ReturnType<typeof binding>|null=null;
function snapshot() {
  const next=binding();
  if(cached && next.every((value,i)=>value===cached![i])) return cached;
  return cached=next;
}
function subscribe(change:()=>void) {
  const a=useBlueprint.subscribe(change),b=useWorkspace.subscribe(change);
  return ()=>{a();b();};
}
/** The render owns the checked frame; this fence additionally rejects a stale
 * handler before React has painted (including a coalesced store ABA). */
export function useStudioActivation() {
  // Some external evidence reads complete without touching the plan inputs.
  // Keep the visible action's committed binding current as well as denying
  // an old handler while React is between two renders.
  const key=useSyncExternalStore(subscribe,snapshot,snapshot);
  // A scope can stay numerically identical across standalone order and
  // preview changes; only the committed render owns its callbacks.
  const token={key};
  const latest=useRef<typeof token|null>(null);
  const matches=()=>binding().every((value,i)=>value===key[i]);
  useLayoutEffect(()=>{ latest.current=token; });
  useLayoutEffect(()=>{
    const check=()=>{
      const previous=latest.current?.key;
      if(previous && !binding().every((value,i)=>value===previous[i])) latest.current=null;
    };
    const a=useBlueprint.subscribe(check),b=useWorkspace.subscribe(check);
    return ()=>{ latest.current=null; a(); b(); };
  },[]);
  return (doIt:()=>void)=>()=>{if(latest.current===token && !document.hidden && matches()) doIt();};
}

/** One-shot focus may outlive the old control, but never the old scope.
 * Guard both the window between setState and paint and a batched ABA. */
export function queueStudioFocus(owner:HTMLElement|null,selector:string,current:()=>boolean) {
  if(!owner || document.hidden) return ()=>{};
  const initial=binding();
  const matches=()=>binding().every((value,i)=>value===initial[i]);
  let valid=true;
  let frame=0;
  const cancel=()=>{
    if(!valid) return;
    valid=false;
    cancelAnimationFrame(frame);
    a();b();
    document.removeEventListener("visibilitychange",hidden);
  };
  const hidden=()=>{if(document.hidden) cancel();};
  const check=()=>{if(!matches()) cancel();};
  const a=useBlueprint.subscribe(check),b=useWorkspace.subscribe(check);
  document.addEventListener("visibilitychange",hidden);
  frame=requestAnimationFrame(()=>{
    if(!valid) return;
    const target=owner.querySelector<HTMLElement>(selector);
    const mayFocus=matches() && current() && owner.isConnected && !document.hidden && target?.isConnected;
    cancel();
    if(mayFocus) target.focus({preventScroll:true});
  });
  return cancel;
}
