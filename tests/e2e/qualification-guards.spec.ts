import { expect, test } from "@playwright/test";
import { transferSetup } from "./transferSetup";

test("a reported transfer depends on the current local source; withdrawal removes credit, not history",async({page})=>{
  const {blueprintId,transferId,firstDayId,assessmentId,sourceId,assessorRef}=await transferSetup(page);
  const bp="/api/blueprints/"+blueprintId;
  const attest=()=>page.request.post("/api/field/transfers/"+transferId+"/attestation",{data:{
    assessment_id:assessmentId,first_day_id:firstDayId,assessor_ref:assessorRef,
    unseen:true,blind_to_method:true,independent:true,real_evidence:true,
  }});
  const first=await attest();
  expect(first.ok(),first.ok()?"":await first.text()).toBe(true);
  expect(await first.json()).toMatchObject({status:"passed",attested:true,passed:true});
  const revoke=await page.request.post(bp+"/withdrawals",{data:{
    subject_kind:"source",subject_id:sourceId,reason:"Test-only removal",actor:"Exercise owner",
  }});
  expect(revoke.status()).toBe(201);
  const field=await (await page.request.get(bp+"/field")).json();
  expect(field.transfers.find((t:{id:string})=>t.id===transferId)).toMatchObject({
    result:"passed",qualification:{status:"unqualified",assessed:false,passed:false},
  });
  expect((await attest()).status()).toBe(409);
});

test("a scope change after the bike prediction cannot release the answer or a stale witness",async({page})=>{
  const start=await page.request.post("/api/ap-practice",{data:{prediction:"supplier",
    requestKey:crypto.randomUUID().replaceAll("-","")}});
  const ap=await start.json(),bp="/api/blueprints/"+ap.blueprintId;
  const review=await page.request.post(bp+"/ap-practice",{data:{decisionId:ap.decisionId,revision:{
    cause:"extraction",authority:"reviewer",check:"compare_fields",flip:"footer_absent",
  }}});
  expect(review.ok()).toBe(true);
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.getByRole("button",{name:"Open a project"}).click();
  await page.locator("#open-project-"+ap.blueprintId).click();
  await page.locator("#ap-open-bike").click();
  await page.locator("#bike-prediction-technician").press("Space");
  await page.locator("#bike-predict").press("Enter");
  await expect(page.locator("#bike-reveal")).toContainText("0 inspector seconds left");
  const session=await (await page.request.get(bp+"/bike-practice")).json();
  expect(session.stage).toBe("reveal");
  const source=await page.request.post(bp+"/sources",{data:{
    title:"Synthetic scope change",text:"Local fixture",share_scope:"private",
  }});
  expect(source.ok()).toBe(true);
  const result=page.waitForResponse(r=>r.url().endsWith("/bike-practice") && r.request().method()==="POST");
  const choices=["cause-inspector","check-reservation_log","intervention-inspector_30","authority-inspector","flip-inspector_available"];
  for(const [i,id] of choices.entries()){
    await page.locator("#bike-"+id).press("Space");
    await page.locator(i===4?"#bike-submit":"#bike-next").press("Enter");
  }
  const stale=await result;
  expect(stale.status()).toBe(409);
  expect(await stale.text()).not.toMatch(/graphFingerprint|next_check|relations/);
  await expect(page.locator("#bike-error")).toBeVisible();
  await expect(page.locator("#bike-review,#bike-witness,#bike-reveal")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#bike-review,#bike-witness")).toHaveCount(0);
  expect((await page.request.get(bp+"/bike-practice")).status()).toBe(409);
});
