/**
 * M3.5 — the two-device alpha recovery journey.
 *
 * The gate, verbatim: "Both devices recover the same accepted graph. A
 * participant can find the strongest caveat. Record every unavailable target
 * and device-specific defect; unresolved data loss or isolation failure blocks
 * the alpha."
 *
 * The two sentences in that VERIFY clause need different evidence and this file
 * only claims the first:
 *
 *  - MACHINE-PROVABLE (this file): a laptop context and a phone context, each
 *    with its own cookie jar and its own localStorage, driven through sign-in,
 *    the Accounting script, an offline note edit, reconnection, one conflict,
 *    source inspection and cancellation — then asserted to agree on the accepted
 *    graph, with both sides' text surviving the conflict.
 *  - HUMAN-REQUIRED: whether a person finds the strongest caveat unaided, and
 *    how long each step takes. `evals/usability/alpha_script.md` is the script
 *    and `docs/releases/alpha.md` records those clauses as PENDING A HUMAN
 *    SESSION. Nothing here invents a participant, a quote or a timing.
 *
 * Why a second context rather than `page.setViewportSize` (as
 * `accounting_journey.spec.ts` does): resizing one page shares one cookie jar,
 * one localStorage and one in-memory model, so it can never show that two
 * devices converge — only that one device looks the same at two widths. The
 * offline queue, the conflict sheet and the cached graph are all per-origin
 * storage, which is exactly the state a second context isolates.
 *
 * The graph is compared twice, deliberately:
 *  1. from each context's own authenticated API session (the accepted graph the
 *     server will give that device), and
 *  2. from what each device has actually rendered (object count and the
 *     revision/body of the contested object), because this project has already
 *     shipped a screen that looked right while the stored data disagreed.
 */
import { devices, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { test, expect } from "./fixtures";

/** The phone is a real touch device, not a narrow window. */
const PHONE = devices["Pixel 7"];

type Node = {
  node_id: string;
  node_type: string;
  title: string;
  body: string;
  parent_id: string | null;
  outline_order: number | null;
  revision: number;
  epistemic_status: string;
  citations: Array<{ passage_id: string; stance: string }>;
};
type Edge = {
  edge_id: string;
  from_node_id: string;
  to_node_id: string;
  relation: string;
  epistemic_status: string;
};
type Run = { run_id: string; state: string; stop_reason: string | null };
type Branch = { branch: { branch_id: string; name: string; parent_branch_id: string | null }; nodes: Node[]; edges: Edge[] };
type Snapshot = { notebook_id: string; title: string; seq: number; branches: Branch[]; runs: Run[] };

/**
 * The accepted graph, normalized for comparison.
 *
 * Sorted at every level so the comparison is about content, not about the order
 * the server happened to serialize two requests in. Bodies and outline order are
 * included: a divergence confined to prose or ordering is still two devices
 * disagreeing about the notebook.
 */
function acceptedGraph(snapshot: Snapshot) {
  const branches = [...snapshot.branches]
    .map((branch) => ({
      branch_id: branch.branch.branch_id,
      name: branch.branch.name,
      parent_branch_id: branch.branch.parent_branch_id,
      nodes: [...branch.nodes]
        .map((node) => ({
          node_id: node.node_id,
          title: node.title,
          body: node.body,
          node_type: node.node_type,
          parent_id: node.parent_id,
          outline_order: node.outline_order,
          revision: node.revision,
          epistemic_status: node.epistemic_status,
          citations: [...node.citations]
            .map((citation) => `${citation.passage_id}/${citation.stance}`)
            .sort(),
        }))
        .sort((left, right) => left.node_id.localeCompare(right.node_id)),
      edges: [...branch.edges]
        .map((edge) => ({
          edge_id: edge.edge_id,
          from: edge.from_node_id,
          to: edge.to_node_id,
          relation: edge.relation,
          epistemic_status: edge.epistemic_status,
        }))
        .sort((left, right) => left.edge_id.localeCompare(right.edge_id)),
    }))
    .sort((left, right) => left.branch_id.localeCompare(right.branch_id));
  return { seq: snapshot.seq, branches };
}

async function snapshotOf(page: Page, notebookId: string): Promise<Snapshot> {
  const response = await page.request.get(`/v1/notebooks/${notebookId}/snapshot`);
  expect(response.ok(), `snapshot failed: ${response.status()}`).toBe(true);
  return (await response.json()) as Snapshot;
}

/** The session's CSRF token, re-issued with `/v1/me` so a reload can mutate. */
async function csrfOf(page: Page): Promise<string> {
  const response = await page.request.get("/v1/me");
  expect(response.ok(), "the session must be live before reading a CSRF token").toBe(true);
  return ((await response.json()) as { csrf_token: string }).csrf_token;
}

/**
 * Sign in through the interface, not the API.
 *
 * The ticket's BUILD clause names sign-in as a step a participant performs, so
 * the journey must exercise the form the participant will actually use. The API
 * shortcut the other specs take would leave that screen unproven.
 */
async function signInThroughTheForm(page: Page, handle: string) {
  await page.goto("/");
  const identity = page.locator("#dev-identity");
  await expect(identity).toBeVisible({ timeout: 30_000 });
  await identity.fill(handle);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator("#topic-input")).toBeVisible({ timeout: 30_000 });
}

