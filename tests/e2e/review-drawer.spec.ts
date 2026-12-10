import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * Handbook PROOF-2. Written, not yet run in this environment.
 *
 * The review drawer shows, per destination, whether an item would leave the app.
 * Withdrawing it appends a record that names it, the item then drops out of the
 * markdown, print and provider envelopes, and reinstating is a separate row that
 * does not by itself make it shareable again.
 */
test("withdrawing a source removes it from every outward destination", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id as string;
  const branchId = state.branch.id as string;
  const created = await (
    await page.request.post(`/api/blueprints/${blueprintId}/sources`, {
      data: {
        title: "Drawer note",
        text: "Two of four packets were complete on first pass.",
        share_scope: "shareable",
      },
    })
  ).json();

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-review").click();
  await expect(page.locator("#review-drawer")).toBeVisible();
  await page.locator("#drawer-kind").selectOption("source");
  await page.locator("#drawer-subject").selectOption(created.id);
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "standing");
  await expect(page.locator('[data-destination="provider"]')).toHaveAttribute("data-permitted", "yes");
  await page.locator("#drawer-open-source").click();
  await expect(page.locator("#drawer-source-text")).toContainText("Two of four packets");

  await page.locator("#drawer-actor").fill("Operator");
  await page.locator("#drawer-reason").fill("the buyer asked for it to be removed");
  await page.locator("#drawer-withdraw").click();
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "withdrawn");
  for (const destination of ["markdown", "print", "provider", "clipboard"]) {
    await expect(page.locator(`[data-destination="${destination}"]`)).toHaveAttribute("data-permitted", "no");
  }
  await expect(page.locator("#drawer-withdraw-note")).toContainText("already downloaded");

  for (const destination of ["markdown", "print", "provider"]) {
    const envelope = await (
      await page.request.get(
        `/api/blueprints/${blueprintId}/outward-envelope?destination=${destination}&branch_id=${branchId}`,
      )
    ).json();
    expect(envelope.withdrawn.map((item: { subject_id: string }) => item.subject_id)).toContain(created.id);
    expect(envelope.sources.find((source: { id: string }) => source.id === created.id).scope).toBe("private");
  }

  // The record is append-only: marking it shareable does not undo the withdrawal.
  const refused = await page.request.patch(`/api/sources/${created.id}/share`, {
    data: { share_scope: "shareable" },
  });
  expect(refused.status()).toBe(409);

  await page.locator("#drawer-reason").fill("the buyer agreed again");
  await page.locator("#drawer-reinstate").click();
  await expect(page.locator("#drawer-state")).toHaveAttribute("data-state", "standing");
  await expect(page.locator("#drawer-history li")).toHaveCount(2);
  await expect(page.locator('[data-destination="provider"]')).toHaveAttribute("data-permitted", "no");
});

