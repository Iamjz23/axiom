import {gateSourceId} from "../domain/gateSource";
import {studioTemplate} from "../domain/studioTemplates";
import type {GraphPayload} from "../domain/snapshot";

// Positive arithmetic vocabulary, not "remove suspicious fields". In
// particular an observed order or a gate with a quotation cannot be made
// eligible by stripping that dependency before replay.
const plain=new Set(("family title unitLabel decisionOwner requestedUnits unitPriceCents promisedDays buyerMaxDays "+
  "period currency activeSeconds queueWaitSeconds setupSeconds batchSize reworkBps rateCentsPerHour unitCents "+
  "repeatCents setupCents resourceId resourceLabel attribute standardWhen missing holdGate holdPlacement standardCases "+
  "exceptionCases missingCases baselineSeconds order availableSeconds fixedWeeklyCents variableBasis variableCentsPerUnit").split(" "));
const scalar=(v:unknown)=>v==null || typeof v==="string" || typeof v==="number" && Number.isFinite(v);
const fields=(obj:unknown,allowed:string)=>!!obj && typeof obj==="object" && !Array.isArray(obj) &&
  Object.entries(obj).every(([k,v])=>allowed.split(" ").includes(k) && scalar(v));
// Accept only verbatim built-in illustrative text, never custom notes.
let templates:ReturnType<typeof studioTemplate>["graph"]["nodes"]|undefined;
function structured(key:string,value:unknown,node:GraphPayload["nodes"][number]) {
  if(typeof value==="string" && ["actor","owner","failure","artifactIn","artifactOut","detail","outcomeDefinition","perspective"].includes(key)){
    templates??=(["service","enterprise","role"] as const).flatMap(template=>
      studioTemplate({template,lens:"owner_pl",prompt:""}).graph.nodes);
    if(templates.some(n=>n.id===node.id && n.data.family===node.data.family && n.data[key]===value)) return true;
  }
  // Saved snapshots expand optional fields to null and empty collections.
  // Accept those exact inert defaults, not an arbitrary null extension.
  if(value===null && ("subtitle cohort unitOfWork committedLoad qualityFloor outcomeDefinition elapsedDays actor tag "+
    "artifactIn artifactOut owner failure observedCases perspective lossCondition detail destinationBriefs pilotOffer "+
    "offerOptions analogy assumedBenefitCents measuredResultCents actualCashCents").split(" ").includes(key)) return true;
  switch(key) {
    case "candidates":case "exceptionRegister":case "scenarios":return Array.isArray(value) && !value.length;
    case "provenance":return !!value && typeof value==="object" && Object.values(value).every(v=>v==="assumed" || v==="unknown");
    case "fieldMeta":return !!value && typeof value==="object" && Object.values(value).every(v=>fields(v,"unit claimId") && v.claimId==null);
    case "gates":return Array.isArray(value) && value.every(g=>fields(g,"id state reviewer condition measured sourceId") && g.sourceId==null && !gateSourceId(g) && g.measured==null);
    case "jointCounts":return value==null || fields(value,"ss se es ee");
    case "extraResources":return Array.isArray(value) && value.every(r=>fields(r,"resourceId activeSeconds rateCentsPerHour"));
    case "retryEvents":return Array.isArray(value) && value.every(e=>fields(e,"ordinal caseId trigger secondOutcome"));
    case "tag":return value==="Synthetic training example" || value==="Assumed";
    case "detail":return value==="Synthetic intervention: 330 seconds per exception instead of 360. Not measured.";
    default:return false;
  }
}
export function sourceFree(graph:GraphPayload):boolean {
  return [1,2,3,4].includes(graph.schema_version) && graph.nodes.length>0 &&
    graph.nodes.every(node=>["demand","process","decision","constraint","economics"].includes(node.data.family) &&
      node.data.order!=="observed" && Object.entries(node.data).every(([key,v])=>plain.has(key)?scalar(v):structured(key,v,node))) &&
    graph.edges.every(e=>(e.relation==="flows_to" || e.relation==="uses_resource") && !e.contextLabel);
}
