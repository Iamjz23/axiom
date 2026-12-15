import { test, expect } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import type { GraphPayload } from "../../web/src/domain/snapshot";
import { archive, canary, data, offline, openPlan, run, saveHypothesis, verifyDisplay } from "./advancedWalk";

async function fixture(name:string):Promise<GraphPayload>{
  return JSON.parse(await readFile("fixtures/studio/"+name+".graph.json","utf8"));
}

test("Matched two-decision hypothesis: nine still complete but two positions change, on screen and offline", async ({page,browser})=>{
  const g=await fixture("ap-plan");
  data(g,"ap-approval").gates![0].state="pass";
  data(g,"ap-clerk").availableSeconds=1300;
  const parent=await openPlan(page,g);
  await page.locator("#plan-capacity").fill("120");
  await page.locator(".plan-assumptions summary").click();
  await page.locator("#plan-filing").fill("100");
  // Seven filings occupy 700 seconds. After intake #9, only 60 remain:
  // not enough to file #9; still enough to receive and sign #10.
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  const current=await saveHypothesis(page,parent);
  await page.locator("#plan-compare").click();
  const diff=page.locator("#plan-difference");
  await expect(diff).toHaveAttribute("data-comparison","matched");
  await expect(diff).toContainText(/9\s*→\s*9 completed/);
  await expect(diff).toContainText("2 cases changed");
  await expect(page.locator("#plan-diff-inspect-9")).toContainText(/completed.*deferred/i);
  await expect(page.locator("#plan-diff-inspect-10")).toContainText(/deferred.*completed/i);
  await page.locator("#plan-diff-close").click();
  const artifact=await archive(page,current,"matched",true);
  for(const token of ["9 / 0","1 gained (#10)","1 lost (#9)","Case #9","1 deferred"])
    expect(artifact.card).toContain(token);
  await offline(browser,artifact,current,parent,async (p,packet)=>{
    const before=run(packet.before!).trace, now=run(packet.current).trace;
    expect(before.slice(8).map(t=>t.disposition)).toEqual(["completed","deferred"]);
    expect(now.slice(8).map(t=>t.disposition)).toEqual(["deferred","completed"]);
    await expect(p.locator("#delta-completed")).toContainText("0");
    await p.locator("#case-ordinal").fill("9");
    await expect(p.locator("#case-disposition")).toContainText(/deferred/i);
    await p.locator("#case-ordinal").fill("10");
    await expect(p.locator("#case-disposition")).toContainText(/completed/i);
  });
});

test("Same margins and total, different pairings: no before model or implied delta in any file",async({page,browser})=>{
  const g=await fixture("ap-plan");
  const approval=data(g,"ap-approval");
  approval.gates![0].state="pass";
  approval.gates![0].reviewer=canary+"-authority";
  data(g,"ap-demand").detail=canary+"-private";
  const parent=await openPlan(page,g);
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await page.locator("#plan-case").fill("10");
  await expect(page.locator("#plan-inspection")).toContainText(/deferred/i);
  await page.locator("#plan-overlap").selectOption("0");
  const current=await saveHypothesis(page,parent);
  await expect(page.locator("#plan-summary")).toContainText("9 of 10 completed");
  await page.locator("#plan-compare").click();
  await expect(page.locator("#plan-difference")).toHaveAttribute("data-comparison","unpaired");
  await page.locator("#plan-diff-close").click();
  const artifact=await archive(page,current,"unpaired");
  expect(artifact.card).toContain("No before map");
  expect(artifact.card).not.toMatch(/Before:|Same ordered cases|\d+ gained|\d+ lost/);
  await offline(browser,artifact,current,null,async(p,packet)=>{
    expect(packet.before).toBeNull();
    await expect(p.locator("#comparison")).toContainText("No comparable parent");
    await expect(p.locator("#before, #changed-count, #delta-completed")).toHaveCount(0);
    await p.locator("#case-ordinal").fill("8");
    await expect(p.locator("#case-disposition")).toHaveText("deferred");
    await p.locator("#case-ordinal").fill("10");
    await expect(p.locator("#case-disposition")).toHaveText("completed");
    const signer=packet.current.pools.find(pl=>pl.rateCentsPerHour===4200)!;
    const edit=p.locator("#capacity-"+signer.id+"-exact");
    await edit.fill("120");
    await edit.press("Enter");
    await expect(p.locator("#served")).toHaveText("10 / 10");
    await expect(p.locator("#before, #changed-count, #delta-completed")).toHaveCount(0);
    await expect(p.locator("#comparison")).toHaveAttribute("data-comparison","unpaired");
  });
});

