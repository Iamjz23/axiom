// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ClaimCheck } from "../../src/panels/ClaimCheck";
import { checkEvidence, type EvidenceCheck } from "../../src/api/evidenceCheck";
import type { BoardNode, BoardEdge } from "../../src/domain/types";

vi.mock("../../src/api/evidenceCheck", () => ({ checkEvidence: vi.fn() }));
const run = vi.mocked(checkEvidence);
const nodes: BoardNode[] = ["step", "step2", "first", "second", "unattached"].map((id, i) => ({
  id, position: { x: i, y: 0 }, type: "card",
  data: { family: i < 2 ? "process" : "evidence", title: "SECRET " + id, quote: "SECRET" },
}));
const edges: BoardEdge[] = [["first","step"],["second","step"],["first","step2"]].map(([source, target]) =>
  ({ id: source + target, relation: "attaches_evidence", source, target }));
const props = { nodes, edges, selectedId: "step", branchId: "branch", revision: 6, onLocate: vi.fn() };
const result: EvidenceCheck = {
  version: "evidence-check/1", status: "counterevidence", receipt: "opaque", limits: [],
  items: [
    { claim_id: "first", relation: "insufficient", anchor: "located", basis: "unreviewed", reason_code: "unreviewed" },
    { claim_id: "second", relation: "contradicts", anchor: "located", basis: "recorded_review", reason_code: "review_contradicts" },
  ], next_check: { question: "Which record differs?", answerable_by: "Owner", answer_that_changes: "Different record" },
};
const choose = (n = "1") => fireEvent.change(screen.getByRole("combobox"), {target:{value:n}});
const check = () => fireEvent.click(screen.getByRole("button", {name:"Check this claim"}));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("requires a real attached pair and an explicit request; separates location from opposition", async () => {
  run.mockResolvedValueOnce(result);
  render(<ClaimCheck {...props} />);
  expect(screen.getAllByRole("option")).toHaveLength(3);
  check();
  choose();
  expect(run).not.toHaveBeenCalled();
  check();
  expect(await screen.findByText("Which record differs?")).toBeTruthy();
  expect(run.mock.calls[0][0]).toMatchObject({branchId:"branch", baseRev:6, targetId:"step", claimId:"first"});
  expect(document.body.textContent).toContain("Quote located");
  expect(document.body.textContent).toContain("Recorded disagreement");
  expect(document.body.textContent).not.toMatch(/SECRET|opaque|proof of support/i);
  fireEvent.click(screen.getByRole("button", {name:"Inspect claim 2"}));
  expect(props.onLocate).toHaveBeenCalledWith("second");
});

it("keeps the chosen attachment across hydration but never retains a permission-bound result", async () => {
  const {rerender} = render(<ClaimCheck {...props} />);
  choose("2");
  rerender(<ClaimCheck {...props} generation="arrived" sources={[]} />);
  const choice = screen.getByRole("combobox");
  expect(choice).toHaveValue("2");
  run.mockImplementationOnce(() => new Promise(()=>{}));
  check();
  expect(run.mock.calls[0][0]).toMatchObject({claimId:"second",targetId:"step"});
  rerender(<ClaimCheck {...props} generation="arrived" sources={[]} />);
  expect(run.mock.calls[0][1]?.aborted).toBe(true);
  expect(choice).toHaveValue("2");
  // The selected claim must be the leading item of the API response.
  run.mockResolvedValueOnce({ ...result, items: [...result.items].reverse() });
  check();
  await screen.findByText("Which record differs?");
  rerender(<ClaimCheck {...props} generation="withdrawn" sources={[]} />);
  expect(screen.queryByText("Which record differs?")).toBeNull();
  expect(run).toHaveBeenCalledTimes(2);
  expect(choice).toHaveValue("");
  // A different ordinal mapping or revision must force a fresh choice.
  choose("2");
  rerender(<ClaimCheck {...props} generation="withdrawn" edges={[...edges].reverse()} />);
  expect(choice).toHaveValue("");
  choose("1");
  rerender(<ClaimCheck {...props} generation="withdrawn" edges={[...edges].reverse()} revision={7} />);
  expect(choice).toHaveValue("");
  choose("1");
  rerender(<ClaimCheck {...props} generation="withdrawn" edges={[...edges].reverse()} revision={7} branchId="other" />);
  expect(choice).toHaveValue("");
});

it("lets a selected claim choose among attached processes, never an inferred target", async () => {
  run.mockRejectedValueOnce(new Error("SECRET"));
  render(<ClaimCheck {...props} selectedId="first" />);
  choose("2"); check();
  expect(run.mock.calls[0][0]).toMatchObject({claimId:"first",targetId:"step2"});
  expect((await screen.findByRole("alert")).textContent).toMatch(/unavailable/i);
  expect(document.body.textContent).not.toMatch(/SECRET/);
});

it("withdraws on choice, revision or graph change and drops delayed results", async () => {
  let resolve!: (v:EvidenceCheck)=>void;
  run.mockImplementationOnce(() => new Promise(done => {resolve = done;}));
  const {rerender} = render(<ClaimCheck {...props} />);
  choose(); check();
  choose("2");
  expect(run.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => resolve(result));
  expect(screen.queryByText("Which record differs?")).toBeNull();
  choose();
  run.mockResolvedValueOnce(result);
  check();
  expect(await screen.findByText("Which record differs?")).toBeTruthy();
  rerender(<ClaimCheck {...props} revision={7} />);
  expect(screen.queryByText("Which record differs?")).toBeNull();
  rerender(<ClaimCheck {...props} edges={[]} />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("does not promote an unreviewed located quote, and cancels recheck on Escape", async () => {
  run.mockResolvedValueOnce({...result, items: result.items.slice(0,1), status:"insufficient"});
  const {container} = render(<ClaimCheck {...props} />);
  choose(); check();
  await screen.findByText("Which record differs?");
  expect(document.body.textContent).toContain("Not enough evidence");
  expect(document.body.textContent).not.toMatch(/recorded support/i);
  run.mockImplementationOnce(() => new Promise(()=>{}));
  fireEvent.click(screen.getByRole("button", {name:"Recheck"}));
  expect(run.mock.calls[1][0]).toMatchObject({expectedReceipt:"opaque"});
  fireEvent.keyDown(container.querySelector("#claim-check")!, {key:"Escape"});
  expect(run.mock.calls[1][1]?.aborted).toBe(true);
  expect(screen.queryByText("Which record differs?")).toBeNull();
});

it("rejects unrelated claim IDs in the server result without rendering a stale judgement", async () => {
  run.mockResolvedValueOnce({...result, items:[result.items[0],{...result.items[1],claim_id:"unattached"}]});
  render(<ClaimCheck {...props} />);
  choose(); check();
  await screen.findByRole("alert");
  expect(document.body.textContent).not.toContain("Which record differs?");
});
