import { useState } from "react";
import { assistWithReview } from "../domain/presets";
import { useBlueprint } from "../state/blueprint";

/**
 * T11's five local actions, labelled Template. They exercise the same response
 * shapes the provider will later fill in, but every word and number here is
 * local. Re-Wire applies as a child branch; nothing touches the current one.
 */
export function TemplatePanel({
  onClose,
  onDrill,
  onBattleCard,
}: {
  onClose: () => void;
  onDrill: () => void;
  onBattleCard: () => void;
}) {
  const nodes = useBlueprint((state) => state.nodes);
  const forkCurrent = useBlueprint((state) => state.forkCurrent);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const demand = nodes.find((node) => node.data.family === "demand");
  const economics = nodes.find((node) => node.data.family === "economics");
  const process = nodes.find((node) => node.data.family === "process");

  const deconstruct = () => {
    const steps = nodes
      .filter((node) => node.data.family === "process")
      .map((node) => node.data.title)
      .join(" → ");
    setPreview(
      [
        "Origin: Template (no provider call).",
        `Payer: ${demand?.data.actor ?? "unknown"}`,
        `Steps: ${steps || "no process yet"}`,
        `Outcome: ${economics?.data.title ?? "unknown"}`,
        "Open question: which request misses the promised cutoff first?",
        "Evidence: none attached by the template; the operator must select an excerpt.",
      ].join("\n"),
    );
  };

  const challenge = () => {
    setPreview(
      [
        "Origin: Template (no provider call).",
        "Rival: the arrival of late or incomplete files explains the queue, not the checking step.",
        "Prediction: late arrivals cluster after the promised cutoff.",
        "Question: for the last order that missed dispatch, when did the final file and approval arrive?",
        "Failure if ignored: faster checking could leave dispatch times unchanged.",
      ].join("\n"),
    );
  };

  const rewire = () => {
    const before = process?.data.activeSeconds ?? null;
    const after = before === null ? null : Math.max(60, before - 120);
    setPreview(
      [
        "Origin: Template (no provider call).",
        `Preset: structured intake on “${process?.data.title ?? "the first step"}”.`,
        `Change: activeSeconds ${before ?? "unknown"} → ${after ?? "unknown"}.`,
        "New burden: the buyer must supply dimensions before submitting.",
        "Risk: abandonment may rise for irregular jobs.",
        "Falsifier: time consecutive eligible orders, including incomplete forms.",
      ].join("\n"),
    );
  };

  const applyRewire = async () => {
    if (!process) return;
    setBusy(true);
    try {
      const child = await forkCurrent("Template: structured intake");
      if (!child) return;
      const state = useBlueprint.getState();
      const current = state.nodes.find((node) => node.id === process.id);
      if (!current) return;
      updateNodeData(current.id, {
        activeSeconds: Math.max(60, (current.data.activeSeconds ?? 600) - 120),
      });
      setPreview("Applied on a new child branch. The parent baseline is unchanged.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Local action templates" id="template-panel">      <header className="drawer__head">
        <h2>Templates</h2>
        <span className="chip chip--fixture">Local</span>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <div className="template-grid">
          <button id="template-deconstruct" type="button" className="button button--quiet" onClick={deconstruct}>
            Deconstruct
          </button>
          <button id="template-challenge" type="button" className="button button--quiet" onClick={challenge}>
            Challenge
          </button>
          <button id="template-rewire" type="button" className="button button--quiet" onClick={rewire}>
            Re-Wire
          </button>
          <button
            id="template-drill"
            type="button"
            className="button button--quiet"
            onClick={() => {
              onClose();
              onDrill();
            }}
          >
            Drill Me
          </button>
          <button
            id="template-battle"
            type="button"
            className="button button--quiet"
            onClick={() => {
              onClose();
              onBattleCard();
            }}
          >
            Battle Card
          </button>
          <button
            id="template-assist"
            type="button"
            className="button button--quiet"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const child = await forkCurrent("Template: assist with review");
                if (!child) return;
                const state = useBlueprint.getState();
                const preset = assistWithReview(
                  state.nodes,
                  state.edges,
                  state.nextNodeNumber,
                );
                state.applyGraph(preset);
                setPreview(
                  "Assist with review applied on a new child: machine extraction and human review in the shared pool.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            Assist preset
          </button>
        </div>
        {preview && (
          <pre id="template-preview" className="template-preview">
            {preview}
          </pre>
        )}
        {preview?.includes("Change:") && (
          <button id="apply-rewire" type="button" className="button" disabled={busy} onClick={() => void applyRewire()}>
            Apply as child branch
          </button>
        )}
        <p className="hint">
          This is the local five-action hub: every preview is a template, not a model call. The
          separate <strong>AI actions</strong> drawer runs the three provider-backed routes; Drill
          and Battle Card stay in their own views. A template never writes a saved change without
          an explicit Apply, and Apply always creates a child.
        </p>
      </section>
    </div>
  );
}
