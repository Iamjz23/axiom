// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InputOrigin } from "../../src/inspector/InputOrigin";
import type { BoardNode } from "../../src/domain/types";

afterEach(cleanup);
it.each([
  ["process",{ activeSeconds:360, provenance:{activeSeconds:"disputed"} },"Active time · 6 min","Disputed","field-active-minutes"],
  ["process",{ activeSeconds:331 },"Active time · 331 s","Origin unverified","field-active-minutes"],
  ["constraint",{ availableSeconds:null },"Weekly capacity · Unknown","Missing input","field-available-minutes"],
  ["demand",{ requestedUnits:0, provenance:{requestedUnits:"assumed"} },"Weekly volume · 0","Assumed","field-prov-requestedUnits"],
  ["economics",{ fixedWeeklyCents:250 },"Fixed weekly cost · USD 2.5","Origin unverified","field-fixed"],
  ["decision",{ observedCases:[{id:"PRIVATE",route:"exception"}],provenance:{observedCases:"observed"} },"Ordered cases · 1","Marked observed","field-split-observed"],
] as const)("shows an exact input and a local jump for %s", (family, data, label, basis, field) => {
  const inspect = vi.fn();
  const node = {id:"n",data:{family, ...data}} as BoardNode;
  render(<InputOrigin node={node} currency="USD" meta={null} onInspect={inspect} />);
  const button = screen.getByRole("button");
  expect(button.textContent).toContain(label);
  expect(button.textContent).toContain(basis);
  expect(button.textContent).not.toContain("PRIVATE");
  fireEvent.click(button);
  expect(inspect).toHaveBeenCalledWith(field);
});
