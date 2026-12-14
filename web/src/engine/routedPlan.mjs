/**
 * Two sequential exclusive decisions. No probability multiplication, time
 * extrapolation, implicit retry or calendar inference. The compiler supplies
 * bounded ordered rows and concrete paths; every arrival has one terminal.
 */
export const PLAN_ENGINE_VERSION = "routed-week/2";
export const VECTOR_ENGINE_VERSION = "routed-week/3";
export const PLAN_LIMITS = Object.freeze({ cases: 10_000, stages: 64, visits: 250_000 });
const routes = ["standard", "exception", "unknown"];
const check = (ok, message) => { if (!ok) throw new Error(message); };
const id = value => typeof value === "string" && !!value && value.trim() === value && value.length <= 128;
const whole = (n, limit) => Number.isSafeInteger(n) && n >= 0 && n <= limit;
const amount = n => n === null || whole(n, 1_000_000_000_000);
const compare = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
function unique(values) {
  return values.every(id) && new Set(values).size === values.length;
}
const cents = value => String(value < 0n ? -((-value + 1800n) / 3600n) : (value + 1800n) / 3600n);

/** Validate independently of the graph reader, including calls from a worker. */
function compile(spec, vector=false) {
  check(spec.engineVersion === (vector ? VECTOR_ENGINE_VERSION : PLAN_ENGINE_VERSION), "Unsupported plan version.");
  check(["CAD","USD"].includes(spec.currency) && amount(spec.unitPriceCents) &&
    amount(spec.fixedWeeklyCents) && amount(spec.variableCentsPerUnit), "Check the plan's currency and whole cents.");
  check(whole(spec.requestedUnits, PLAN_LIMITS.cases) && Array.isArray(spec.cases) &&
    spec.cases.length === spec.requestedUnits && unique(spec.cases.map(c => c.id)),
    "Use at most 10,000 distinct cases matching the volume.");
  check(["scenario","observed"].includes(spec.basis) && spec.cases.every(c =>
    routes.includes(c.first) && routes.includes(c.second) &&
    (spec.basis === "observed" || (c.first !== "unknown" && c.second !== "unknown"))),
    "A case has an unsupported classification.");
  check(spec.pools.length <= 200 && unique(spec.pools.map(p => p.id)) &&
    spec.pools.every(p => (p.availableSeconds === null || whole(p.availableSeconds,1e9)) &&
      amount(p.rateCentsPerHour ?? null)), "Each named pool needs whole seconds or unknown capacity and a valid rate.");
  check(spec.gates.length <= 4001 && unique(spec.gates.map(g => g.id)) &&
    spec.gates.every(g => ["pass","fail","unknown"].includes(g.state)), "Check the named gates and their states.");
  check(spec.decisions.length === 2 && id(spec.firstVia) &&
    unique([spec.demandId,spec.outcomeId,...spec.decisions.map(d => d.id)]), "Use two distinct decisions and one outcome.");
  const gates = new Map(spec.gates.map(g => [g.id,g]));
  const local = new Set();
  const pools = new Set(spec.pools.map(p => p.id));
  const work = new Map();
  const inspect = (steps, ordinal) => {
    check(Array.isArray(steps) && steps.length <= PLAN_LIMITS.stages && unique(steps.map(s=>s.id)),
      "Use an acyclic path of at most 64 stages.");
    for (const s of steps) {
      check(id(s.via) && pools.has(s.poolId) && whole(s.seconds,86_400) && s.seconds > 0 &&
        Object.keys(s).every(k => ["id","via","poolId","seconds"].includes(k) ||
          (vector && (k==="extraResources" || k==="retryEvents"))),
        "Each work step needs one pool, one wire and 1–86,400 whole seconds.");
      const prior = work.get(s.id);
      check(!prior || (prior.ordinal === ordinal && prior.poolId === s.poolId && prior.seconds === s.seconds),
        "A repeated work identifier must denote the same reunion step.");
      if (vector && prior) check(JSON.stringify([s.extraResources,s.retryEvents])===
        JSON.stringify([prior.extraResources,prior.retryEvents]), "A shared step must have one resource and retry contract.");
      work.set(s.id,{...s,ordinal});
    }
  };
  inspect(spec.prefix,0);
  for (const [i,d] of spec.decisions.entries()) {
    check(["hold","exception"].includes(d.missing),"Declare how missing classifications are handled.");
    if (d.hold) {
      const {gateId,placement} = d.hold;
      check(gates.has(gateId) && !local.has(gateId) && gateId !== "delivery_window" &&
        ["before_exception","after_exception"].includes(placement),"Check the decision's own exception authority.");
      local.add(gateId);
    }
    for (const arm of [d.arms.standard,d.arms.exception]) {
      check(id(arm.exit) && arm.steps.length > 0, "Both arms must reconnect through a modeled step.");
      inspect(arm.steps,i+1);
    }
  }
  const global = spec.gates.filter(g=>!local.has(g.id)).sort(compare);
  const stop = global.find(g=>g.state==="fail") ?? global.find(g=>g.state==="unknown");
  // Only nine possible routes. A precomputed stop cuts off executable claims;
  // planned demand still shows work before capacity and authority limits.
  function route(first,second) {
    const path = [{id:spec.demandId}, ...spec.prefix];
    let via = spec.firstVia;
    let barrier = null;
    function block(gate, missing = false) {
      if (!barrier && (missing || (gate && gate.state !== "pass"))) {
        barrier = { count:path.length, gate, missing };
      }
    }
    for (const [i, classification] of [first,second].entries()) {
      const decision = spec.decisions[i];
      path.push({id:decision.id,via});
      if (classification === "unknown" && decision.missing === "hold") {
        block(null,true);
        break;
      }
      const arm = classification === "standard" ? decision.arms.standard : decision.arms.exception;
      const hold = classification !== "standard" ? decision.hold : null;
      if (hold?.placement === "before_exception") block(gates.get(hold.gateId));
      path.push(...arm.steps);
      if (hold?.placement === "after_exception") block(gates.get(hold.gateId));
      via = arm.exit;
      if (i === 1) {
        path.push({id:spec.outcomeId,via});
        block(stop);
      }
    }
    check(path.length <= PLAN_LIMITS.stages && unique(path.map(p=>p.id)) &&
      unique(path.slice(1).map(p=>p.via)), "Each path needs distinct nodes and wires and at most 64 stages.");
    return {path,barrier,limit:barrier?.count ?? path.length};
  }
  const paths = new Map();
  for (const first of routes) for (const second of routes) paths.set(first+second,route(first,second));
  let visits = 0;
  for (const c of spec.cases) visits += paths.get(c.first+c.second).path.length;
  check(visits <= PLAN_LIMITS.visits,"This plan exceeds 250,000 stage visits. Reduce the cohort or simplify the paths.");
  return {paths, policy:vector ? vectorPolicy(spec,paths,work.values()) : null};
}

