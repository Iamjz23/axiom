/** Source-free arithmetic has no disclosure permission. These object identities
 * only prove completion of existing metadata reads in this page, not the
 * absence of external changes. No network, storage or graph annotations. */
type State=ReturnType<typeof import("./blueprint").useBlueprint.getState>;
type Stamp={epoch:number;current:(s:State)=>boolean};
const loaded=new WeakMap<object,Stamp>();
const intents=new WeakMap<object,{project:string;intent:State["intent"];rev:number|null}>();
const listeners=new Set<()=>void>();
let read=0, intentRead=0;
export function watchStudyRead(fn:()=>void) {
  listeners.add(fn);
  return ()=>{listeners.delete(fn);};
}
export function invalidateStudy(s:State) {
  read++;
  if(loaded.delete(s.logs)) for(const fn of listeners) fn();
}
export function beginIntentRead(s:State) {
  invalidateStudy(s);
  const id=++intentRead;
  intents.delete(s.sources);
  return (intent:State["intent"],rev:number|null)=>{
    if(id===intentRead && s.blueprintId && (intent===null && rev===null ||
      intent && Number.isSafeInteger(rev) && !intent.source_id && !intent.pack_id && !intent.evidence.length))
      intents.set(s.sources,{project:s.blueprintId,intent,rev});
  };
}
// pack is a local prefix-derived catalog label (e.g. every ap-* graph),
// not evidence of a training session or permission. Bind but never send it.
const identity=(s:State)=>[s.blueprintId,s.branchId,s.parentId,s.rev,s.edges,s.graphVersion,
  s.requestedUnits,s.pack,s.intent,s.intentRev,s.studioMeta,s.sources,s.practiceBranchId,s.groundTruthBranchId];
function eligible(s:State) {
  const observed=intents.get(s.sources);
  return !!s.blueprintId && !!s.branchId && observed?.project===s.blueprintId &&
    observed.intent===s.intent && observed.rev===s.intentRev && s.hydrated && s.saveState==="saved" &&
    !s.saveUnconfirmed && !s.saveError && !s.whatIf && !s.deletingBranchId && !s.pendingSource && !s.sourceNotice &&
    !s.sources.length && !s.logs.length && s.privateLogCount===0 && !s.groundTruthBranchId &&
    !s.practiceBranchId && !s.studioMeta?.practice &&
    (!s.studioMeta || !!s.studioMeta.confidence && Object.values(s.studioMeta.confidence).every(fields=>
      Object.values(fields).every(c=>c?.kind==="base_rate" || c?.kind==="missing")));
}
export function sameInputs(before:State["nodes"],after:State["nodes"]) {
  return before===after || before.length===after.length && before.every((n,i)=>
    n.id===after[i].id && n.data===after[i].data);
}
export function beginLogRead(s:State) {
  invalidateStudy(s);
  const epoch=read,ids=identity(s);
  // React Flow replaces wrapper objects when measuring cards. The ordered
  // IDs and the exact immutable CardData references are the model input.
  const current=(now:State)=>epoch===read && identity(now).every((v,i)=>v===ids[i]) &&
    sameInputs(s.nodes,now.nodes) && eligible(now);
  return (now:State,empty:boolean)=>{
    if(!empty || !current(now)) return;
    loaded.set(now.logs,{epoch,current});
    for(const fn of listeners) fn();
  };
}
export function currentStudy(s:State):Stamp|null {
  const stamp=loaded.get(s.logs);
  return stamp?.current(s)?stamp:null;
}