test("Matched joint work: the same named retry projects, replays, and stays frozen across an offline capacity change",async({page,browser})=>{
  const g=await fixture("ap-joint");
  data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"fail"}];
  const parent=await openPlan(page,g);
  await expect(page.locator("#plan-summary")).toContainText("8 of 10 completed");
  await page.locator("#plan-capacity").fill("180");
  await page.locator("#joint-capacity").fill("60");
  const current=await saveHypothesis(page,parent);
  await page.locator("#plan-compare").click();
  await expect(page.locator("#plan-difference")).toHaveAttribute("data-comparison","matched");
  await page.locator("#plan-diff-close").click();
  const artifact=await archive(page,current,"matched",true);
  for(const token of ["9 / 1","Before: 8 / 0","Retry exhausted","Attempt 2","280 s","1,940 s","2,100 s","1 exhausted"])
    expect(artifact.card).toContain(token);
  expect(artifact.html).not.toContain("se-1");
  await offline(browser,artifact,current,parent,async(p,packet)=>{
    const s=structuredClone(packet.current);
    if(s.engineVersion!=="routed-week/3") throw Error("Wrong offline engine");
    const sign=s.decisions[1].arms.exception.steps[0];
    expect(sign.retryEvents).toEqual([{ordinal:8,caseId:"c8",trigger:"verification_failed",secondOutcome:"fail"}]);
    const pool=s.pools.find(x=>x.id===sign.extraResources![0].resourceId)!;
    expect(pool.availableSeconds).toBe(60);
    await p.locator("#case-ordinal").fill("8");
    await expect(p.locator("#case-disposition")).toContainText(/held/i);
    const input=p.locator("#capacity-"+pool.id+"-exact");
    await input.fill("39");
    await input.press("Enter");
    pool.availableSeconds=39;
    await verifyDisplay(p,s);
    await expect(p.locator("#before")).toHaveText("8 / 10");
    await expect(p.locator("#saved")).toHaveText("9 / 10");
    await p.locator("#case-ordinal").fill("8");
    await expect(p.locator("#case-disposition")).toContainText(/deferred/i);
    const attempts=p.locator("#case-debits [data-attempt='2']");
    await expect(attempts).toHaveCount(2);
    const shortage=p.locator("#case-debits [data-attempt='2'][data-status='deferred']");
    await expect(shortage).toHaveAttribute("data-pool",pool.id);
    await expect(shortage).toHaveAttribute("data-required","20");
    await expect(shortage).toHaveAttribute("data-remaining","19");
    await expect(shortage).toHaveAttribute("data-charged","0");
    await expect(p.locator("#case-debits [data-attempt='2'][data-status='withheld']")).toHaveAttribute("data-charged","0");
    await p.locator("#reset").click();
    await verifyDisplay(p,packet.current);
    // A well-formed altered packet must not retain the authorization of the original.
    const tampered=artifact.html.replace('"secondOutcome":"fail"','"secondOutcome":"pass"');
    expect(tampered!==artifact.html).toBe(true);
    const path=test.info().outputPath("changed-event.html");
    await writeFile(path,tampered);
    await p.goto(pathToFileURL(path).href);
    await expect(p.getByRole("alert")).toContainText("could not be verified");
    await expect(p.locator("#served")).toHaveCount(0);
  });
});

