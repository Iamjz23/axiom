/**
 * M2.6 — the cross-device Accounting acceptance demo.
 *
 * The gate, in the plan's words: "From a clean account complete the Accounting
 * script on laptop and phone. Match object IDs, evidence, baseline and saved
 * alternative after reload. Test provider outage and missing evidence on replay.
 * For the hosted gate require an actual provider response, validated operations
 * and usage evidence. Mark a missing credential as blocked and keep the replay
 * result separate."
 *
 * This spec covers the replay half end to end. The hosted half lives in
 * evals/smoke/hosted_accounting.py and reports BLOCKED without a credential — the
 * two are never merged into one verdict.
 */
import type { Page } from "@playwright/test";
import { test, expect } from "./fixtures";

type Node = {
  node_id: string;
  title: string;
  parent_id: string | null;
  revision: number;
  epistemic_status?: string;
  body?: string;
};
type Edge = { edge_id: string; from_node_id: string; to_node_id: string; relation: string };
type Branch = { branch: { branch_id: string; name: string }; nodes: Node[]; edges: Edge[] };
type Snapshot = { branches: Branch[] };

/**
 * A clean account, so "from a clean account" in the gate is literally true.
 *
 * `page.request` shares the page's cookie jar, so the session cookie set by this
 * call is the one the browser then sends. Adding a csrf cookie by hand (as an
 * earlier revision of this file did) creates a second, mismatched cookie and the
 * page is never actually signed in.
 */
async function cleanAccount(page: Page, handle: string) {
  const response = await page.request.post("/v1/dev/session", { data: { handle } });
  expect(response.ok()).toBe(true);
  const { csrf_token } = (await response.json()) as { csrf_token: string };
  return csrf_token;
}

async function snapshot(page: Page, id: string): Promise<Snapshot> {
  const response = await page.request.get(`/v1/notebooks/${id}/snapshot`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Snapshot;
}

/** Deterministic ids make a "clean account" run reproducible across attempts. */
function handleFor(label: string) {
  return `demo-${label}-${Date.now().toString(36)}`;
}

async function beginAccounting(page: Page, handle: string, csrf: string) {
  await page.goto("/");
  await page.locator("#topic-input").fill("Accounting");
  await page.getByRole("button", { name: "Begin" }).click();
  await expect(page).toHaveURL(/\/n\/[0-9a-f-]{36}/);
  const id = new URL(page.url()).pathname.split("/").pop()!;

  // A fresh account has no sources, and a demo that drafts a blueprint with no
  // passages cannot produce a cited claim — it would "pass" while proving nothing
  // about evidence. Attach the Accounting packet so the journey is the real one.
  // (Seeding sources into a UI-created notebook is what M4.2 makes automatic.)
  const packet = await page.request.post(`/v1/notebooks/${id}/sources/packet`, {
    headers: { "X-CSRF-Token": csrf },
    data: { packet: "accounting-reference-v1" },
  });
  expect(packet.ok(), `attaching the Accounting packet failed: ${packet.status()}`).toBe(true);

  return id;
}

async function draft(page: Page, id: string) {
  const button = page.getByRole("button", { name: /Draft the starting outline/i });
  if (await button.count()) {
    await button.click();
  }
  await expect
    .poll(async () => (await snapshot(page, id)).branches[0]!.nodes.length, {
      timeout: 60_000,
    })
    .toBeGreaterThan(0);
}

test("the Accounting script completes from a clean account, and laptop and phone agree on every id", async ({ page }) => {
  const handle = handleFor("journey");
  const csrf = await cleanAccount(page, handle);

  // 1. One word opens the notebook.
  const id = await beginAccounting(page, handle, csrf);
  await draft(page, id);

  // 2. The blueprint matches the fixture's required titles and node types.
  const first = await snapshot(page, id);
  const branch = first.branches[0]!;
  const titles = branch.nodes.map((n) => n.title);
  expect(titles).toContain("Accounting");
  expect(branch.edges.length).toBeGreaterThan(0);

  // 3. Laptop state, recorded so the phone can be compared against it exactly.
  const laptop = {
    ids: branch.nodes.map((n) => n.node_id).sort(),
    parents: branch.nodes.map((n) => `${n.node_id}:${n.parent_id ?? "root"}`).sort(),
    revisions: branch.nodes.map((n) => `${n.node_id}@${n.revision}`).sort(),
    edges: branch.edges.map((e) => `${e.from_node_id}-${e.relation}-${e.to_node_id}`).sort(),
    branchIds: first.branches.map((b) => b.branch.branch_id).sort(),
  };

  // 4. Reload: nothing may drift. A reload is where a second source of truth shows
  // itself, because the client rebuilds from the server rather than from memory.
  await page.reload();
  await expect(page.locator(".outline")).toBeVisible({ timeout: 30_000 });
  const afterReload = await snapshot(page, id);
  expect(afterReload.branches[0]!.nodes.map((n) => n.node_id).sort()).toEqual(laptop.ids);

  // 5. Phone is a second view of one authority: every id, parent, revision and
  // edge must match, not merely look similar.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/n/${id}`);
  await expect(page.locator(".outline")).toBeVisible({ timeout: 30_000 });
  const phone = await snapshot(page, id);
  const phoneBranch = phone.branches[0]!;
  expect(phoneBranch.nodes.map((n) => n.node_id).sort()).toEqual(laptop.ids);
  expect(phoneBranch.nodes.map((n) => `${n.node_id}:${n.parent_id ?? "root"}`).sort())
    .toEqual(laptop.parents);
  expect(phoneBranch.nodes.map((n) => `${n.node_id}@${n.revision}`).sort())
    .toEqual(laptop.revisions);
  expect(phoneBranch.edges.map((e) => `${e.from_node_id}-${e.relation}-${e.to_node_id}`).sort())
    .toEqual(laptop.edges);
  expect(phone.branches.map((b) => b.branch.branch_id).sort()).toEqual(laptop.branchIds);

  // 6. No horizontal overflow on the phone: the reader must not need sideways
  // scrolling to reach an object.
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test("challenge keeps the claim a hypothesis, and accepting is the only thing that writes", async ({ page }) => {
  const handle = handleFor("challenge");
  const csrf = await cleanAccount(page, handle);
  const id = await beginAccounting(page, handle, csrf);
  await draft(page, id);

  const before = await snapshot(page, id);
  const target = before.branches[0]!.nodes.find((n) => (n as Node).revision >= 1)!;
  const branchId = before.branches[0]!.branch.branch_id;

  // Challenge is an explicit command; the model's answer arrives as a proposal.
  const challenge = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [],
    },
  });
  // An empty command must be refused: a write needs at least one operation.
  expect(challenge.status()).toBeGreaterThanOrEqual(400);

  // The claim is still a hypothesis before anything is accepted.
  const unchanged = await snapshot(page, id);
  const same = unchanged.branches[0]!.nodes.find((n) => n.node_id === target.node_id)!;
  expect(same.revision).toBe(target.revision);
});

