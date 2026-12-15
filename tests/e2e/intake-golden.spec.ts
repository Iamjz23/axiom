import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const note="  💼 e\u0301 令牌_PRIVATE_7";
const body="case_id,activity\nT1,Check\n";
const fixture=()=>readFile("fixtures/studio/ap.axiom.json","utf8");
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");

async function entry(page:Page,current:boolean) {
  // Fresh browser context each time. A shared gate also has earlier synthetic
  // records. A practice original is intentionally never auto-opened there.
  let id:string|null=null;
  if(current) {
    const reply=await page.request.post("/api/studio/import",{data:JSON.parse(await fixture())});
    expect(reply.ok()).toBe(true);
    id=(await reply.json()).branch_id;
  } else if((await (await page.request.get("/api/state")).json()).blueprint) {
    const original=await page.request.post("/api/ap-practice",{data:{prediction:"supplier",
      requestKey:randomUUID().replaceAll("-","")}});
    expect(original.ok()).toBe(true);
  }
  await page.goto("/");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  if(id) {
    await expect(page.locator("#branch-select")).toHaveValue(id);
    await page.locator("#studio-target").press("Enter");
  } else await expect(page.locator("#branch-select")).toHaveCount(0);
  await expect(page.locator("#studio-prompt")).toBeVisible();
  const read=async()=>{
    if(!id)return null;
    const branch=await (await page.request.get("/api/branches/"+id)).json();
    return {id:branch.id,rev:branch.rev,sha:digest(JSON.stringify(branch.graph)),project:branch.blueprint_id};
  };
  const original=await read();
  const writes:string[]=[],leaks:string[]=[];
  page.on("request",r=>{
    const u=new URL(r.url());
    if(r.method()!=="GET")writes.push(r.method()+" "+u.pathname);
    if(u.origin!==new URL(page.url()).origin || /\/(actions|stress|deconstruct|synthesize|analytics)(\/|$)/.test(u.pathname)
      || (u.pathname!=="/api/case-intake" && r.postData()?.includes("PRIVATE_7")))leaks.push(r.method()+" "+u.pathname);
  });
  async function unchanged(){
    expect(await read()).toEqual(original);
    expect(leaks).toEqual([]);
    expect((await page.evaluate(()=>JSON.stringify([location.href,localStorage,sessionStorage,history.state,
      ...[...document.querySelectorAll("[title],[role=status],[role=alert],[aria-live]")]
        .map(n=>n.hasAttribute("title")?n.getAttribute("title"):n.textContent)]))).includes("PRIVATE_7")).toBe(false);
  }
  return {original,writes,unchanged};
}

async function drop(page:Page,files:{name:string;text:string}[]) {
  const transfer=await page.evaluateHandle(files=>{
    const data=new DataTransfer();
    for(const {name,text} of files) data.items.add(new File([text],name));
    return data;
  },files);
  try{
    await page.locator("#studio-injector").dispatchEvent("dragover",{dataTransfer:transfer});
    await page.locator("#studio-injector").dispatchEvent("drop",{dataTransfer:transfer});
  } finally {await transfer.dispose();}
}