export function validatePlan(spec) { compile(spec); }

/** Only known occupied work enters the labour numerator. Round once for a
 * displayed amount, and independently from the unrounded total for margin. */
function money(spec,pools,completed,known) {
  const units = BigInt(completed);
  let labour = 0n, priced = true;
  for (const p of pools) {
    if ((!known && p.rateCentsPerHour !== 0) || (p.usedSeconds && p.rateCentsPerHour === null)) priced = false;
    labour += BigInt(p.usedSeconds) * BigInt(p.rateCentsPerHour ?? 0);
  }
  const scaled = amount => amount !== null && (known || amount === 0) ? BigInt(amount)*units : null;
  const revenue = scaled(spec.unitPriceCents);
  const variable = scaled(spec.variableCentsPerUnit);
  const fixed = spec.fixedWeeklyCents;
  const margin = revenue !== null && variable !== null && fixed !== null && priced
    ? cents((revenue-variable-BigInt(fixed))*3600n-labour) : null;
  return {revenueCents:revenue?.toString() ?? null, labourCents:priced ? cents(labour) : null, contributionCents:margin};
}

export function simulatePlan(spec) { return execute(spec,false); }

function execute(spec, vector) {
  const {paths,policy} = compile(spec,vector);
  const pools = new Map([...spec.pools].sort(compare).map(p => [p.id,{
    id:p.id, availableSeconds:p.availableSeconds, rateCentsPerHour:p.rateCentsPerHour ?? null,
    usedSeconds:0, demandSeconds:0, state:"pass",
  }]));
  const uncertain = new Set();
  const counts = {completed:0,held:0,rejected:0,deferred:0,capacityUnknown:0};
  const repeats=vector?{retryAttempts:0,retryExhausted:0,retryUnconfirmed:0}:{};
  const trace = vector ? vectorTrace(spec,paths,policy,pools,counts,uncertain,repeats) : spec.cases.map((c,index) => {
    const {path,barrier,limit} = paths.get(c.first+c.second);
    for (const s of path) if (s.poolId) pools.get(s.poolId).demandSeconds += s.seconds;
    const row = {
      id:c.id, first:c.first, second:c.second, basis:spec.basis, ordinal:index+1,
      nodeIds:[], edgeIds:[], attempts:[], disposition:"completed",
      stopNodeId:null, reason:null, gateId:null, reviewer:null,
    };
    for (let i=0; i<limit; i++) {
      const s = path[i];
      row.nodeIds.push(s.id);
      if (s.via) row.edgeIds.push(s.via);
      if (!s.poolId) continue;
      const pool = pools.get(s.poolId);
      const upper = pool.availableSeconds === null ? null : pool.availableSeconds - pool.usedSeconds;
      const possiblePrior = uncertain.has(s.poolId);
      const status = upper !== null && s.seconds > upper ? "deferred" :
        upper === null || possiblePrior ? "capacity_unknown" : "charged";
      row.attempts.push({nodeId:s.id,poolId:s.poolId,requiredSeconds:s.seconds,
        remainingSeconds:possiblePrior ? null : upper,chargedSeconds:status === "charged" ? s.seconds : 0,status});
      if (status === "charged") {
        pool.usedSeconds += s.seconds;
        continue;
      }
      row.disposition = status;
      row.stopNodeId = s.id;
      if (status === "capacity_unknown") {
        row.reason = possiblePrior ? "An earlier unresolved claim could use this pool." : "Capacity is unrecorded.";
        // An unresolved case might consume the remainder of its reachable
        // path, never an unrelated branch or work beyond a definite stop.
        for (let j=i+1;j<limit;j++) {
          const step=path[j];
          if (!step.poolId) continue;
          const downstream=pools.get(step.poolId);
          if (downstream.availableSeconds !== null && downstream.usedSeconds+step.seconds>downstream.availableSeconds) break;
          uncertain.add(step.poolId);
        }
        counts.capacityUnknown++;
      } else {
        row.reason="Insufficient remaining capacity.";
        counts.deferred++;
      }
      return row;
    }
    if (barrier) {
      const gate = barrier.gate;
      row.stopNodeId = row.nodeIds.at(-1);
      row.gateId = gate?.id ?? null;
      row.reviewer = gate?.reviewer ?? null;
      row.disposition = gate?.state === "fail" ? "rejected" : "held";
      row.reason = barrier.missing ? "Classification missing." :
        row.disposition === "rejected" ? "Authority refused." : "Authority not confirmed.";
    }
    counts[row.disposition]++;
    return row;
  });
  const arrived=trace.length;
  if (Object.values(counts).reduce((a,b)=>a+b,0)!==arrived) throw new Error("Arrival conservation failed.");
  const totals=[...pools.values()];
  for (const p of totals) {
    check(p.usedSeconds<=p.demandSeconds && (p.availableSeconds===null || p.usedSeconds<=p.availableSeconds),
      "Capacity conservation failed.");
    p.state=p.demandSeconds===0 ? "pass" : p.availableSeconds===null ? "unknown" :
      p.demandSeconds>p.availableSeconds ? "blocked" : "pass";
  }
  const completedKnown=counts.capacityUnknown===0;
  return {
    engineVersion:spec.engineVersion,currency:spec.currency,
    requested:{units:arrived,pools:totals,status:totals.some(p=>p.state==="blocked")?"blocked":
      totals.some(p=>p.state==="unknown")?"unknown":"pass"},
    feasible:{units:counts.completed,status:counts.deferred||counts.rejected ? "blocked" :
      !completedKnown||counts.held ? "unknown":"pass"},
    ledger:{arrived,...counts,...repeats,billedUnits:counts.completed,completedKnown,
      completedBounds:{min:counts.completed,max:counts.completed+counts.capacityUnknown},pools:totals,
      ...money(spec,totals,counts.completed,completedKnown)},
    trace,
  };
}

