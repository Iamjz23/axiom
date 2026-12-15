/** The old rule floors removed seconds; the study floors retained seconds.
 * Integer products stay below 10^13. Never replace a pin's recorded recipe. */
export type StressRecipe="retained_floor_v1" | "remove_floor_v1";
export type CapacityStress={
  recipe:StressRecipe; available:number; cutBps:number; realized:number; changed:boolean;
};
export function studyCapacity(available:number,cutBps:number,recipe:StressRecipe="retained_floor_v1"):CapacityStress {
  if(!Number.isSafeInteger(available)||available<0||available>1_000_000_000||
     !Number.isSafeInteger(cutBps)||cutBps<0||cutBps>10000||
     (recipe!=="retained_floor_v1" && recipe!=="remove_floor_v1"))
    throw new RangeError("Expected whole capacity seconds, a bounded cut and a known recipe.");
  const realized=recipe==="retained_floor_v1"
    ? Math.floor(available*(10000-cutBps)/10000)
    : available-Math.floor(available*cutBps/10000);
  return {recipe,available,cutBps,realized,changed:realized!==available};
}
export function sameStress(a:CapacityStress,b:CapacityStress):boolean {
  if(a.recipe!==b.recipe||a.available!==b.available||a.cutBps!==b.cutBps) return false;
  const actual=studyCapacity(a.available,a.cutBps,a.recipe);
  return [a,b].every(x=>x.realized===actual.realized && x.changed===actual.changed);
}