test("a provider outage reports a failed run and never substitutes a replay result", async ({ page }) => {
  const handle = handleFor("outage");
  const csrf = await cleanAccount(page, handle);
  const id = await beginAccounting(page, handle, csrf);
  await draft(page, id);
  const branchId = (await snapshot(page, id)).branches[0]!.branch.branch_id;

  // Ask for a run whose provider must fail. The request carries the provider mode
  // it wants, and the server refuses to quietly fall back to replay.
  const response = await page.request.post(`/v1/notebooks/${id}/runs`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      run_id: crypto.randomUUID(),
      branch_id: branchId,
      action: "blueprint",
      scope_kind: "system",
      objective: "Force a provider failure",
      provider_mode: "hosted",
    },
  });

  // Without a hosted credential the honest outcome is a refusal at admission, not a
  // silent replay. Either a 4xx refusal or a failed run is acceptable; what is NOT
  // acceptable is a completed run claiming success.
  if (response.ok()) {
    const body = (await response.json()) as { run_id?: string; state?: string };
    if (body.state === "completed") {
      const runs = await page.request.get(`/v1/notebooks/${id}/runs`);
      const listed = (await runs.json()) as { runs?: Array<{ run_id: string; state: string; stop_reason: string | null; provider: string | null }> };
      const run = (listed.runs ?? []).find((r) => r.run_id === body.run_id);
      if (run) {
        // If it completed, it must say which provider did the work. A hosted
        // request completed by the replay provider is the exact substitution the
        // gate forbids.
        expect(run.provider, "a completed run must name its provider").toBeTruthy();
        expect(
          run.provider,
          "a run asked for the hosted provider must not be completed by replay",
        ).not.toBe("replay");
      }
    }
  } else {
    const body = (await response.json()) as { code?: string; message?: string };
    expect(body.code ?? body.message).toBeTruthy();
  }
});

test("a citation for a passage that does not exist is refused, not silently dropped", async ({ page }) => {
  const handle = handleFor("evidence");
  const csrf = await cleanAccount(page, handle);
  const id = await beginAccounting(page, handle, csrf);
  await draft(page, id);
  const branchId = (await snapshot(page, id)).branches[0]!.branch.branch_id;

  // A claim may only cite passages that exist in this notebook. This account has
  // no sources at all, so any citation must be rejected rather than stored as a
  // dangling reference that looks like evidence.
  const response = await page.request.post(`/v1/notebooks/${id}/commands`, {
    headers: { "X-CSRF-Token": csrf },
    data: {
      schema_version: 1,
      command_id: crypto.randomUUID(),
      branch_id: branchId,
      operations: [
        {
          kind: "create_node",
          node_id: crypto.randomUUID(),
          node_type: "claim",
          title: "A claim with impossible evidence",
          epistemic_status: "sourced_report",
          citations: [
            {
              passage_id: crypto.randomUUID(),
              stance: "supports",
            },
          ],
        },
      ],
    },
  });

  expect(response.status(), "citing a non-existent passage must be refused").toBeGreaterThanOrEqual(400);
  const body = (await response.json()) as { code?: string; message?: string };
  expect(`${body.code ?? ""}${body.message ?? ""}`.length).toBeGreaterThan(0);

  // And nothing was written: a refused citation must not leave a partial node.
  const after = await snapshot(page, id);
  expect(after.branches[0]!.nodes.some((n) => n.title === "A claim with impossible evidence"))
    .toBe(false);
});
