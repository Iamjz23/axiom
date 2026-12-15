// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { useDerived } from "../../src/state/derived";
import { primaryPool } from "../../src/domain/telemetry";
import { useProbe } from "../../src/panels/Probe";

const { nodes, edges, requestedUnits } = fromGraphPayload(ap.graph as GraphPayload);
function Harness({ cards = nodes, revision = 3, masked = false, saved = false, whatIf = false }: {
  cards?: typeof nodes; revision?: number; masked?: boolean; saved?: boolean; whatIf?: boolean;
}) {
  const derived = useDerived(cards, edges, requestedUnits);
  const probe = useProbe({ nodes: cards, edges, derived, branchId: "branch", revision,
    saved, whatIf, masked, disabled: false, sessionKey: "branch:" + revision, meta: null });
  return <>
    <button onClick={() => probe.openAt("ap-reviewer")} disabled={!probe.canOpen("ap-reviewer")}>Review</button>
    <button onClick={() => probe.openAt("ap-demand")}>Demand</button>
    {probe.controls}
    <span data-testid="source">{primaryPool(derived)?.load}</span>
    {probe.preview && <span data-testid="preview">{primaryPool(probe.preview.derived)?.load}</span>}
    {probe.highlight && <span data-testid="jam">{probe.highlight.jamId}</span>}
  </>;
}

const element = (name: string) => document.getElementById("probe-" + name) as HTMLButtonElement;
const chip = (kind: string) => document.querySelector<HTMLButtonElement>('[data-fault-kind="' + kind + '"]')!;
const open = () => fireEvent.click(screen.getByText("Review"));
const inject = () => fireEvent.click(element("inject"));
const list = (pins: unknown[] = []) => Response.json({ branch_id: "branch", base_rev: 3, pins, stale_count: 0 });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Probe rail", () => {
  it("starts with one fault, distinguishes selection from injection, and closes without editing the board", () => {
    render(<Harness />);
    screen.getByText("Review").focus();
    open();
    expect(chip("half_capacity").getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByTestId("preview")).toBeNull();
    inject();
    expect(screen.getByTestId("preview").textContent).toBe("210.53%");
    expect(screen.getByTestId("jam").textContent).toBe("ap-exception");
    expect(screen.getByTestId("source").textContent).toBe("105.26%");
    fireEvent.click(chip("reviewer_absent"));
    expect(screen.getByTestId("preview").textContent).toBe("No capacity");
    fireEvent.click(chip("malformed_capacity"));
    expect(screen.queryByTestId("preview")).toBeNull();
    expect(element("result").textContent).toMatch(/refused/i);
    fireEvent.keyDown(element("close"), { key: "Escape" });
    expect(document.getElementById("studio-probe")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("Review"));
  });

  it("requires explicit stacking, preserves order and rejects a second fault on the same pool", () => {
    render(<Harness />);
    open();
    inject();
    fireEvent.click(element("stack"));
    expect(chip("reviewer_absent").disabled).toBe(true);
    fireEvent.click(screen.getByText("Demand"));
    fireEvent.click(chip("load_40"));
    expect(document.getElementById("studio-probe")?.dataset.probeSize).toBe("2");
    expect(element("result").textContent).toContain("5 deferred");
    expect(screen.getByTestId("source").textContent).toBe("105.26%");
  });

  it("keeps a preview through drag, clears it on semantic edits, revision changes or masking", () => {
    const { rerender } = render(<Harness />);
    open(); inject();
    rerender(<Harness cards={nodes.map((n) => ({ ...n, position: { x: 12, y: 4 } }))} />);
    expect(screen.getByTestId("preview").textContent).toBe("210.53%");
    rerender(<Harness cards={nodes.map((n) => n.id === "ap-reviewer" ? { ...n, data: { ...n.data, availableSeconds: 1200 } } : n)} />);
    expect(screen.queryByTestId("preview")).toBeNull();
    open(); inject();
    rerender(<Harness revision={4} />);
    expect(screen.queryByTestId("preview")).toBeNull();
    open(); inject();
    rerender(<Harness revision={4} masked />);
    expect(document.getElementById("studio-probe")).toBeNull();
    expect(screen.queryByTestId("preview")).toBeNull();
  });

  it("never fetches pins or persists on a What-If layer or unsaved branch", () => {
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    const { rerender } = render(<Harness />);
    open(); inject();
    expect(element("pin").disabled).toBe(true);
    rerender(<Harness saved whatIf />);
    open(); inject();
    expect(element("pin").disabled).toBe(true);
    expect(request).not.toHaveBeenCalled();
  });

  it("stores a sanitized recipe only after injection and replays against this saved revision", async () => {
    const pins: unknown[] = [];
    const request = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") return list(pins);
      const body = JSON.parse(String(init.body));
      const pin = { id: "pin-1", branch_id: "branch", ...body };
      pins.push(pin);
      return Response.json(pin, { status: 201 });
    });
    vi.stubGlobal("fetch", request);
    render(<Harness saved />);
    open();
    expect(element("pin").disabled).toBe(true);
    inject();
    await waitFor(() => expect(element("pin").disabled).toBe(false));
    fireEvent.click(element("pin"));
    await waitFor(() => expect(element("pin").textContent).toMatch(/pinned/i));
    expect(pins).toHaveLength(1);
    expect(JSON.stringify(pins)).not.toMatch(/graph|ledger|trace|classification|source|charged/);
    fireEvent.click(element("close"));
    open();
    await waitFor(() => expect((document.getElementById("probe-pins") as HTMLSelectElement).options.length).toBe(2));
    fireEvent.change(element("pins"), { target: { value: "1" } });
    expect(screen.getByTestId("preview").textContent).toBe("210.53%");
  });

  it("never calls an unrelated recipe pinned just because it echoes this digest", async () => {
    let unrelated: unknown;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "GET") return list(unrelated ? [unrelated] : []);
      const body = JSON.parse(String(init.body));
      const pin = { id: "saved", branch_id: "branch", ...body };
      unrelated = { ...pin, faults: [{ kind: "reviewer_absent", node_id: "ap-reviewer" }] };
      return Response.json(pin, { status: 201 });
    }));
    render(<Harness saved />);
    open(); inject();
    await waitFor(() => expect(element("pin").disabled).toBe(false));
    fireEvent.click(element("pin"));
    await waitFor(() => expect(element("pin").textContent).toBe("Pinned"));
    fireEvent.click(element("close"));
    open(); inject();
    await waitFor(() => expect(element("pins").disabled).toBe(false));
    expect(element("pin").textContent).not.toBe("Pinned");
    fireEvent.change(element("pins"), { target: { value: "1" } });
    expect(screen.queryByTestId("preview")).toBeNull();
    expect(screen.getByText(/Replay mismatch/)).toBeTruthy();
  });

  it("ignores a pending read when the branch changes", async () => {
    let settle!: (response: Response) => void;
    const request = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>((done) => { settle = done; }));
    vi.stubGlobal("fetch", request);
    const { rerender } = render(<Harness saved />);
    open();
    rerender(<Harness saved revision={4} />);
    expect(request.mock.calls[0][1].signal?.aborted).toBe(true);
    await act(async () => { settle(list()); });
    expect(document.getElementById("studio-probe")).toBeNull();
  });
});
