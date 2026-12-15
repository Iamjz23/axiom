import { expect, test, type Page } from "@playwright/test";
import { transferSetup } from "./transferSetup";

test.use({timezoneId:"America/Toronto",reducedMotion:"reduce"});
const conditions=["unseen","blind_to_method","independent","real_evidence"] as const;

async function open(page:Page){
  const setup=await transferSetup(page);
  await page.locator("#open-field-records").click();
  await page.locator("#field-recorder").fill("scribe-831");
  await page.locator("#field-tab-sessions").click();
  await expect(page.locator("#transfer-attest-record")).toBeVisible();
  return setup;
}
for(const report of ["yes","unknown"] as const){
  test("Transfer declaration stays separate from practice and the raw grade: "+report, async({page})=>{
    const {assessorRef,transferId,assessmentId,firstDayId}=await open(page);
    const form=page.locator("#transfer-attestation");
    const messages:string[]=[];
    page.on("request",req=>{if(req.method()!=="GET") messages.push(new URL(req.url()).pathname);});
    await expect(form.locator("#transfer-assessor-ref")).toHaveCount(0);
    await form.locator("#transfer-attest-record").selectOption("1");
    await expect(form).toContainText("2025-05-09");
    await expect(form).not.toContainText(/grader-819|reader-418|test-return/);
    await expect(form.locator("#transfer-assessor-ref")).toHaveAttribute("type","password");
    await form.locator("#transfer-assessor-ref").fill(assessorRef);
    const submit=form.locator("#transfer-attest-submit");
    for(const c of conditions) {
      const input=form.locator("#transfer-"+c);
      await expect(input).toHaveValue("");
      await expect(submit).toBeDisabled();
      await input.selectOption(c==="blind_to_method"?report:"yes");
    }
    expect(messages).toEqual([]);
    const response=page.waitForResponse(r=>r.url().endsWith("/attestation"));
    await submit.press("Enter");
    const result=await response;
    expect(result.ok(),await result.text()).toBeTruthy();
    expect(result.request().postDataJSON()).toEqual({assessment_id:assessmentId,first_day_id:firstDayId,
      assessor_ref:assessorRef,blind_to_method:report==="yes"?true:null,independent:true,unseen:true,real_evidence:true});
    const status=report==="yes"?"passed":"unqualified";
    expect(await result.json()).toMatchObject({status,attested:true,passed:report==="yes"});
    expect(await result.text()).not.toContain(assessorRef);
    await expect(page.locator("#field-notice")).toContainText("Reported conditions");
    await expect(form).toHaveCount(0);
    await page.locator("#field-tab-counts").click();
    const row=page.locator('[data-transfer="1"]');
    await expect(row).toHaveAttribute("data-qualification",status);
    await expect(row).toContainText("Raw result: passed");
    await expect(page.locator("#field-records")).not.toContainText(assessorRef);
    await page.locator("#field-tab-sessions").click();
    await expect(form).toHaveCount(0);
    expect(messages).toEqual(["/api/field/transfers/"+transferId+"/attestation"]);
  });
}

test("A local timestamp needs confirmation of the actual date, offset, and clocks; DST folds and gaps stay unknown",async({page})=>{
  const {enrolmentId,blueprintId}=await open(page);
  await page.locator("#fd-person").selectOption(enrolmentId);
  await page.locator("#fd-case").fill("new-first");
  await page.locator("#fd-started").fill("2026-03-08");
  await page.locator("#fd-clock-start").fill("02:15");
  await page.locator("#fd-clock-end").fill("03:30");
  await expect(page.locator("#fd-zone-problem")).toContainText("missing");
  await expect(page.locator("#fd-confirm-zone")).toHaveCount(0);
  await page.locator("#fd-started").fill("2026-11-01");
  await page.locator("#fd-clock-start").fill("01:15");
  await expect(page.locator("#fd-zone-problem")).toContainText("repeated");
  await expect(page.locator("#fd-confirm-zone")).toHaveCount(0);
  await page.locator("#fd-started").fill("2026-07-18");
  const confirm=page.locator("#fd-confirm-zone");
  await expect(confirm).not.toBeChecked();
  await expect(page.locator("#first-day-form")).toContainText("UTC-04:00");
  await confirm.check();
  await page.locator("#fd-started").fill("2026-12-02");
  await expect(confirm).not.toBeChecked();
  await expect(page.locator("#first-day-form")).toContainText("UTC-05:00");
  await page.locator("#fd-started").fill("2026-01-02");
  await page.locator("#fd-omissions").fill("Synthetic timing test");
  await confirm.check();
  const firstSaved=page.waitForResponse(res=>res.url().endsWith("/field/first-day") && res.request().method()==="POST");
  await page.locator("#fd-submit").click();
  const first=await firstSaved;
  expect(first.ok(),await first.text()).toBeTruthy();
  expect(first.request().postDataJSON().started_at).toBe("2026-01-02T01:15:00-05:00");
  await expect(page.locator("#field-notice")).toContainText("First-day session recorded");
  await page.locator("#tr-person").selectOption(enrolmentId);
  await page.locator("#tr-first").selectOption((await first.json()).id);
  await page.locator("#tr-case").fill("later-return");
  await page.locator("#tr-at").fill("2026-07-03");
  await page.locator("#tr-clock-start").fill("23:01");
  await page.locator("#tr-clock-end").fill("23:45");
  await expect(page.locator("#transfer-form")).toContainText("UTC-04:00");
  await page.locator("#tr-confirm-zone").check();
  await page.locator("#tr-clock-end").fill("23:40");
  await expect(page.locator("#tr-confirm-zone")).not.toBeChecked();
  await page.locator("#tr-confirm-zone").check();
  for (const key of ["surface","resource","authority","reasoning"]) await page.locator("#tr-"+key).fill("Test-only "+key);
  await page.locator("#tr-latency").fill("14");
  const returned=page.waitForResponse(res=>res.url().endsWith("/field/transfers") && res.request().method()==="POST");
  await page.locator("#tr-submit").click();
  const actual=await returned;
  expect(actual.ok(),await actual.text()).toBeTruthy();
  expect(actual.request().postDataJSON().attempted_at).toBe("2026-07-03T23:01:00-04:00");
  const refreshed=await (await page.request.get("/api/blueprints/"+blueprintId+"/field")).json();
  expect(refreshed.first_day).toContainEqual(expect.objectContaining({started_at:"2026-01-02T01:15:00-05:00"}));
  expect(refreshed.transfers).toContainEqual(expect.objectContaining({attempted_at:"2026-07-03T23:01:00-04:00"}));
});
