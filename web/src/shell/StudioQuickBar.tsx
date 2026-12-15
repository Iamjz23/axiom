import { useState } from "react";
import { branchCurrency } from "../domain/format";
import { quickBarLocks, quickBarValues, type QuickBarInput } from "../domain/studio";
import { useBlueprint } from "../state/blueprint";

type Key = keyof QuickBarInput;
const fields: [Key, string, string][] = [
  ["volume", "Volume", "quick-volume"],
  ["teamSize", "Team Size", "quick-team"],
  ["priceCents", "Price", "quick-price"],
];

/** Price in major units. No exponents, coercion of blank to zero or float rounding. */
function parse(key: Key, text: string): number | null {
  const value = text.trim();
  if (key !== "priceCents") {
    if (!/^\d+$/.test(value)) throw new Error("Enter a whole number of cases or team members.");
    return Number(value);
  }
  if (!value) return null;
  if (!/^\d{1,11}(\.\d{0,2})?$/.test(value)) throw new Error("Use up to two decimal places, or clear Price for unknown.");
  const [whole, cents = ""] = value.split(".");
  return Number(BigInt(whole) * 100n + BigInt(cents.padEnd(2, "0")));
}

export function StudioQuickBar({ frozen, disabled, onCommit, probing = false, synthesizing = false }: {
  frozen: boolean; disabled: boolean; onCommit: () => void; probing?: boolean; synthesizing?: boolean;
}) {
  const nodes = useBlueprint((s) => s.nodes);
  const meta = useBlueprint((s) => s.studioMeta);
  const apply = useBlueprint((s) => s.applyQuickBar);
  const [edit, setEdit] = useState<{ key: Key; text: string } | null>(null);
  const [error, setError] = useState("");
  const [reason, setReason] = useState("");
  const values = quickBarValues(nodes, meta);
  const locks = quickBarLocks(nodes, meta);
  const assumed = meta && Object.values(meta.confidence).some((node) =>
    Object.values(node).some((input) => input.kind === "base_rate"));
  const commit = (key: Key) => {
    if (edit?.key !== key || disabled || locks[key]) return;
    try {
      const next = parse(key, edit.text);
      if (next !== values[key]) {
        apply({ [key]: next });
        onCommit();
      }
      setError("");
      setEdit(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Check the input.");
    }
  };
  return (
    <div id="studio-quick-bar" role="group" aria-label="Quick inputs">
      {synthesizing ? <span className="studio-truth">Baseline</span> : probing ? <span className="studio-truth">Before fault</span> : frozen ? <span className="studio-truth" title="Editing a number previews a What-If. The original is locked.">{meta?.practice ? "Practice · original" : "Ground Truth"}</span> :
        assumed ? <span className="studio-assumed" title="Inputs include editable industry assumptions, not measurements.">Assumed</span> : null}
      {fields.map(([key, label, id]) => {
        const lock = probing || synthesizing ? "Close the preview to edit the model." : disabled ? "Resolve the pending changes before editing." : locks[key];
        const value = values[key];
        const shown = value == null ? "" : key === "priceCents" ? (value / 100).toFixed(2) : String(value);
        return <label htmlFor={id} key={key} title={lock} className={lock ? "quick-locked" : ""}>
          {label}{key === "priceCents" && <small>{branchCurrency(nodes)}</small>}
          <input id={id} type="text" aria-label={label} inputMode={key === "priceCents" ? "decimal" : "numeric"}
            maxLength={14} readOnly={!!lock} aria-description={lock}
            onFocus={() => setReason(lock ?? "")}
            placeholder={lock && !probing && !synthesizing ? "Locked" : "Unknown"} value={edit?.key === key ? edit.text : shown}
            onChange={(e) => { setError(""); setEdit({ key, text: e.target.value }); }}
            onBlur={() => { setReason(""); commit(key); }}
            onKeyDown={(e) => {
              if (e.key === "Enter") { e.preventDefault(); commit(key); }
              if (e.key === "Escape") { e.stopPropagation(); setEdit(null); setError(""); }
            }} />
        </label>;
      })}
      {(error || reason) && <span className="studio-input-notice" role={error ? "alert" : "status"}>{error || reason}</span>}
    </div>
  );
}
