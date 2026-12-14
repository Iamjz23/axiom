// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SaveRecovery } from "../../src/shell/SaveRecovery";
import { useBlueprint } from "../../src/state/blueprint";

const original = useBlueprint.getState();
beforeEach(() => useBlueprint.setState({
  branchId:"br_active", saveState:"conflict", rev:2, conflictRev:5,
  saveError:"PRIVATE", saveUnconfirmed:false, retrySave:vi.fn().mockResolvedValue(undefined),
  reloadSaved:vi.fn().mockResolvedValue(undefined),
}));
afterEach(() => { cleanup(); useBlueprint.setState(original); });

it.each([{groundTruthBranchId:"br_active"}, {practiceBranchId:"br_active"},
  {conflictRev:null}, {conflictRev:1}, {deletingBranchId:"br_active"}])(
  "never shows a replacement option for a protected, changing, or unverified revision %j", flags => {
    useBlueprint.setState(flags);
    render(<SaveRecovery />);
    expect(screen.queryByText(/keep my draft|retry|replace/i)).toBeNull();
    expect(screen.getByRole("button",{name:"Discard draft and reload"})).toBeTruthy();
    expect(screen.getByRole("alert").textContent).not.toContain("PRIVATE");
  });

it("a conflict needs an explicit replacement for one revision; cancel sends nothing", () => {
  render(<SaveRecovery />);
  fireEvent.click(screen.getByRole("button",{name:"Keep my draft"}));
  expect(screen.getByRole("button",{name:"Replace revision 5"})).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(screen.queryByText("Replace revision 5")).toBeNull();
  expect(useBlueprint.getState().retrySave).not.toHaveBeenCalled();
  expect(useBlueprint.getState().reloadSaved).not.toHaveBeenCalled();
});

it("reports a failed acknowledgment as unconfirmed, never as a known rejection", () => {
  useBlueprint.setState({saveState:"error", conflictRev:null, saveUnconfirmed:true});
  render(<SaveRecovery />);
  expect(screen.getByRole("alert").textContent).toContain("Last confirmed: revision 2");
  expect(screen.getByRole("button",{name:"Retry same save"})).toBeTruthy();
  expect(screen.queryByText(/replace|PRIVATE/i)).toBeNull();
});