/** Validate the extra syntax only on /3. Normalize each vector once, not
 * once per arrival; bounded retries are explicit events, never back-edges. */
function vectorPolicy(spec, paths, steps) {
  const requirements = new Map(), events = new Map();
  const pools = new Map(spec.pools.map(p=>[p.id,p]));
  let retryStep = null;
  for (const s of steps) {
    const extras = s.extraResources === undefined ? [] : s.extraResources;
    check(Array.isArray(extras) && extras.length<=3 &&
      unique([s.poolId,...extras.map(claim=>claim.resourceId)]),
      "A step accepts at most three distinct secondary pools, different from its primary pool.");
    const claims = [{poolId:s.poolId,seconds:s.seconds}];
    for (const e of extras) {
      check(Object.keys(e).length===3 && pools.has(e.resourceId) && amount(e.rateCentsPerHour) &&
        whole(e.activeSeconds,86_400) && e.activeSeconds>0, "Check each extra pool, rate and whole seconds.");
      const rate = pools.get(e.resourceId).rateCentsPerHour;
      check(rate == null || e.rateCentsPerHour === rate, "A conflict in pool rates must leave cost unknown.");
      claims.push({poolId:e.resourceId,seconds:e.activeSeconds});
    }
    requirements.set(s.id,claims);
    const declared = s.retryEvents === undefined ? [] : s.retryEvents;
    check(Array.isArray(declared) && declared.length<=spec.requestedUnits, "Use one retry per selected case.");
    if (!declared.length) continue;
    check(!retryStep, "A single process may accept retry events.");
    retryStep = s.id;
    let previous = 0;
    for (const event of declared) {
      check(Object.keys(event).length===4 && whole(event.ordinal,spec.requestedUnits) && event.ordinal>previous &&
        event.trigger==="verification_failed" && ["pass","fail","unknown"].includes(event.secondOutcome),
        "Name the failed first check and the second outcome once in increasing row order.");
      previous = event.ordinal;
      const row = spec.cases[event.ordinal-1];
      check(row.id===event.caseId && paths.get(row.first+row.second).path.some(n=>n.id===s.id),
        "This retry is not on the selected case and route. Review its ID, arrival and step.");
      events.set(event.ordinal,event);
    }
  }
  let totalSteps=0, totalClaims=0;
  for (const [index,row] of spec.cases.entries()) {
    const {path}=paths.get(row.first+row.second);
    const repeat=events.has(index+1);
    const visits=path.length+Number(repeat);
    check(visits<=PLAN_LIMITS.stages,"The repeated check exceeds 64 stages for a case.");
    totalSteps+=visits;
    for (const step of path) totalClaims+=(requirements.get(step.id)?.length??0)*
      (repeat && step.id===retryStep ? 2 : 1);
    check(totalSteps<=PLAN_LIMITS.visits && totalClaims<=PLAN_LIMITS.visits,
      "The plan exceeds 250,000 stage visits or resource claims including repeats.");
  }
  return {requirements,events,retryStep};
}

