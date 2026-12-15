import { describe, expect, it } from "vitest";
import sample from "../../../fixtures/public/canadabuys-notices-v1.json";
import { canadaBuysNotice } from "../../src/domain/noticeClock";

describe("CanadaBuys public metadata is not a quote log",()=>{
  it("maps only the documented fixed UTC-05 closing field even during daylight savings",()=>{
    expect(sample.licence.id).toBe("ca-ogl-lgo");
    expect(sample.rows).toHaveLength(8);
    const results=sample.rows.map(({fields,expected})=>{
      const r=canadaBuysNotice(fields);
      expect(r).toMatchObject({utc:expected.closing_utc,ottawa:expected.ottawa_civil,
        secondsEarly:expected.seconds_early_if_read_as_Toronto,label:fields.amendment_label,
        receipt:null,approval:null,price:null,jobs:null});
      return r;
    });
    expect(results.filter(x=>x?.secondsEarly===3600)).toHaveLength(2);
    expect(sample.rows.filter(({fields})=>fields.amended && fields.amendment_label==="000")).toHaveLength(3);
  });
  it("refuses guesswork about other fields, offset-bearing or impossible dates, or mixed free text",()=>{
    const f=sample.rows[0].fields;
    for(const closes of ["2027-02-29T11:00:00","2027-01-01T24:00:00","2027-01-01","2027-01-01T11:00:00Z",""]) {
      expect(canadaBuysNotice({...f,closes})).toBeNull();
    }
    expect(canadaBuysNotice({...f,description:"third-party note"})).toBeNull();
    expect(canadaBuysNotice({...f,published:"2026-02-29"})).toBeNull();
    expect(canadaBuysNotice({...f,amendment_label:0})).toBeNull();
  });
});
