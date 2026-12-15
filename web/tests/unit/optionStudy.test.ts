import { describe,it,expect } from "vitest";
import { studyCapacity, sameStress } from "../../src/domain/optionStudy";

describe("stress_rounding_is_part_of_the_recipe",()=>{
  it.each([[0,0,0],[1,1,0],[19,19,18],[20,19,19],[1140,1083,1083],[1141,1084,1083]])(
    "checks both versions at %d s", (available,legacy,next)=>{
      const old=studyCapacity(available,500,"remove_floor_v1");
      const current=studyCapacity(available,500);
      expect(old).toEqual({recipe:"remove_floor_v1",available,cutBps:500,realized:legacy,changed:legacy!==available});
      expect(current).toEqual({recipe:"retained_floor_v1",available,cutBps:500,realized:next,changed:next!==available});
      expect(sameStress(old,current)).toBe(false);
      expect(sameStress(current,{...current})).toBe(true);
      expect(sameStress(current,{...current,realized:next+1})).toBe(false);
      if(available===1141) expect([old.realized>=1084,current.realized>=1084]).toEqual([true,false]);
    });
  it("agrees with legacy 5% calculations at every residue and domain endpoint",()=>{
    // At 5% all residues recur every 20 seconds. Products remain below 10^13,
    // and noninteger results are at least .05 from the next integer.
    for(const base of [0,20,1120,999_999_980]) for(let n=base;n<=base+20;n++){
      expect(studyCapacity(n,500,"remove_floor_v1").realized).toBe(n-Math.floor(n/20));
      expect(studyCapacity(n,500,"retained_floor_v1").realized).toBe(Math.floor(n*95/100));
    }
  });
  it("refuses missing, unbounded and malformed input instead of rounding or clamping",()=>{
    for(const n of [-1,0.1,1_000_000_001,NaN,Infinity]) expect(()=>studyCapacity(n,50)).toThrow();
    for(const n of [-1,0.1,10001,NaN,Infinity]) expect(()=>studyCapacity(1,n)).toThrow();
    expect(()=>studyCapacity(1,0,"unrecognized" as never)).toThrow();
    expect(studyCapacity(1_000_000_000,10000).realized).toBe(0);
    expect(studyCapacity(1141,0).changed).toBe(false);
    expect(sameStress(studyCapacity(20,500),studyCapacity(21,900))).toBe(false);
  });
});
