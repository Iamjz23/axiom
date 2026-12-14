import { useEffect, type ReactNode } from "react";
import { useWorkspace, type ActivePanel } from "../state/workspace";

/**
 * Hosts the one active panel (UX-02): the backdrop, the focus trap, Escape, and
 * the return of focus to the control that opened it. What a panel looks like is
 * the caller's `render`; when and how it holds focus lives here.
 */
export function PanelHost({ render }: { render: (panel: ActivePanel) => ReactNode }) {
  const panel = useWorkspace((state) => state.panel);
  const closePanel = useWorkspace((state) => state.closePanel);
  const key = panel ? `${panel.type}:${panel.targetId ?? ""}` : null;

  useEffect(() => {
    if (!key) return;
    const previous = document.activeElement as HTMLElement | null;
    const invokerId = useWorkspace.getState().panel?.invokerId ?? null;
    const findPanel = () => {
      const panels = Array.from(document.querySelectorAll<HTMLElement>(".drawer"));
      return panels.at(-1) ?? null;
    };
    const focusables = () => {
      const found = findPanel();
      if (!found) return { panel: null, items: [] as HTMLElement[] };
      const items = Array.from(
        found.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.offsetParent !== null);
      return { panel: found, items };
    };
    const focusFirst = () => {
      const { panel: found, items } = focusables();
      if (!found) return;
      if (!found.hasAttribute("tabindex")) found.tabIndex = -1;
      (items[0] ?? found).focus();
    };
    // The drawer is rendered in this same commit; wait one frame for it.
    const frame = window.requestAnimationFrame(focusFirst);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePanel();
        return;
      }
      if (event.key !== "Tab") return;
      const { panel: found, items } = focusables();
      if (!found) return;
      if (items.length === 0) {
        event.preventDefault();
        found.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (!found.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey);
      // The element that had focus when the panel opened; the invoker the
      // descriptor names is the fallback when focus was on nothing (a browser
      // that does not focus a clicked button) or that element has gone.
      const invoker = invokerId ? document.getElementById(invokerId) : null;
      // When a sheet (e.g. the Injector) handed off to a drawer it may have
      // closed already. Never restore focus to a hidden or detached control.
      // Focusability is a browser decision, not a box measurement: a fixed
      // invoker can have no offsetParent. Fall through if focus was refused.
      const fallback = document.getElementById("studio-target") ?? document.getElementById("studio-prompt");
      for (const target of [previous, invoker, fallback]) {
        if (!target || target === document.body || !target.isConnected ||
            target.closest("[hidden], [inert], dialog:not([open])")) continue;
        target.focus();
        if (document.activeElement === target) break;
      }
    };
    // The panel content can change while open; re-run only when the panel
    // identity changes, so typing does not steal focus.
  }, [key, closePanel]);

  if (!panel) return null;
  return (
    <>
      <div className="drawer-backdrop" aria-hidden="true" onClick={() => closePanel()} />
      {render(panel)}
    </>
  );
}