for(const current of [false,true]) test.describe("V2.4 "+(current?"existing branch":"no active project"),()=>{
  test("synthetic invoice rehearsal never inherits a short topic or preselects a prediction",async({page})=>{
    const {unchanged,writes}=await entry(page,current);
    await page.locator("#studio-prompt").fill(note);
    await expect(page.locator("#ap-investigate")).toContainText(/synthetic|practice/i);
    await page.locator("#ap-investigate").press("Enter");
    await expect(page.locator("#ap-predict")).not.toContainText("PRIVATE_7");
    await expect(page.locator("#ap-predict input:checked,#ap-policy,#ap-reveal")).toHaveCount(0);
    expect(writes).toEqual([]);
    await page.locator('#ap-prediction [value="supplier"]').press("Space");
    const recorded=page.waitForResponse(r=>r.url().endsWith("/api/ap-practice")&&r.request().method()==="POST");
    await page.locator("#ap-begin").press("Enter");
    const submitted=await recorded;
    expect(submitted.request().postDataJSON().prediction).toBe("supplier");
    await expect(page.locator("#ap-reveal")).toContainText("4821");
    await unchanged();
  });

  test("IME Enter is not submit; plain Enter reviews locally and cancellation preserves the previous branch",async({page})=>{
    const {unchanged,writes}=await entry(page,current);
    const prompt=page.locator("#studio-prompt");
    await page.locator("#lens-role_mastery").click();
    await prompt.fill("仓库文员");
    await prompt.evaluate(el=>{
      el.dispatchEvent(new CompositionEvent("compositionstart",{bubbles:true}));
      el.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",code:"Enter",isComposing:true,bubbles:true,cancelable:true}));
      el.dispatchEvent(new CompositionEvent("compositionend",{bubbles:true,data:"员"}));
    });
    await expect(prompt).toHaveValue("仓库文员");
    await expect(page.locator("#deconstruct-topic")).toHaveCount(0);
    expect(writes).toEqual([]);
    await prompt.press("Enter");
    await expect(page.locator("#deconstruct-topic")).toHaveValue("仓库文员");
    await expect(page.locator("#target-provider")).toContainText(/offline|fixture/i);
    await page.keyboard.press("Escape");
    await expect(page.locator("#deconstruct-topic")).toHaveCount(0);
    await unchanged();
  });

  test("short private note retains leading spaces and combining marks; active time stays unknown",async({page})=>{
    const {unchanged,writes}=await entry(page,current);
    const prompt=page.locator("#studio-prompt");
    await prompt.fill(note);
    await page.locator("#studio-case").press("Enter");
    await expect(page.locator("#case-size")).toContainText(String(Buffer.byteLength(note)));
    await expect(page.locator("#studio-intent")).toContainText(/private case/i);
    await expect(page.locator("#injector-privacy")).toContainText(/title/i);
    await expect(page.locator("#studio-deconstruct")).toHaveCount(0);
    expect(writes).toEqual([]);
    const create=page.waitForResponse(r=>r.url().endsWith("/api/case-intake"));
    await page.locator("#case-save").press("Enter");
    const rec=await (await create).json();
    expect(rec.source_sha256).toBe(digest(note));
    await expect(page.locator("#case-receipt")).toBeVisible();
    await expect(page.locator("#case-outcome")).toHaveAttribute("data-outcome","unknown");
    await page.locator("#case-open-original").press("Enter");
    await expect(page.locator("#source-body")).toHaveValue(note);
    await page.keyboard.press("Escape");
    await expect(page.locator("#case-open-original")).toBeVisible();
    const {graph}=await (await page.request.get("/api/branches/"+rec.branch_id)).json();
    expect(graph.nodes).toHaveLength(1);
    expect(graph.nodes[0].data.activeSeconds??null).toBeNull();
    await unchanged();
  });

  test("AXIOM model drop is previewed before any write and opens in a new project",async({page})=>{
    const {original,writes,unchanged}=await entry(page,current);
    const model={name:"Friday.axiom.json",text:await fixture()};
    await drop(page,[model]);
    const preview=page.locator("#studio-file-preview");
    await expect(preview).toContainText(/new project/i);
    expect(writes).toEqual([]);
    await page.locator("#studio-file-cancel").press("Enter");
    await expect(preview).toHaveCount(0);
    await drop(page,[model]);
    expect(writes).toEqual([]);
    const created=page.waitForResponse(r=>r.url().endsWith("/api/studio/import"));
    await page.locator("#studio-file-confirm").press("Enter");
    const project=await (await created).json();
    expect(project.branch_id).not.toBe(original?.id);
    await expect(page.locator("#branch-select")).toHaveValue(project.branch_id);
    await expect(page.locator("#studio-hud")).toContainText("9 of 10");
    await unchanged();
  });

  test("CSV confirms the destination before staging; cancel leaves rows unapplied",async({page})=>{
    const {original,writes,unchanged}=await entry(page,current);
    await drop(page,[{name:"Friday.csv",text:body}]);
    await expect(page.locator("#studio-file-preview")).toContainText(current?/this project|current project/i:/new (?:blank )?project/i);
    expect(writes).toEqual([]);
    const stage=page.waitForResponse(r=>r.url().endsWith("/imports/stage"));
    await page.locator("#studio-file-confirm").press("Enter");
    const staged=await stage;
    expect(staged.ok()).toBe(true);
    const projectId=original?.project??(await (await page.request.get("/api/state")).json()).blueprint.id;
    expect(new URL(staged.url()).pathname).toBe("/api/blueprints/"+projectId+"/imports/stage");
    await expect(page.locator("#import-staged")).toBeVisible();
    await expect(page.locator("#import-accept")).toHaveCount(0);
    await page.locator("#import-cancel").press("Enter");
    await expect(page.locator("#import-staged")).toHaveCount(0);
    expect(writes.filter(s=>s.includes("/imports/"))).toEqual([
      "POST /api/blueprints/"+projectId+"/imports/stage",expect.stringMatching(/\/imports\/staged\//)]);
    await unchanged();
  });
});

test("V2.4 wrong file count or extension, empty selection and a canceled replacement preserve the pasted draft",async({page})=>{
  const {unchanged,writes}=await entry(page,true);
  const prompt=page.locator("#studio-prompt");
  const text=note+"\nDo not replace.";
  await prompt.fill(text);
  const good={name:"Desk.csv",text:body};
  for(const files of [[good,good],[{name:"Draft.pdf",text:body}],[{name:"Empty.csv",text:""}]]) {
    await drop(page,files);
    await expect(page.locator("#studio-injector [role=alert]")).toBeVisible();
    await expect(prompt).toHaveValue(text);
    await expect(page.locator("#studio-file-confirm")).toHaveCount(0);
    expect(writes).toEqual([]);
  }
  await drop(page,[good]);
  await page.locator("#studio-file-cancel").click();
  await expect(prompt).toHaveValue(text);
  await expect(page.locator("#case-save")).toBeEnabled();
  expect(writes).toEqual([]);
  await unchanged();
});

test("V2.4 120 versus 121 code points and multiline paste: shrinking never silently changes a private destination",async({page})=>{
  const {unchanged,writes}=await entry(page,true);
  const prompt=page.locator("#studio-prompt");
  const edge="💼".repeat(118)+"e\u0301";
  await prompt.fill(edge);
  await expect(page.locator("#studio-deconstruct")).toBeEnabled();
  await prompt.fill(edge+"A");
  await expect(page.locator("#case-size")).toContainText("121");
  await expect(page.locator("#case-size")).toContainText("476");
  await prompt.fill("短");
  await expect(page.locator("#case-save")).toBeEnabled();
  await expect(page.locator("#studio-deconstruct")).toHaveCount(0);
  await prompt.fill(note+"\n手动核对");
  await expect(page.locator("#case-save")).toBeEnabled();
  expect(writes).toEqual([]);
  await unchanged();
});

test("V2.4 a malformed file is refused locally, even with an expected extension",async({page})=>{
  const {unchanged,writes}=await entry(page,true);
  const alert=page.locator("#studio-injector [role=alert]");
  const picker=page.locator("#studio-file");
  // Invalid UTF-8 inside an otherwise valid JSON string must not be repaired
  // by replacement characters and silently resubmitted to the API.
  await picker.setInputFiles({name:"invalid.axiom.json",mimeType:"application/json",buffer:Buffer.from([34,255,34])});
  await expect(alert).toContainText(/UTF-8/i);
  await picker.setInputFiles({name:"big.axiom.json",mimeType:"application/json",buffer:Buffer.alloc(4*1024*1024+1,32)});
  await expect(alert).toContainText(/4 MiB/i);
  await drop(page,[{name:"pretend.csv",text:await fixture()}]);
  await page.locator("#studio-file-confirm").press("Enter");
  await expect(alert).toContainText(/CSV/i);
  expect(writes).toEqual([]);
  await unchanged();
});

test("V2.4 exactly 200,000 code points can be reviewed; one more preserves the rejected source",async({page})=>{
  const {unchanged,writes}=await entry(page,true);
  const accepted="💼"+"x".repeat(199999);
  const prompt=page.locator("#studio-prompt");
  await prompt.fill(accepted);
  await expect(page.locator("#case-save")).toBeEnabled();
  await expect(page.locator("#case-size")).toContainText("200,003");
  await prompt.fill(accepted+"z");
  await expect(page.locator("#case-save")).toBeDisabled();
  expect(digest(await prompt.inputValue())).toBe(digest(accepted+"z"));
  expect(writes).toEqual([]);
  await unchanged();
});
