import { expect, test } from "@playwright/test";
import { openSeed } from "./open";

/**
 * D-72: a friction record is written, saved and read back as a packet.
 *
 * The form refuses to save without a named permitter; with permission it stores
 * the observation and its one information purchase, and the panel renders the
 * server's ranked purchase and the three alternatives. A reload reads the same
 * packet from the API, so the ranking is not React state that vanishes.
 */
test("a friction record saves with permission and reloads with its ranked purchase", async ({
  page,
}) => {
  await openSeed(page);
  await page.locator("#open-friction").click();
  await expect(page.locator("#friction-panel")).toBeVisible();

  await page.locator("#friction-actor").fill("Reviewer on the late packet");
  await page.locator("#friction-case").fill("AP-1042");
  await page.locator("#friction-task").fill("sign the packet after the first-pass check");
  await page
    .locator("#friction-consequence")
    .fill("The packet goes out after the promised cutoff and the buyer notices.");
  await page.locator("#friction-paid-by").fill("The reviewer, in an unpaid evening recovery");
  await page.locator("#friction-source").fill("packet-log@2026-12-10");
  await page.locator("#friction-observed").fill("2026-12-10");
  await page.locator("#friction-type").selectOption("observed");
  await page
    .locator("#friction-rival")
    .fill("Late source files, not the checking step, explain the missed cutoff.");
  await page.locator("#friction-answerer").fill("The intake clerk");
  await page.locator("#friction-cost").fill("20");
  await page
    .locator("#friction-outcomes")
    .fill("documented | 6000 | 1400\nnot documented | 4000 | 0");
  await page.locator("#friction-next").fill("Ask intake for the missing field on the next case.");

  // D-72: no invented friction. Everything but permission is present, so the
  // save is refused for that one reason and no packet appears.
  await page.locator("#friction-save").click();
  await expect(page.locator("#friction-error")).toContainText("Permission is required");
  await expect(page.locator("#friction-ranking")).toHaveCount(0);

  await page.locator("#friction-permitted").fill("The operations lead");
  await page.locator("#friction-save").click();

  await expect(page.locator("#friction-ranking")).toBeVisible();
  await expect(page.locator("#friction-rank-1")).toContainText("Rank 1");
  await expect(page.locator("#friction-rank-1")).toHaveAttribute(
    "data-expected-value-cents",
    "-1160",
  );
  await expect(page.locator("#friction-rank-1")).toContainText("The intake clerk");
  await expect(page.locator("#friction-rank-1")).toContainText("documented: 6000 bps");
  await expect(page.locator("#friction-alternatives [data-kind]")).toHaveCount(3);
  for (const kind of ["upstream_artifact", "human_routing", "ai_assisted"]) {
    await expect(page.locator(`#friction-alternatives [data-kind="${kind}"]`)).toHaveCount(1);
  }
  await expect(page.locator("#friction-alternatives")).toContainText(
    "Route the exception to the owner of AP-1042",
  );
  await expect(page.locator("#friction-saved")).toContainText("permitted by The operations lead");

  // The packet is stored, not React state: a reload and a fresh open read it back.
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible();
  await page.locator("#open-friction").click();
  await expect(page.locator("#friction-panel")).toBeVisible();
  await expect(page.locator("#friction-ranking")).toBeVisible();
  await expect(page.locator("#friction-rank-1")).toContainText("The intake clerk");
  await expect(page.locator("#friction-alternatives [data-kind]")).toHaveCount(3);
  await expect(page.locator("#friction-saved")).toContainText("AP-1042");
});