async function beginAccounting(page: Page): Promise<string> {
  await page.locator("#topic-input").fill("Accounting");
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/, { timeout: 30_000 });
  return new URL(page.url()).pathname.split("/").pop()!;
}

/**
 * Attach the Accounting packet and draft the outline.
 *
 * Without the packet a drafted claim has no passage to cite and the source
 * inspection step would prove nothing; without the draft there is no claim to
 * challenge and no cited object to inspect.
 */
async function attachAndDraft(page: Page, notebookId: string, csrf: string) {
  const packet = await page.request.post(`/v1/notebooks/${notebookId}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf },
    data: { packet: "accounting-reference-v1" },
  });
  expect(packet.ok(), `attaching the packet failed: ${packet.status()}`).toBe(true);

  const draft = page.getByRole("button", { name: /Draft the starting outline/i });
  await expect(draft).toBeVisible({ timeout: 30_000 });
  await draft.click();
  await expect
    .poll(async () => (await snapshotOf(page, notebookId)).branches[0]!.nodes.length, {
      timeout: 90_000,
    })
    .toBeGreaterThan(2);
}

/** A deep link that expands the ancestors of `nodeId`, so the row is reachable. */
async function openObject(page: Page, notebookId: string, branchId: string, nodeId: string) {
  await page.goto(`/n/${notebookId}?branch=${branchId}&node=${nodeId}`);
  await expect(page.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(`[data-node-id="${nodeId}"]`).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * How many objects this device believes the branch holds, as it renders it.
 *
 * The outline header is the count the model produced, not the number of visible
 * rows: a collapsed tree is one row for any number of objects, so counting
 * `treeitem` would report 1 for a perfectly correct notebook.
 */
async function renderedObjectCount(page: Page): Promise<number> {
  const head = page.locator(".outline-head");
  await expect(head).toBeVisible({ timeout: 30_000 });
  const text = (await head.textContent()) ?? "";
  const match = text.match(/(\d+)\s+objects?/);
  expect(match, `no object count in the outline header; saw ${JSON.stringify(text)}`).toBeTruthy();
  return Number(match![1]);
}

/**
 * Every object title this device renders, in the outline's own order.
 *
 * Rendered, not fetched: the point is to compare two devices' *views* of the
 * graph, and a device can hold correct ids while painting a stale tree. The tree
 * starts collapsed, so it is expanded with the ordinary keyboard gesture a
 * reader uses (Right opens, Down advances) rather than a private shortcut.
 */
async function renderedOutline(page: Page): Promise<string[]> {
  const first = page.locator('.outline-row[tabindex="0"]').first();
  await expect(first).toBeVisible({ timeout: 30_000 });
  await first.focus();
  await page.keyboard.press("Home");
  const total = await renderedObjectCount(page);
  for (let step = 0; step < total * 3; step += 1) {
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowDown");
  }
  return page.locator('[role="treeitem"] .outline-title-text').allTextContents();
}

/** The revision the device is rendering for an object, read from the inspector. */
async function renderedRevision(page: Page, root: ReturnType<Page["locator"]>): Promise<number> {
  const line = root.getByText(/^revision \d+$|·\s*revision \d+/).first();
  const text = (await line.textContent()) ?? "";
  const match = text.match(/revision (\d+)/);
  expect(match, `no revision label on screen; saw ${JSON.stringify(text)}`).toBeTruthy();
  return Number(match![1]);
}

test.describe("alpha: two devices, one accepted graph", () => {
  // Two contexts, a real draft run, an offline queue and a conflict: the default
  // 45s is a budget for one page, not for two devices and a worker.
  test.setTimeout(240_000);

  test("laptop and phone survive an offline edit and a conflict, and agree on the accepted graph", async ({
    browser,
    page: laptop,
  }, testInfo) => {
    const stamp = Date.now().toString(36);
    const handle = `alpha-${stamp}`;

    // -- 1. Laptop: sign in through the form, then start from one word --------
    await signInThroughTheForm(laptop, handle);
    const notebookId = await beginAccounting(laptop);
    const csrf = await csrfOf(laptop);
    await attachAndDraft(laptop, notebookId, csrf);

    const seeded = await snapshotOf(laptop, notebookId);
    const branchId = seeded.branches[0]!.branch.branch_id;
    const seededNodeCount = seeded.branches[0]!.nodes.length;
    expect(seededNodeCount).toBeGreaterThan(2);

    // The object the whole journey is about: a claim that carries two passages,
    // one of them the limitation ("this extract cannot identify the PDF as the
    // signed schedule") that is the notebook's strongest caveat.
    const contested = seeded.branches[0]!.nodes.find(
      (node) => node.title === "A key-format mismatch hid an uploaded schedule",
    );
    expect(contested, `drafted objects: ${seeded.branches[0]!.nodes.map((n) => n.title).join(" | ")}`)
      .toBeTruthy();
    expect(contested!.citations.length).toBeGreaterThanOrEqual(2);

    // -- 2. Phone: a SEPARATE context signs in as the same person -------------
    const phoneContext: BrowserContext = await browser.newContext({ ...PHONE });
    const phone = await phoneContext.newPage();
    try {
      await signInThroughTheForm(phone, handle);
      await phone.goto(`/n/${notebookId}`);
      await expect(phone.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
      await expect(phone.locator(".outline")).toBeVisible({ timeout: 30_000 });

      // The phone is a second view of one authority, not a second copy: it must
      // show the seeded objects the laptop sees, without having created any.
      await expect
        .poll(async () => renderedObjectCount(phone), { timeout: 30_000 })
        .toBe(seededNodeCount);

      // -- 3. Source inspection on both devices ------------------------------
      // The exact quote, its line locator and its rights label must be readable
      // on each device; a quote with no address is not checkable.
      await openObject(laptop, notebookId, branchId, contested!.node_id);
      await laptop.getByRole("tab", { name: "Evidence" }).click();
      const laptopPassage = laptop.locator(".card.passage").filter({ hasText: "cannot identify" });
      await expect(laptopPassage).toBeVisible({ timeout: 20_000 });
      await expect(laptopPassage).toContainText("It cannot identify the uploaded PDF");
      await expect(laptopPassage).toContainText(/lines?\s+4/);
      await expect(laptopPassage).toContainText(/permitted_synthetic/);

      await openObject(phone, notebookId, branchId, contested!.node_id);
      await phone.locator(`[data-node-id="${contested!.node_id}"]`).first().tap();
      const sheet = phone.getByRole("dialog", { name: /Details for/ });
      await expect(sheet).toBeVisible({ timeout: 20_000 });
      await sheet.getByRole("tab", { name: "Evidence" }).tap();
      const phonePassage = sheet.locator(".card.passage").filter({ hasText: "cannot identify" });
      await expect(phonePassage).toBeVisible({ timeout: 20_000 });
      await expect(phonePassage).toContainText(/lines?\s+4/);
      await expect(phonePassage).toContainText(/permitted_synthetic/);

      // The phone sheet must not need sideways scrolling to read it.
      const overflow = await phone.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, "the phone reader must not overflow horizontally").toBeLessThanOrEqual(0);

      // -- 4. One device's accepted write reaches the other without a reload --
      // This is the agreement assertion that a broken replay kills: the phone is
      // not reloaded and not re-navigated, so the only way its rendered body can
      // change is the durable event path.
      const liveBody = "Laptop: the checklist searched L-9 while the portal filed L-09.";
      await laptop.getByRole("tab", { name: "Object" }).click();
      await laptop.getByRole("button", { name: "Edit object" }).click();
      await laptop.locator("#node-editor-body").fill(liveBody);
      await laptop.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
      await expect
        .poll(async () => {
          const now = await snapshotOf(laptop, notebookId);
          return now.branches[0]!.nodes.find((node) => node.node_id === contested!.node_id)?.body;
        }, { timeout: 30_000 })
        .toBe(liveBody);

      // The phone still has its sheet open on this object from the step above.
      await phone.getByRole("tab", { name: "Object" }).tap();
      await expect(sheet.locator(".body-text")).toContainText("checklist searched L-9", {
        timeout: 30_000,
      });
      const laptopRevision = (await snapshotOf(laptop, notebookId)).branches[0]!.nodes.find(
        (node) => node.node_id === contested!.node_id,
      )!.revision;
      // Polled, not sampled: the claim is that the phone's own render converges on
      // the accepted revision without a reload, not that it does so in zero
      // milliseconds after the commit. A sample here would be a race, and a race
      // that happens to pass is not evidence.
      await expect
        .poll(async () => renderedRevision(phone, sheet), { timeout: 30_000 })
        .toBe(laptopRevision);

      // -- 5. Offline note edit on the phone ---------------------------------
      const phoneText = "Phone: add the signed-schedule check to the completeness step.";
      await sheet.getByRole("button", { name: "Edit object" }).tap();
      await phone.locator("#node-editor-body").fill(phoneText);
      await phoneContext.setOffline(true);
      await phone.locator(".node-editor").getByRole("button", { name: "Save changes" }).tap();
      await expect(phone.locator(".node-editor")).toContainText(/waiting|queued|offline/i, {
        timeout: 20_000,
      });

      // The queued write is on this device's disk with the person's own words:
      // an entry that only lives in memory would not survive the reload below.
      const queued = await phone.evaluate(() => {
        const found: string[] = [];
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index) ?? "";
          if (key.startsWith("axiom:outbox")) found.push(localStorage.getItem(key) ?? "");
        }
        return found.join("");
      });
      expect(queued, "the offline write must be durable on this device").toContain(phoneText);

      // -- 6. While the phone is away, the laptop commits a competing edit ----
      const laptopText = "Laptop: the coordinator's suspicion stays a hypothesis.";
      await laptop.getByRole("tab", { name: "Object" }).click();
      await laptop.getByRole("button", { name: "Edit object" }).click();
      await laptop.locator("#node-editor-body").fill(laptopText);
      await laptop.locator(".node-editor").getByRole("button", { name: "Save changes" }).click();
      await expect
        .poll(async () => {
          const now = await snapshotOf(laptop, notebookId);
          return now.branches[0]!.nodes.find((node) => node.node_id === contested!.node_id)?.body;
        }, { timeout: 30_000 })
        .toBe(laptopText);
      // The revision the phone's queued write is now stale against — the one the
      // conflict sheet must resolve from, and the one the merge must build on.
      const competingRevision = (await snapshotOf(laptop, notebookId)).branches[0]!.nodes.find(
        (node) => node.node_id === contested!.node_id,
      )!.revision;
      expect(competingRevision).toBeGreaterThan(laptopRevision);

      // -- 7. Reconnect: the conflict is offered as a decision ----------------
      await phoneContext.setOffline(false);
      const conflict = phone.getByRole("dialog", { name: /changed while you were editing/i });
      await expect(conflict).toBeVisible({ timeout: 40_000 });
      // Both sides are on screen with their own words, not a paraphrase.
      await expect(conflict.getByTestId("conflict-mine")).toContainText("Phone: add the signed-schedule");
      await expect(conflict.getByTestId("conflict-theirs")).toContainText("Laptop: the coordinator");

      // Merge keeps both: the field starts from a real three-way merge, so the
      // participant reviews text that already contains both sides.
      const mergeField = conflict.getByLabel(/text to save/i);
      await expect(mergeField).toHaveValue(/Phone: add the signed-schedule/);
      await expect(mergeField).toHaveValue(/Laptop: the coordinator/);
      await conflict.getByRole("button", { name: /save the merged text/i }).tap();
      await expect(conflict).toHaveCount(0, { timeout: 40_000 });

      // -- 8. No unresolved data loss ----------------------------------------
      // Both people's words are in the accepted graph. This is the clause that
      // blocks the alpha if it fails, so it is asserted before agreement.
      const afterPhone = await snapshotOf(phone, notebookId);
      const merged = afterPhone.branches[0]!.nodes.find((node) => node.node_id === contested!.node_id)!;
      expect(merged.body, "the phone's offline text was lost").toContain("Phone: add the signed-schedule");
      expect(merged.body, "the laptop's accepted text was lost").toContain("Laptop: the coordinator");
      // A merge is a new revision on top of the competing one, never a rewind and
      // never a double-apply: exactly one revision was added, not two.
      expect(merged.revision, "the merge must add exactly one revision").toBe(competingRevision + 1);

      // Nothing is left stranded in the queue: a replayed entry that stayed
      // would re-send later and apply the same edit twice.
      const outboxAfter = await phone.evaluate(() => {
        const found: string[] = [];
        for (let index = 0; index < localStorage.length; index += 1) {
          const key = localStorage.key(index) ?? "";
          if (key.startsWith("axiom:outbox")) found.push(localStorage.getItem(key) ?? "");
        }
        return found.join("");
      });
      expect(outboxAfter, "a resolved conflict must not leave a queued replay").not.toContain(
        "Phone: add the signed-schedule",
      );

      // -- 9. Both devices recover the same accepted graph -------------------
      // Read independently: two cookie jars, one authority. Equal snapshots here
      // mean no device-scoped copy, no layout leakage into semantic state, and no
      // per-device filter on nodes, edges or revisions.
      const laptopGraph = acceptedGraph(await snapshotOf(laptop, notebookId));
      const phoneGraph = acceptedGraph(await snapshotOf(phone, notebookId));
      expect(phoneGraph).toEqual(laptopGraph);

      // And what each device RENDERS must agree with that graph. A context that
      // holds the right ids but paints a stale notebook is the failure mode this
      // project has already shipped once.
      await laptop.goto(`/n/${notebookId}`);
      await expect(laptop.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(async () => renderedObjectCount(laptop), { timeout: 30_000 })
        .toBe(laptopGraph.branches[0]!.nodes.length);
      const laptopHeader = await laptop.locator(".workspace-bar h1").textContent();
      expect(laptopHeader?.trim()).toBe(afterPhone.title);
      const laptopOutline = (await renderedOutline(laptop)).sort();

      // The phone's count is read on the notebook itself, after a fresh load, so
      // it describes the recovered graph rather than the open sheet.
      await phone.goto(`/n/${notebookId}`);
      await expect(phone.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
      await expect
        .poll(async () => renderedObjectCount(phone), { timeout: 30_000 })
        .toBe(laptopGraph.branches[0]!.nodes.length);
      const phoneOutline = (await renderedOutline(phone)).sort();

      // Every title, on both screens, is the same set. Read after each device
      // rebuilt from the server, this is the rendered half of "the same accepted
      // graph" — the API half above proves the data, this proves the paint.
      expect(phoneOutline).toEqual(laptopOutline);
      expect(laptopOutline.length, "the outline must actually list every object").toBe(
        laptopGraph.branches[0]!.nodes.length,
      );

      // The caveat is reachable on the phone after recovery too: the same quoted
      // limitation, with its address and rights, on the recovered graph. Opened by
      // deep link because a collapsed tree has no row to tap; the link expands the
      // ancestors exactly the way a reader's own navigation would.
      await openObject(phone, notebookId, branchId, contested!.node_id);
      await phone.locator(`[data-node-id="${contested!.node_id}"]`).first().tap();
      const recoveredSheet = phone.getByRole("dialog", { name: /Details for/ });
      await expect(recoveredSheet).toBeVisible({ timeout: 20_000 });
      await recoveredSheet.getByRole("tab", { name: "Evidence" }).tap();
      await expect(
        recoveredSheet.locator(".card.passage").filter({ hasText: "cannot identify" }),
      ).toContainText(/permitted_synthetic/, { timeout: 20_000 });
      await phone.keyboard.press("Escape");

      // -- 10. Isolation: another account cannot see this notebook -----------
      // "unresolved ... isolation failure blocks the alpha", so it is asserted
      // rather than assumed. A uniform 404 for unknown and inaccessible alike is
      // the documented behaviour; anything 2xx here would be a breach.
      const strangerContext = await browser.newContext();
      const stranger = await strangerContext.newPage();
      try {
        const signIn = await stranger.request.post("/v1/dev/session", {
          data: { handle: `alpha-stranger-${stamp}` },
        });
        expect(signIn.ok()).toBe(true);
        const denied = await stranger.request.get(`/v1/notebooks/${notebookId}/snapshot`);
        expect(denied.status(), "a foreign account must not read this notebook").toBe(404);
      } finally {
        await strangerContext.close();
      }

      // -- 11. Cancellation, and the phone agrees it is terminal -------------
      // A second notebook: the Cancel control lives in the empty state, and the
      // first notebook is no longer empty. This is the Accounting script's own
      // step 6 ("Start a run, then press Cancel"), not an invented path.
      await laptop.goto("/");
      const cancelNotebook = await beginAccounting(laptop);
      await laptop.getByRole("button", { name: /Draft the starting outline/i }).click();
      const cancel = laptop.getByRole("button", { name: "Cancel the run" });
      await expect(cancel).toBeVisible({ timeout: 30_000 });
      await cancel.click();

      // The poll waits for a TERMINAL state, not for "not running". `not.toBe("running")`
      // was satisfied by "queued" and by "none" (the run not yet created), so it could
      // return before the run had started, and the assertion below then read a run that
      // was still running. Same defect class as run_cancel.spec.ts:59, fixed there and
      // missed here. A negative assertion on one forbidden value is not a wait for a
      // final one.
      await expect
        .poll(async () => {
          const now = await snapshotOf(laptop, cancelNotebook);
          return now.runs[0]?.state ?? "none";
        }, { timeout: 40_000 })
        .toMatch(/^(cancelled|completed|failed)$/);
      const laptopRun = (await snapshotOf(laptop, cancelNotebook)).runs[0]!;
      expect(["cancelled", "completed", "failed"]).toContain(laptopRun.state);
      if (laptopRun.state === "cancelled") {
        expect(laptopRun.stop_reason, "a cancelled run must say why it stopped").toBeTruthy();
      }

      // The phone opens the same notebook and reads the same terminal state: a
      // cancelled run must not look completed on the other device.
      await phone.goto(`/n/${cancelNotebook}`);
      await expect(phone.locator(".workspace-bar")).toBeVisible({ timeout: 30_000 });
      const phoneRun = (await snapshotOf(phone, cancelNotebook)).runs[0]!;
      expect(phoneRun.run_id).toBe(laptopRun.run_id);
      expect(phoneRun.state).toBe(laptopRun.state);

      // Attach the two device screenshots to the report's evidence trail. They
      // are artefacts of a machine run, not a participant's session.
      await testInfo.attach("laptop-final", {
        body: await laptop.screenshot({ fullPage: false }),
        contentType: "image/png",
      });
      await testInfo.attach("phone-final", {
        body: await phone.screenshot({ fullPage: false }),
        contentType: "image/png",
      });
    } finally {
      await phoneContext.close();
    }
  });
});
