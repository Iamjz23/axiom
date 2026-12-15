/** Closed UI choices only. The caller owns scope, permission and callback
 * freshness. Never send the private report or a model-generated action here. */
export type CueAction = "recover" | "inspect" | "trace" | "probe" | "compare" |
  "check-evidence" | "revert" | "review-sharing";
export type StudioCue = Readonly<{
  message: "save" | "missing" | "conflict" | "capacity" | "hold" |
    "refusal" | "displaced" | "fragile" | "review";
  action: CueAction;
  ordinal?: number;
  target?: string;
}>;
export type CueFacts = Readonly<{
  masked:boolean; blocked:boolean; recovery:boolean;
  evidence?:"conflict"|"missing";
  stop?:"hold"|"refusal"|"capacity";
  displaced:boolean; reversal:boolean;
  witnessed?:boolean; ordinal?:number; target?:string;
  mode?:"board"|"trace"|"advanced"|"experiment";
  enabled:ReadonlySet<CueAction>;
}>;

export function studioCue(f: CueFacts): StudioCue|null {
  if(f.masked!==false || f.blocked!==false) return null;
  const choose=(message:StudioCue["message"],action:CueAction,locate=false):StudioCue|null=>{
    if(!f.enabled.has(action)) return null;
    if(!locate || f.witnessed!==true) return {message,action};
    if(f.ordinal!==undefined && (!Number.isSafeInteger(f.ordinal)||f.ordinal<1)) return null;
    return {message,action,...(f.ordinal!==undefined?{ordinal:f.ordinal}:{}),
      ...(f.target?.trim()?{target:f.target}:{})};
  };
  // Select first, then check availability. A disabled choice never exposes
  // a lower-priority instruction, especially sharing or an engine swap.
  if(f.recovery) return choose("save","recover");
  if(f.mode==="experiment") return choose("review","revert");
  if(f.evidence) return choose(f.evidence,"check-evidence");
  if(f.stop==="hold"||f.stop==="refusal") return choose(f.stop,"inspect",true);
  if(f.displaced) return choose("displaced","compare");
  if(f.reversal) return choose("fragile",f.mode==="advanced"?"inspect":"probe");
  if(f.stop==="capacity"){
    if(f.witnessed!==true || (f.mode==="trace" && !f.target?.trim())) return null;
    return choose("capacity",f.mode==="trace"?"probe":"trace",true);
  }
  return choose("review","review-sharing");
}
