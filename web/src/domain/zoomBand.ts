export type ZoomBand = "overview" | "middle" | "detail";

/** Ignore invalid observations. The board owns focus and when to commit
 * a band change; scale never implies that a pan was programmatic. */
export function nextBand(previous:ZoomBand,zoom:number):ZoomBand;
export function nextBand(previous:ZoomBand|null,zoom:number):ZoomBand|null;
export function nextBand(previous:ZoomBand|null,zoom:number):ZoomBand|null {
  if(!Number.isFinite(zoom)||zoom<=0) return previous;
  if(previous===null) return zoom<0.56?"overview":zoom<0.84?"middle":"detail";
  if(previous==="overview" && zoom<0.60) return "overview";
  if(previous==="detail" && zoom>=0.80) return "detail";
  // For large jumps, pass through the middle band in the same observation.
  return zoom<0.52?"overview":zoom>=0.88?"detail":"middle";
}
