// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { APPrediction, APRevisionCard } from "../../src/panels/APPractice";
import { AP_PREDICTIONS, AP_CAUSES, AP_CHECKS, AP_AUTHORITIES, AP_FLIPS, type APExcerpt } from "../../src/domain/apPractice";

const exhibits: APExcerpt[] = (["E1","E2","E3","E4","E5"] as const).map((id) => ({
  id, label: "Source " + id, quote: "Excerpt " + id,
}));
const policy = { version: "ap-release/1", rule: "Resolving a purchase-order mismatch and approving payment are separate duties. Payment requires sign-off by an AP reviewer." } as const;
const byId = (id: string) => document.getElementById(id)!;
const choose = (value: string) => fireEvent.click(document.querySelector<HTMLInputElement>('input[type="radio"][value="' + value + '"]')!);

afterEach(cleanup);

it("asks for one explicit initial explanation without exposing the late evidence", () => {
  const onPredict = vi.fn();
  render(<APPrediction busy={false} problem="" onBack={vi.fn()} onPredict={onPredict} />);
  expect(screen.getAllByRole("radio")).toHaveLength(AP_PREDICTIONS.length);
  expect(document.querySelector("input:checked")).toBeNull();
  expect(document.body.textContent).not.toContain(policy.rule);
  expect(document.body.textContent).not.toMatch(/6 min|5 min|footer|Excerpt E3|deferred|105\.26/);
  fireEvent.click(byId("ap-begin"));
  expect(onPredict).not.toHaveBeenCalled();
  choose(AP_PREDICTIONS[0].value);
  expect(onPredict).not.toHaveBeenCalled();
  fireEvent.click(byId("ap-begin"));
  expect(onPredict).toHaveBeenCalledWith(AP_PREDICTIONS[0].value);
});

it("allows editing before committing the complete revised judgment; never preselects it", () => {
  const submit = vi.fn();
  render(<APRevisionCard prediction={AP_PREDICTIONS[0].value} witnesses={exhibits} policy={policy}
    busy={false} onSubmit={submit} />);
  expect(byId("ap-policy").textContent).toContain(policy.rule);
  expect(byId("ap-reveal").textContent).toContain("Excerpt E3");
  expect(byId("ap-reveal").textContent).not.toMatch(/6 min|5 min|105\.26|supported|wrong answer/i);
  expect(document.querySelector("input:checked")).toBeNull();
  choose(AP_CAUSES[1].value);
  fireEvent.click(byId("ap-next"));
  choose(AP_CHECKS[0].value);
  fireEvent.click(byId("ap-back"));
  expect(document.querySelector<HTMLInputElement>("input:checked")?.value).toBe(AP_CAUSES[1].value);
  choose(AP_CAUSES[0].value);
  fireEvent.click(byId("ap-next"));
  choose(AP_CHECKS[1].value);
  fireEvent.click(byId("ap-next"));
  choose(AP_AUTHORITIES[1].value);
  fireEvent.click(byId("ap-next"));
  choose(AP_FLIPS[0].value);
  expect(submit).not.toHaveBeenCalled();
  fireEvent.click(byId("ap-submit"));
  expect(submit).toHaveBeenCalledOnce();
  expect(submit).toHaveBeenCalledWith({ cause: AP_CAUSES[0].value, check: AP_CHECKS[1].value,
    authority: AP_AUTHORITIES[1].value, flip: AP_FLIPS[0].value });
});

it("never asks for a release decision without a verified practice policy", () => {
  render(<APRevisionCard prediction="cannot_tell" witnesses={exhibits} busy={false} onSubmit={vi.fn()} />);
  expect(screen.getByRole("alert").textContent).toMatch(/policy/i);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(document.body.textContent).not.toContain(policy.rule);
});

it("withholds a partial or unavailable packet instead of suggesting an answer", () => {
  render(<APRevisionCard prediction={AP_PREDICTIONS[1].value} witnesses={exhibits.slice(0, 4)}
    busy={false} onSubmit={vi.fn()} />);
  expect(screen.getByRole("alert").textContent).toMatch(/unavailable/i);
  expect(screen.queryByRole("radio")).toBeNull();
  expect(document.body.textContent).not.toContain("Excerpt E3");
});
