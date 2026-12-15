/**
 * Negative control for public metadata, not an importer for private case
 * records or a calendar scheduler. The CanadaBuys data dictionary specifies
 * fixed UTC-05:00 for tenderClosingDate even during daylight savings:
 * https://donnees-data.tpsgc-pwgsc.gc.ca/ba2/ac-cb/achatscanada-canadabuys-dd.xml
 * Only the six fields in the attributed, restricted metadata projection
 * (fixtures/public/canadabuys-notices-v1.json) are admissible here.
 */
const fields = ["notice_ref","amendment_label","published","amended","category","closes"] as const;
const day = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const stamp = new Date(value+"T00:00:00Z");
  return Number.isFinite(stamp.getTime()) && stamp.toISOString().slice(0,10)===value;
};

export function canadaBuysNotice(input: unknown) {
  if (!input || typeof input!=="object" || Array.isArray(input) ||
      Object.keys(input).length!==fields.length ||
      !fields.every(k=>Object.hasOwn(input,k))) return null;
  const row = input as Record<typeof fields[number],unknown>;
  const {notice_ref:ref, amendment_label:label, published, amended, closes, category} = row;
  if (typeof ref!=="string" || !/^[\w-]{1,128}$/.test(ref) ||
      typeof label!=="string" || !/^[A-Za-z0-9]{1,32}$/.test(label) ||
      !day(published) || (amended!==null && !day(amended)) || category!=="*GD" ||
      typeof closes!=="string" || !day(closes.slice(0,10)) ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(closes)) return null;

  const when = new Date(closes+"-05:00");
  // Convert the absolute instant for display, never interpret the CSV as
  // Toronto civil time. Publication and amendment remain date-only labels.
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone:"America/Toronto",calendar:"iso8601",numberingSystem:"latn",
    year:"numeric",month:"2-digit",day:"2-digit",hourCycle:"h23",
    hour:"2-digit",minute:"2-digit",second:"2-digit",
  }).formatToParts(when);
  const p = Object.fromEntries(parts.map(({type,value})=>[type,value]));
  const wall = p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute+":"+p.second;
  const offset = (Date.parse(wall+"Z") - when.getTime())/1000;
  if (offset!==-5*3600 && offset!==-4*3600) return null;
  return {
    utc:when.toISOString().replace(".000Z","Z"),
    ottawa:wall+(offset===-5*3600 ? "-05:00" : "-04:00"),
    secondsEarly:5*3600+offset, label,
    receipt:null, approval:null, price:null, jobs:null,
  };
}
