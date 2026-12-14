// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ScenarioLibrary } from "../../src/panels/ScenarioLibrary";
import { useBlueprint } from "../../src/state/blueprint";
import { PanelHost } from "../../src/shell/PanelHost";
import { useWorkspace } from "../../src/state/workspace";

function Harness() {
  return (
    <>
      <button id="open-a" type="button" onClick={() => useWorkspace.getState().openPanel("drill", { invokerId: "open-a" })}>
        open a
      </button>
      <button id="open-b" type="button" onClick={() => useWorkspace.getState().openPanel("export", { invokerId: "open-b" })}>
        open b
      </button>
      <PanelHost
        render={(panel) => (
          <div className="drawer" role="dialog" aria-label={panel.type} id={`panel-${panel.type}`}>
            <button type="button" id={`first-${panel.type}`}>
              first
            </button>
            <button type="button" id={`last-${panel.type}`}>
              last
            </button>
          </div>
        )}
      />
    </>
  );
}

const frame = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

describe("PanelHost", () => {
  // jsdom has no layout, so every element reports a null offsetParent and the
  // trap would see no focusable control; stand in for "rendered".
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetParent");
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetParent", {
      configurable: true,
      get() {
        return (this as HTMLElement).parentElement;
      },
    });
  });
  afterAll(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, "offsetParent", original);
  });
  beforeEach(() => useWorkspace.setState({ panel: null }));
  afterEach(cleanup);

  it("keeps the old board covered until its same-named replacement has opened", async () => {
    const original = useBlueprint.getState();
    const close = vi.fn();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const start = vi.fn(async () => {
      await pending;
      useBlueprint.setState({ blueprintId: "bp_new", title: "Invoice exceptions" });
    });
    useBlueprint.setState({ startPack: start, blueprintId: "bp_old", title: "Invoice exceptions" });
    try {
      const { container } = render(<ScenarioLibrary onClose={close} />);
      const choice = container.querySelector<HTMLButtonElement>("#pack-ap-exception")!;
      fireEvent.click(choice);
      expect(start).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
      expect(choice).toBeDisabled();
      fireEvent.click(choice);
      expect(start).toHaveBeenCalledOnce();
      await act(async () => { finish(); await pending; });
      expect(useBlueprint.getState().blueprintId).toBe("bp_new");
      expect(close).toHaveBeenCalledOnce();
    } finally {
      finish();
      await act(async () => { await pending; });
      cleanup();
      useBlueprint.setState(original, true);
    }
  });

  it("renders a backdrop and the panel only while one is open", async () => {
    const { container } = render(<Harness />);
    expect(container.querySelector(".drawer-backdrop")).toBeNull();
    await userEvent.click(screen.getByText("open a"));
    expect(container.querySelector(".drawer-backdrop")).not.toBeNull();
    expect(container.querySelector("#panel-drill")).not.toBeNull();
  });

  it("opening panel B replaces panel A", async () => {
    const { container } = render(<Harness />);
    await userEvent.click(screen.getByText("open a"));
    act(() => useWorkspace.getState().openPanel("export", { invokerId: "open-b" }));
    expect(container.querySelector("#panel-drill")).toBeNull();
    expect(container.querySelector("#panel-export")).not.toBeNull();
    expect(container.querySelectorAll(".drawer")).toHaveLength(1);
  });

  it("moves focus into the panel, and Escape closes it and returns focus to the invoker", async () => {
    render(<Harness />);
    const invoker = screen.getByText("open a");
    await userEvent.click(invoker);
    await frame();
    expect(document.activeElement?.closest(".drawer")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(useWorkspace.getState().panel).toBeNull();
    expect(document.activeElement).toBe(invoker);
  });

  it("returns focus to the named invoker when focus was on nothing at open", async () => {
    render(<Harness />);
    const invoker = screen.getByText("open b");
    act(() => useWorkspace.getState().openPanel("export", { invokerId: "open-b" }));
    await frame();
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(invoker);
  });

  it("holds Tab and Shift+Tab inside the panel", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText("open a"));
    await frame();
    const first = document.getElementById("first-drill") as HTMLElement;
    const last = document.getElementById("last-drill") as HTMLElement;
    expect(document.activeElement).toBe(first);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(last);
    await userEvent.tab();
    expect(document.activeElement).toBe(first);
  });

  it("clicking the backdrop closes the panel", async () => {
    const { container } = render(<Harness />);
    await userEvent.click(screen.getByText("open a"));
    await userEvent.click(container.querySelector(".drawer-backdrop") as HTMLElement);
    expect(useWorkspace.getState().panel).toBeNull();
  });
});
