import { describe, expect, it, afterEach, vi } from "vitest";
import standard from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import { api, type Branch } from "../../src/api/client";
import { prepareWalk, releaseWalk } from "../../src/api/export";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { planSettings, vectorSettings } from "../../src/domain/planUpgrade";
import { useBlueprint } from "../../src/state/blueprint";

const get=useBlueprint.getState, initial=get();
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();useBlueprint.setState(initial);localStorage.clear();});

describe("snapshot format negotiation",()=>{
  it("negotiates v2 for the same authorized generation and consumes it just once",async()=>{
    const mock=vi.fn();
    vi.stubGlobal("fetch",mock);
    const data={base_rev:2,format:"bundle",token:"token",generation_id:"g",
      expires_at:new Date(Date.now()+60_000).toISOString(),snapshot:{version:2,current:{graph:joint,meta:null},
        before:null,comparison:"unpaired",synthetic:true}};
    mock.mockResolvedValueOnce(Response.json(data)).mockResolvedValueOnce(Response.json({
      base_rev:2,format:"bundle",released:true,
    }));
    const ticket=await prepareWalk("abcdef",2,"bundle",2);
    await releaseWalk("abcdef",2,"bundle",ticket);
    await expect(releaseWalk("abcdef",2,"bundle",ticket)).rejects.toThrow();
    const prepare={base_rev:2,format:"bundle",snapshot_version:2};
    expect(mock.mock.calls.map(([,init])=>JSON.parse(init.body))).toEqual([
      prepare,{...prepare,token:"token",generation_id:"g"},
    ]);
    mock.mockResolvedValueOnce(Response.json(data));
    await expect(prepareWalk("abcdef",2,"bundle")).rejects.toThrow();
  });
});

describe("saved same-version hypothesis",()=>{
  it.each([3,4] as const)("never mutates or upgrades a v%i parent and retries a lost acknowledgment exactly",async version=>{
    const original=(version===3?standard:joint), graph=structuredClone(original) as GraphPayload;
    const board=fromBoardPayload(graph),{nodes,edges}=board;
    const settings=version===3?planSettings(nodes,edges,10,3)!:vectorSettings(nodes,edges,10,4)!;
    const proposal={branchId:"p",baseRev:2,name:"Partner change",settings:{...settings,signerCapacity:180}};
    useBlueprint.setState({...initial,...board,blueprintId:"b",branchId:"p",rev:2,saveState:"saved",graphVersion:version});
    vi.spyOn(api,"saveBranch");
    vi.spyOn(api,"forkBranch").mockRejectedValueOnce(new Error("Lost reply")).mockImplementation(async(id,body):Promise<Branch>=>({
      id:body.child_id,name:body.name,blueprint_id:"b",parent_id:id,parent_rev:body.base_rev,rev:0,graph:body.graph!,
    }));
    vi.spyOn(api,"readStudio").mockResolvedValue({meta:null,ground_truth_branch_id:null});
    vi.spyOn(api,"listBlueprints").mockResolvedValue({items:[]});
    vi.spyOn(api,"listLogs").mockResolvedValue({items:[]});
    vi.spyOn(api,"listDrills").mockResolvedValue({items:[]});
    expect(await get().forkPlan({...proposal,baseRev:1})).toBeNull();
    expect(await get().forkPlan({...proposal,branchId:"other"})).toBeNull();
    const wrong=version===3?vectorSettings(nodes,edges,10,3)!:{...planSettings(fromBoardPayload(standard as GraphPayload).nodes,edges,10,3)!};
    expect(await get().forkPlan({...proposal,settings:wrong})).toBeNull();
    useBlueprint.setState({saveState:"unsaved"});
    expect(await get().forkPlan(proposal)).toBeNull();
    useBlueprint.setState({saveState:"saved"});
    expect(api.forkBranch).not.toHaveBeenCalled();
    expect(await get().forkPlan(proposal)).toBeTruthy();
    const calls=vi.mocked(api.forkBranch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0][1]).not.toHaveProperty("upgrade");
    expect(calls[0][1]).toMatchObject({base_rev:2,graph:{schema_version:version}});
    expect(get().nodes.find(n=>n.id==="ap-signer")?.data.availableSeconds).toBe(180);
    expect(graph).toEqual(original);
    expect(get().parentId).toBe("p");
    expect(api.saveBranch).not.toHaveBeenCalled();
  });
});
