// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { useWorkspace } from "../../src/state/workspace";

describe("workspace store: layer and pending connection", () => {
  beforeEach(() => {
    useWorkspace.setState({ layer: "work", pendingConnection: null });
  });

  it("starts on the Work layer and switches without touching a saved graph", () => {
    expect(useWorkspace.getState().layer).toBe("work");
    useWorkspace.getState().setLayer("decision");
    expect(useWorkspace.getState().layer).toBe("decision");
    useWorkspace.getState().setLayer("money");
    expect(useWorkspace.getState().layer).toBe("money");
  });

  it("holds one pending pin at a time and clears it", () => {
    const pin = {
      nodeId: "demand",
      handle: "volume_out",
      title: "Shelf-label orders",
      relation: "flows_to" as const,
      direction: "out" as const,
    };
    useWorkspace.getState().startPendingConnection(pin);
    expect(useWorkspace.getState().pendingConnection).toEqual(pin);
    useWorkspace.getState().clearPendingConnection();
    expect(useWorkspace.getState().pendingConnection).toBeNull();
  });
});

describe("workspace store: one active panel", () => {
  beforeEach(() => {
    useWorkspace.setState({ panel: null });
    document.body.innerHTML = "";
  });

  it("starts with no panel open", () => {
    expect(useWorkspace.getState().panel).toBeNull();
  });

  it("opens a panel with its type, target and invoker", () => {
    useWorkspace.getState().openPanel("trace", { targetId: "print", invokerId: "open-trace" });
    expect(useWorkspace.getState().panel).toEqual({
      type: "trace",
      targetId: "print",
      invokerId: "open-trace",
    });
  });

  it("opening a second panel replaces the first", () => {
    const { openPanel } = useWorkspace.getState();
    openPanel("drill", { invokerId: "open-drill" });
    openPanel("export", { invokerId: "open-export" });
    expect(useWorkspace.getState().panel).toEqual({ type: "export", invokerId: "open-export" });
  });

  it("closePanel clears the panel", () => {
    useWorkspace.getState().openPanel("sources", { invokerId: "open-sources" });
    useWorkspace.getState().closePanel();
    expect(useWorkspace.getState().panel).toBeNull();
  });

  it("a typed close leaves a different, newer panel alone", () => {
    const { openPanel, closePanel } = useWorkspace.getState();
    openPanel("templates", { invokerId: "open-actions" });
    openPanel("drill");
    // The first panel's late onClose must not close the panel that replaced it.
    closePanel("templates");
    expect(useWorkspace.getState().panel?.type).toBe("drill");
    closePanel("drill");
    expect(useWorkspace.getState().panel).toBeNull();
  });

  it("takes the invoker from the focused control when none is named", () => {
    const button = document.createElement("button");
    button.id = "open-register";
    document.body.append(button);
    button.focus();
    useWorkspace.getState().openPanel("register");
    expect(useWorkspace.getState().panel?.invokerId).toBe("open-register");
  });

  it("records no invoker when focus is on nothing with an id", () => {
    useWorkspace.getState().openPanel("register");
    expect(useWorkspace.getState().panel?.invokerId).toBeNull();
  });

  it("an explicit null invoker is kept, not replaced by the focused control", () => {
    const button = document.createElement("button");
    button.id = "somewhere";
    document.body.append(button);
    button.focus();
    useWorkspace.getState().openPanel("register", { invokerId: null });
    expect(useWorkspace.getState().panel?.invokerId).toBeNull();
  });

  it("reopening the same panel is a replacement, not a second panel", () => {
    const { openPanel } = useWorkspace.getState();
    openPanel("sources", { invokerId: "open-sources", targetId: "a" });
    openPanel("sources", { invokerId: "open-sources", targetId: "b" });
    expect(useWorkspace.getState().panel?.targetId).toBe("b");
  });
});
