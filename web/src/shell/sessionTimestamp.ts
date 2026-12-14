/** Only a unique local instant can establish elapsed time. Native Date
 * otherwise fills in nonexistent times or picks one side of a fold. */
export function sessionTimestamp(day:string,start:string,end:string,
  offsetAt:(utc:number)=>number = ms=>new Date(ms).getTimezoneOffset()) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || ![start,end].every(t=>/^([01]\d|2[0-3]):[0-5]\d$/.test(t)) ||
    end<start) return null;
  function resolve(time:string) {
    const iso=day+"T"+time+":00";
    const wall=Date.parse(iso+"Z");
    if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,19)!==iso) return null;
    let offset:number|null=null;
    // Include non-hour zones. A fold yields two matches; a gap yields none.
    for(let minutes=-840;minutes<=840;minutes++){
      if(offsetAt(wall+minutes*60_000)!==minutes) continue;
      if(offset!==null) return null;
      offset=-minutes;
    }
    return offset;
  }
  const minutes=resolve(start);
  if(minutes===null || resolve(end)!==minutes) return null;
  const pad=(n:number)=>String(n).padStart(2,"0");
  const offset=(minutes<0?"-":"+")+pad(Math.floor(Math.abs(minutes)/60))+":"+pad(Math.abs(minutes)%60);
  return {stamp:day+"T"+start+":00"+offset,offset};
}