test("an independent review is somebody else, with the figure and contrary evidence", async ({
  page,
}) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const blueprintId = state.blueprint.id as string;
  const source = await (
    await page.request.post(`/api/blueprints/${blueprintId}/sources`, {
      data: { title: "Release log", text: "Twelve releases; mean handling 12.5 minutes." },
    })
  ).json();
  const definition = await (
    await page.request.post(`/api/blueprints/${blueprintId}/measurement-definitions`, {
      data: {
        definition_key: "drawer_handling",
        kind: "handling_time",
        unit: "minutes",
        direction: "lower_is_better",
        eligible_population: "Exceptions released in the week",
        aggregation: "mean",
        inclusion: "Released cases",
        exclusion: "Escalated cases",
        time_window: "Calendar week",
        missing_data: "exclude_and_report",
        created_by: "Ana Ortiz",
      },
    })
  ).json();
  const trial = await (
    await page.request.post(`/api/blueprints/${blueprintId}/trials`, {
      data: {
        basis: "synthetic_example",
        owner_role: "AP lead",
        question: "Does earlier receipt matching release more exceptions?",
        excluded: "",
        eligible: "Duplicate-flag exceptions",
        sample_rule: "Next consecutive eligible cases",
        prediction: "Clerk minutes fall.",
        rival: "The supplier reply arrives after the cutoff.",
        measures: ["handling"],
        stop_if: "Any unapproved release",
      },
    })
  ).json();
  const measured = await (
    await page.request.post(`/api/trials/${trial.id}/measurements`, {
      data: {
        definition_id: definition.id,
        role: "baseline",
        period_start: "2026-11-01",
        period_end: "2026-11-28",
        quantity: "12.5",
        attribution_limits: "Single site; no comparator",
        sources: [{ source_id: source.id, row_locator: "line 1" }],
        recorded_by: "Ana Ortiz",
        recorded_by_ref: "ana-1",
      },
    })
  ).json();

  // Watch what the accept form actually sends.
  const bodies: Array<Record<string, unknown>> = [];
  await page.route("**/api/blueprints/*/reviews", async (route) => {
    bodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.continue();
  });

  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-review").click();
  await expect(page.locator("#review-drawer")).toBeVisible();
  await page.locator("#drawer-kind").selectOption("trial_measurement");
  await page.locator("#drawer-subject-id").fill(measured.id);
  await expect(page.locator("#drawer-accept")).toBeVisible();
  await page.locator("#drawer-actor").fill("Priya Nair");
  await page.locator("#drawer-reviewer-ref").fill("pn-2");
  await page.locator("#drawer-scope").fill("Week of 2026-11-02, one site");
  await page.locator("#drawer-rationale").fill("Re-ran the export and reproduced the mean.");
  await page.locator("#drawer-reviewer-role").selectOption("independent");
  await page.locator("#drawer-contrary").fill("Two shifts are missing from the export.");
  // An acceptance without the figure the reviewer reproduced is the server's to refuse.
  await page.locator("#drawer-accept-scope").click();
  await expect(page.locator("#drawer-error")).toContainText("records the figure it reproduced");
  expect(bodies).toHaveLength(1);
  expect(bodies[0].reviewer_role).toBe("independent");
  expect(bodies[0].reviewer_ref).toBe("pn-2");
  expect(bodies[0].contrary_evidence).toBe("Two shifts are missing from the export.");
  // The blank reproduction was not filled in on the way out.
  expect("reproduced_quantity" in bodies[0]).toBe(false);

  // The recorder is refused as an independent reviewer; the reference decides it.
  await page.locator("#drawer-actor").fill("Ana Ortiz");
  await page.locator("#drawer-reviewer-ref").fill("ana-1");
  await page.locator("#drawer-reproduced").fill("12.5");
  await page.locator("#drawer-accept-scope").click();
  await expect(page.locator("#drawer-error")).toContainText("must not be the person");
  expect(bodies).toHaveLength(2);
  expect(bodies[1].reviewer_ref).toBe("ana-1");
  expect(bodies[1].reproduced_quantity).toBe("12.5");

  // A different person, with the figure they reproduced, is accepted.
  await page.locator("#drawer-actor").fill("Priya Nair");
  await page.locator("#drawer-reviewer-ref").fill("pn-2");
  await page.locator("#drawer-accept-scope").click();
  await expect(page.locator("#drawer-accept")).toContainText("accepted by Priya Nair");
  expect(bodies).toHaveLength(3);
  expect(bodies[2].reproduced_quantity).toBe("12.5");
  expect(bodies[2].reviewer_ref).toBe("pn-2");

  const reviews = await (
    await page.request.get(
      `/api/blueprints/${blueprintId}/reviews?subject_type=trial_measurement&subject_id=${measured.id}`,
    )
  ).json();
  expect(
    reviews.items.map((item: Record<string, unknown>) => [
      item.reviewer_role,
      item.decision,
      item.value_match,
      item.contrary_evidence,
    ]),
  ).toEqual([["independent", "accepted", true, "Two shifts are missing from the export."]]);
  // The trial state moves only through that path.
  const gate = await (await page.request.get(`/api/trials/${trial.id}/measurements`)).json();
  expect(gate.state).toBe("independently_reviewed");
});

test("a rival is recorded beside the item", async ({ page }) => {
  await openSeed(page);
  const state = await (await page.request.get("/api/state")).json();
  const created = await (
    await page.request.post(`/api/blueprints/${state.blueprint.id}/sources`, {
      data: { title: "Rival note", text: "Reviewer minutes fell in week six.", share_scope: "private" },
    })
  ).json();
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-review").click();
  await page.locator("#drawer-kind").selectOption("source");
  await page.locator("#drawer-subject").selectOption(created.id);
  await page.locator("#drawer-actor").fill("Reviewer");
  await page.locator("#drawer-rival").fill("A quieter week explains the drop.");
  await page.locator("#drawer-distinguishing").fill("Compare the same weeks a year earlier.");
  await page.locator("#drawer-record-rival").click();
  await expect(page.locator("#drawer-rivals")).toContainText("A quieter week explains the drop.");
});
