import { expect, it } from "vitest";
import { sessionTimestamp } from "../../src/shell/sessionTimestamp";

const offset=(ms:number) => ms < Date.parse("2026-03-08T07:00:00Z") || ms >= Date.parse("2026-11-01T06:00:00Z") ? 300 : 240;

it("uses the offset on the entered day and preserves the local date, including fractional hours",()=>{
  expect(sessionTimestamp("2026-07-20","22:30","23:59",offset)?.stamp).toBe("2026-07-20T22:30:00-04:00");
  expect(sessionTimestamp("2026-12-01","09:30","13:05",offset)?.stamp).toBe("2026-12-01T09:30:00-05:00");
  expect(sessionTimestamp("2026-02-28","00:10","01:00",()=>-345)?.stamp).toBe("2026-02-28T00:10:00+05:45");
});

it("no implicit instant for missing clocks, bad dates, invalid local times or an ambiguous fall-back",()=>{
  for (const args of [
    ["2026-11-01","",""], ["2026-11-01","09:30",""], ["2026-02-30","01:15","02:15"],
    ["2026-03-08","02:20","03:00"], ["2026-11-01","01:30","03:00"], ["2026-11-01","00:10","01:50"],
    ["2026-03-08","01:50","03:15"], ["2026-05-03","09:00","08:30"],
  ] as const) expect(sessionTimestamp(args[0],args[1],args[2],offset)).toBeNull();
});