/** First test ALL partners against the same pre-debit balances. A known
 * shortfall wins over uncertainty; neither case partially occupies a pool. */
function reserve(requirements,nodeId,pools,uncertain) {
  const claims=requirements.map(({poolId,seconds})=>{
    const p=pools.get(poolId);
    const upper=p.availableSeconds===null?null:p.availableSeconds-p.usedSeconds;
    const status=upper!==null && upper<seconds ? "deferred" :
      upper===null || uncertain.has(poolId) ? "capacity_unknown" : "charged";
    return {nodeId,poolId,requiredSeconds:seconds,remainingSeconds:uncertain.has(poolId)?null:upper,
      chargedSeconds:0,status};
  });
  const blocked=claims.some(c=>c.status==="deferred") ? "deferred" :
    claims.some(c=>c.status==="capacity_unknown") ? "capacity_unknown" : null;
  for (const c of claims) {
    if (blocked) {
      if(c.status!==blocked) c.status="withheld";
    } else {
      c.chargedSeconds=c.requiredSeconds;
      pools.get(c.poolId).usedSeconds+=c.chargedSeconds;
    }
  }
  return {claims,blocked};
}

function vectorTrace(spec, paths, policy, pools, counts, uncertain, repeats) {
  const {events,requirements,retryStep}=policy;
  return spec.cases.map((c,index)=>{
    const {path,limit,barrier}=paths.get(c.first+c.second);
    const event=events.get(index+1);
    const row={id:c.id,first:c.first,second:c.second,basis:spec.basis,ordinal:index+1,
      nodeIds:[],edgeIds:[],attempts:[],visits:[],retryStop:null,disposition:"completed",
      stopNodeId:null,reason:null,gateId:null,reviewer:null};
    // Full planned workload is a separate denominator from occupied time.
    for(const n of path) for(const claim of requirements.get(n.id)??[])
      pools.get(claim.poolId).demandSeconds+=claim.seconds*(event && n.id===retryStep?2:1);
    const stop=(disposition,reason)=>{
      row.disposition=disposition;
      row.reason=reason;
      row.stopNodeId=row.nodeIds.at(-1);
      counts[disposition==="capacity_unknown"?"capacityUnknown":disposition]++;
      return row;
    };
    // Every still-possible joint claim, including the current partners,
    // can affect later arrivals. Stop at a certain block or terminal.
    function taint(start,attempt) {
      // Explore the widest feasible continuation in which this case gets
      // every uncertain resource. Its own earlier/repeated work must still
      // fit each known capacity, even in that optimistic continuation.
      const possible=new Map();
      for(let j=start;j<limit;j++) {
        const n=path[j], needs=requirements.get(n.id);
        if(!needs) continue;
        const repeated=event && n.id===retryStep;
        const first=j===start?attempt:1;
        for(let k=first;k<=(repeated?2:1);k++) {
          if(needs.some(({poolId,seconds})=>{
            const p=pools.get(poolId);
            return p.availableSeconds!==null && p.usedSeconds+(possible.get(poolId)??0)+seconds>p.availableSeconds;
          })) return;
          for(const claim of needs) {
            uncertain.add(claim.poolId);
            possible.set(claim.poolId,(possible.get(claim.poolId)??0)+claim.seconds);
          }
        }
        if(repeated && event.secondOutcome!=="pass") break;
      }
    }
    for(let i=0;i<limit;i++) {
      const step=path[i], needs=requirements.get(step.id);
      row.nodeIds.push(step.id);
      if(step.via) row.edgeIds.push(step.via);
      const retry=event && step.id===retryStep;
      for(let attempt=1;attempt<=(retry?2:1);attempt++) {
        if(attempt===2) repeats.retryAttempts++;
        const visit={nodeId:step.id,edgeId:attempt===1?step.via??null:null,attempt,
          trigger:null,outcome:null,claims:[]};
        row.visits.push(visit);
        if(!needs) continue;
        const {claims,blocked}=reserve(needs,step.id,pools,uncertain);
        visit.claims=claims;
        row.attempts.push(...claims);
        if(blocked) {
          if(blocked==="capacity_unknown") taint(i,attempt);
          return stop(blocked,blocked==="deferred"?"Insufficient remaining capacity.":"A required capacity is unresolved.");
        }
        if(!retry) continue;
        if(attempt===1) {
          visit.trigger=event.trigger;
          visit.outcome="fail";
        } else {
          visit.outcome=event.secondOutcome;
          if(visit.outcome==="fail") {
            row.retryStop="exhausted";
            repeats.retryExhausted++;
            return stop("held","Verification failed twice; no further attempt.");
          }
          if(visit.outcome==="unknown") {
            row.retryStop="unconfirmed";
            repeats.retryUnconfirmed++;
            return stop("held","Second verification not confirmed.");
          }
        }
      }
    }
    if(barrier) {
      row.gateId=barrier.gate?.id??null;
      row.reviewer=barrier.gate?.reviewer??null;
      if(barrier.gate?.state==="fail") return stop("rejected","Authority refused.");
      return stop("held",barrier.missing?"Classification missing.":"Authority not confirmed.");
    }
    counts.completed++;
    return row;
  });
}

export function validateVectorPlan(spec) { compile(spec,true); }
export function simulateVectorPlan(spec) { return execute(spec,true); }
