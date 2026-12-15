// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { listPlanPins, postPlanPin, type PlanRecipe } from "../../src/api/planProbe";
const recipe: PlanRecipe = { version:1,base_rev:3,engine_version:"routed-week/3",target:10,
  axis:{kind:"capacity",node_id:"ap-translator",secondary_index:null},value_seconds:40 };
const before={arrived:10,completed:9,held:0,rejected:0,deferred:1,capacityUnknown:0,retryAttempts:0};
const pin={...recipe,branch_id:"child",receipt:"a".repeat(64),before,after:{...before,completed:10,deferred:0}};
const list={branch_id:"child",base_rev:3,pins:[pin],stale_count:1};
const signal=new AbortController().signal;
afterEach(()=>vi.unstubAllGlobals());
const setup = (value:unknown) => {
  const fetch=vi.fn(async(_url:string,_opts:RequestInit)=>({ok:true,json:async()=>value}));
  vi.stubGlobal("fetch",fetch); return fetch;
};

it("posts one exact scalar recipe and rechecks the stored receipt with no raw graph or extra fields",async()=>{
  const fetch=setup(pin);
  const value={...recipe,graph:"SECRET",axis:{...recipe.axis,issuer:"SECRET"}};
  expect(await postPlanPin("child",value,signal)).toEqual(pin);
  expect(fetch.mock.calls[0][0]).toBe("/api/branches/child/plan-probes");
  expect(fetch.mock.calls[0][1]).toMatchObject({cache:"no-store",redirect:"error",credentials:"same-origin"});
  expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual(recipe);
  await postPlanPin("child",pin,signal,pin.receipt);
  expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toEqual({...recipe,expected_receipt:pin.receipt});
  await expect(postPlanPin("child",pin,signal,"b".repeat(64))).rejects.toThrow();
});

it("refuses legacy versions, malformed recipes, changed targets, unknown or inconsistent summaries",async()=>{
  for (const patch of [{base_rev:4},{target:9},{receipt:"Z".repeat(64)},{branch_id:"other"},
    {axis:{...recipe.axis,secondary_index:0}},{before:{...before,completed:8}},
    {before:{...before,capacityUnknown:1,deferred:0}},{engine_version:"routed-week/1"}]) {
    setup({...pin,...patch});
    await expect(postPlanPin("child",recipe,signal)).rejects.toThrow();
  }
  const fetch=setup(pin);
  await expect(postPlanPin("child",{...recipe,version:2} as unknown as PlanRecipe,signal)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
});

it("prevents displaying stale and wrong-revision recipes, including hidden unverified roots",async()=>{
  const fetch=setup(list);
  expect(await listPlanPins("child",3,signal)).toEqual(list);
  expect(fetch.mock.calls[0][0]).toBe("/api/branches/child/plan-probes?base_rev=3");
  setup({...list,pins:[{...pin,base_rev:4}]});
  await expect(listPlanPins("child",3,signal)).rejects.toThrow();
  const cancelled=new AbortController();cancelled.abort();
  await expect(listPlanPins("child",3,cancelled.signal)).rejects.toThrow();
});