test("Unpaired observed-order bike service: private resource + retry aliases, reserved IDs and signed contribution survive one approved snapshot",async({page,browser})=>{
  const g=await fixture("bike-joint"), secret=canary+"-source";
  const first=canary+"-case", secondary=canary+"-pool";
  for(const {data:d} of g.nodes) {
    d.detail=canary+"</script>";
    for(const gate of d.gates??[]) gate.reviewer=canary+"-reviewer";
    if(d.observedCases) {
      d.observedCases[0].id=first;
      d.observedCases[1].id="__proto__";
      d.observedCases[2].id="constructor";
      d.observedCases[3].id="c1"; // must not collide with the public alias for the first order
      for(const row of d.observedCases) row.source=secret;
    }
  }
  data(g,"bike-orders").unitPriceCents=0;
  data(g,"bike-inspector").resourceId=secondary;
  data(g,"bike-safety").extraResources![0].resourceId=secondary;
  data(g,"bike-safety").retryEvents![0].caseId=first;
  const current=await openPlan(page,g);
  const artifact=await archive(page,current,"unpaired");
  for(const token of ["Ordered","5 / 0","Case #4","330 s","1 deferred","Retries: 1"]) expect(artifact.card).toContain(token);
  await offline(browser,artifact,current,null,async(p,packet)=>{
    const s=packet.current;
    if(s.engineVersion!=="routed-week/3") throw Error("Wrong offline engine");
    expect(s.cases.map(c=>c.id)).toEqual(["c1","c2","c3","c4","c5","c6"]);
    expect(JSON.stringify(packet)).not.toMatch(/__proto__|constructor|bike-inspector|bike-orders|bike-diagnosis/);
    const step=s.decisions[1].arms.exception.steps[0];
    expect(step.retryEvents![0].caseId).toBe("c1");
    expect(step.extraResources![0].resourceId).toMatch(/^p\d+$/);
    await expect(p.locator("#contribution")).toHaveText("-CAD 21.65");
    await p.locator("#case-ordinal").fill("4");
    await expect(p.locator("#case-disposition")).toContainText(/deferred/i);
  });
});

for(const mode of ["authority","capacity"] as const) test("An unknown "+mode+" never turns into a zero or an approval in the released files",async({page,browser})=>{
  const g=await fixture(mode==="authority"?"ap-plan":"ap-joint");
  if(mode==="capacity") data(g,"ap-translator").availableSeconds=null;
  const current=await openPlan(page,g);
  const artifact=await archive(page,current,"unpaired");
  expect(artifact.card).toContain(mode==="authority"?"2 held":"2 unresolved");
  await offline(browser,artifact,current,null,async p=>{
    await expect(p.locator("#served")).toHaveText(mode==="authority"?"8 / 10":"8-10 / 10");
    await expect(p.locator("#revenue")).toHaveText("Unknown");
    await expect(p.locator("#contribution")).toHaveText("Unknown");
  });
});

test("A 9,999-case approved simulator preserves the last cent above the safe Number range",async({page,browser})=>{
  const g=await fixture("ap-joint");
  Object.assign(data(g,"ap-demand"),{requestedUnits:9999,unitPriceCents:999999999999});
  for(const id of ["ap-split","ap-approval"]) data(g,id).standardCases=9997;
  data(g,"ap-approval").jointCounts={ss:9996,se:1,es:1,ee:1};
  data(g,"ap-clerk").availableSeconds=749895;
  data(g,"ap-reviewer").availableSeconds=600480;
  data(g,"ap-translator").availableSeconds=40;
  const current=await openPlan(page,g);
  const artifact=await archive(page,current,"unpaired");
  expect(artifact.card).toContain("9,999");
  await offline(browser,artifact,current,null,async p=>{
    await expect(p.locator("#revenue")).toHaveText("CAD 99,989,999,999,900.01");
    await expect(p.locator("#contribution")).toHaveText("CAD 99,989,999,988,977.12");
  });
});
