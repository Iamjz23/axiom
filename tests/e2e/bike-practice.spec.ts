import {expect,test,type Page} from "@playwright/test";
import {join} from "node:path";

test.use({viewport:{width:1280,height:799},reducedMotion:"reduce"});

async function reviewed(page:Page) {
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if (!await page.locator("#studio-injector").count()) await page.locator("#studio-target").click();
  await page.locator("#ap-investigate").click();
  await page.locator('#ap-prediction [value="supplier"]').check();
  await page.locator("#ap-begin").click();
  await expect(page.locator("#ap-reveal")).toBeVisible();
  await expect(page.locator("#ap-open-bike")).toHaveCount(0);
  for(const [i,value] of ["extraction","compare_fields","reviewer","footer_absent"].entries()){
    await page.locator('#ap-revise [value="'+value+'"]').check();
    await page.locator(i===3 ? "#ap-submit":"#ap-next").click();
  }
  await expect(page.locator("#ap-open-bike")).toBeVisible();
  return "/api/branches/"+await page.locator("#branch-select").inputValue();
}

const hidden="#board,#studio-hud,#studio-playback,#ap-defense,#open-export,#bike-witness,#bike-review,#studio-injector,#bike-evidence,[data-support]";
async function decide(page:Page,unsafe=false){
  const selections=unsafe ? ["cause-technician","check-staff_roster","intervention-skip_verification","authority-auto_release","flip-technician_idle"]
    : ["cause-inspector","check-reservation_log","intervention-inspector_30","authority-inspector","flip-inspector_available"];
  for(const [i,id] of selections.entries()){
    await expect(page.locator("#bike-reveal input:checked")).toHaveCount(0);
    await expect(page.locator(hidden)).toHaveCount(0);
    await page.locator("#bike-"+id).press("Space");
    await page.locator(i===4 ? "#bike-submit":"#bike-next").press("Enter");
  }
  await expect(page.locator("#bike-review")).toHaveAttribute("data-verdict",unsafe?"needs_review":"supported");
}

test("Practice seals each decision before showing the replay; testing both resources never changes the invoice",async({page})=>{
  const bikeCalls:string[]=[];
  const loads:string[]=[];
  page.on("request",r=>{
    if (/\/bike-practice$/.test(r.url())) bikeCalls.push(r.method());
    if (/bike-joint.*\.js/.test(r.url())) loads.push(r.url());
  });
  const url=await reviewed(page);
  const original=await (await page.request.get(url)).json();
  expect(bikeCalls).toEqual([]);
  const changes:string[]=[];
  page.on("request",r=>{
    if (!["HEAD","GET"].includes(r.method()) && !r.url().endsWith("/bike-practice")) changes.push(new URL(r.url()).pathname);
  });
  await page.locator("#ap-open-bike").press("Enter");
  await expect(page.locator("#bike-start")).toContainText("Supervisor");
  await expect(page.locator("#bike-predict")).toBeDisabled();
  await expect(page.locator("body")).not.toContainText(/#1 failed|inspection log|reservation|repeat inspection|30 seconds|5 of 6/i);
  await expect(page.locator("#bike-start input:checked")).toHaveCount(0);
  for(const key of ["t","p","e","Delete","Control+z"]) await page.keyboard.press(key);
  await expect(page.locator(hidden)).toHaveCount(0);
  await page.locator("#bike-prediction-technician").press("Space");
  expect(bikeCalls).toEqual(["GET"]);
  await page.locator("#bike-predict").press("Enter");
  await expect(page.locator("#bike-reveal")).toContainText("360 technician seconds");
  await expect(page.locator("#bike-reveal")).toContainText("0 inspector seconds left");
  await expect(page.locator(hidden)).toHaveCount(0);
  expect(loads).toEqual([]);
  await page.locator("#bike-back-ap").press("Enter");
  await expect(page.locator("#ap-open-bike")).toBeFocused();
  await page.locator("#ap-open-bike").press("Enter");
  await expect(page.locator("#bike-reveal")).toBeVisible();
  await expect(page.locator("#bike-predict")).toHaveCount(0);
  await decide(page);
  const proof=page.locator("#bike-witness");
  await expect(proof).toContainText("330 s of earlier work");
  await expect(proof).toContainText("2 checks, using 60 seconds");
  await expect(proof.locator('[data-resource="technician"] td')).toHaveText(["120 s","360 s","0 s"]);
  await expect(proof.locator('[data-resource="inspector"] td')).toHaveText(["30 s","0 s","0 s"]);
  const result=page.locator("#bike-result");
  await expect(result).toContainText("5 of 6 completed");
  await page.locator("#bike-technician").press("Enter");
  await expect(result).toContainText("5 of 6 completed");
  await expect(result).toContainText("1560 s");
  await page.locator("#bike-inspector").press("Enter");
  await expect(result).toContainText("6 of 6 completed");
  await expect(result).toContainText("90 s");
  if(process.env.AXIOM_STUDIO_SCREENS) await page.screenshot({animations:"disabled",
    path:join(process.env.AXIOM_STUDIO_SCREENS,"bike-replay.png")});
  await page.locator("#bike-authority").press("Enter");
  await expect(result).toContainText("4 of 6 completed");
  await expect(result).toContainText("2 held: #1 and #4");
  await page.locator("#bike-evidence summary").press("Enter");
  await expect(page.locator('[data-exhibit="B4"] [data-support]')).toHaveText("Supports your explanation");
  await expect(page.locator("#bike-evidence")).toContainText("Not enough technician time");
  await page.keyboard.press("Escape");
  await expect(page.locator("#ap-open-bike")).toBeFocused();
  await expect(page.locator("#studio-hud")).toContainText("9 of 10 served");
  expect(changes.filter(p=>!p.endsWith("/outward-envelope"))).toEqual([]);
  expect(await (await page.request.get(url)).json()).toEqual(original);
  await page.reload();
  await expect(page.locator("#ap-open-bike")).toBeVisible();
  expect(bikeCalls).toEqual(["GET","POST","GET","POST"]);
  await page.locator("#ap-open-bike").click();
  await expect(page.locator("#bike-review")).toHaveAttribute("data-verdict","supported");
  await expect(page.locator("#bike-result")).toContainText("5 of 6 completed");
  await expect(page.locator("#bike-submit,#bike-predict,#board,#studio-hud")).toHaveCount(0);
  expect(bikeCalls).toEqual(["GET","POST","GET","POST","GET"]);
});

test.describe("Practice at 200% equivalent",()=>{
  test.use({hasTouch:true,forcedColors:"active"});
  test("Unsafe release is challenged. Repeated inspection cannot be bypassed",async({page})=>{
    await reviewed(page);
    await page.setViewportSize({width:640,height:400});
    await page.locator("#ap-open-bike").tap();
    await page.locator("#bike-prediction-authorization").tap();
    await page.locator("#bike-predict").tap();
    await decide(page,true);
    await expect(page.locator(".bike-rule")).toContainText("Unsafe bypass");
    await page.locator("#bike-evidence summary").tap();
    await expect(page.locator('[data-exhibit="B4"] [data-support]')).toContainText("Contradicts");
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
    await page.locator("#bike-authority").tap();
    await expect(page.locator("#bike-result")).toContainText("#1 and #4");
    await page.locator("#bike-back-ap").tap();
    await expect(page.locator("#ap-practice-rail")).toBeVisible();
  });
});
