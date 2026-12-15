import { useState } from "react";
import { isPracticeOriginal, useBlueprint } from "../state/blueprint";

export function WhatIfBar({ locked = false }: { locked?: boolean }) {
  const practice = useBlueprint(isPracticeOriginal);
  const layer = useBlueprint((s) => s.whatIf);
  const save = useBlueprint((s) => s.saveWhatIf);
  const revert = useBlueprint((s) => s.revertWhatIf);
  const [error, setError] = useState("");
  if (!layer) return null;
  const saving = layer.status === "saving";
  const retry = layer.status === "error";
  return (
    <section id="what-if" aria-label="What-If preview" aria-busy={saving}>
      <strong role="status">Simulating What-If</strong>
      <span>{practice ? "Practice original" : "Ground Truth"} is unchanged.</span>
      {!layer.recoverable && <span>Keep this tab open until you save.</span>}
      {(layer.error || error) && <span role="alert">{layer.error || error}</span>}
      <button type="button" id="what-if-revert" disabled={saving || locked} onClick={revert}>Revert to {practice ? "original" : "Ground Truth"}</button>
      <button type="button" id="what-if-save" disabled={saving || locked || layer.modifiedNodeIds.length === 0}
        onClick={() => {
          setError("");
          void save().catch((problem) => setError(problem instanceof Error ? problem.message : "The variant was not saved."));
        }}>{saving ? "Saving…" : retry ? "Retry Save" : "Save as Variant Branch"}</button>
    </section>
  );
}
