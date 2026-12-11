import { useCallback, useEffect, useState } from "react";
import {
  createDefinition,
  listDefinitions,
  listMeasurements,
  listReviews,
  recordMeasurement,
  type Measurement,
  type MeasurementDefinition,
  type ReviewRow,
} from "../api/artifacts";
import { api } from "../api/client";
import { measurementBody, measurementProblem, type MeasurementDraft } from "../domain/fieldForms";
import { useBlueprint } from "../state/blueprint";
import { Fieldset, SelectField, TextField } from "./fieldForm";

/**
 * W9 / G5: a typed measurement of one trial. The free-text observation box stays a historical report
 * and is never read as a figure; this form records the figure itself as a numerator over a denominator
 * for a named definition, with the source and the row it comes from and the day it was observed. Only a
 * typed measurement can be verified: an independent reviewer reproduces the two numbers, and the server
 * compares them with the recorded ones. It posts to the existing definitions and measurements routes.
 */
export function TrialMeasurementForm({ trialId }: { trialId: string }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const sources = useBlueprint((state) => state.sources);
  const [definitions, setDefinitions] = useState<MeasurementDefinition[]>([]);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [reviews, setReviews] = useState<Record<string, ReviewRow[]>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<MeasurementDraft>({
    trialId,
    definitionId: "",
    role: "intervention",
    numerator: "",
    denominator: "",
    observedOn: "",
    sourceId: "",
    rowLocator: "",
    limits: "",
    recorder: "",
  });
  const patch = (change: Partial<MeasurementDraft>) => setDraft((current) => ({ ...current, ...change }));

  // A new definition, when none fits.
  const [defKey, setDefKey] = useState("");
  const [defKind, setDefKind] = useState<"conversion" | "throughput">("conversion");
  const [defUnit, setDefUnit] = useState("cases");
  const [defPopulation, setDefPopulation] = useState("");
  const [defInclusion, setDefInclusion] = useState("");
  const [defWindow, setDefWindow] = useState("");

  // A reviewer who reproduces a recorded figure.
  const [reviewer, setReviewer] = useState<Record<string, string>>({});
  const [reproNum, setReproNum] = useState<Record<string, string>>({});
  const [reproDen, setReproDen] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!blueprintId) return;
    try {
      const [defs, list] = await Promise.all([listDefinitions(blueprintId), listMeasurements(trialId)]);
      setDefinitions(defs.items);
      setMeasurements(list.items.filter((item) => item.current !== false));
      const standing = await Promise.all(
        list.items.map(async (item) => [item.id, (await listReviews(blueprintId, "trial_measurement", item.id)).items] as const),
      );
      setReviews(Object.fromEntries(standing));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The measurements could not be read.");
    }
  }, [blueprintId, trialId]);

  useEffect(() => {
    void load();
  }, [load]);

  const problem = measurementProblem(draft);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setError(null);
    try {
      await action();
      setNotice(message);
      await load();
    } catch (failure) {
      setNotice(null);
      setError(failure instanceof Error ? failure.message : "That did not work.");
    }
  };

  const verify = (item: Measurement) =>
    run(async () => {
      if (!blueprintId) return;
      await api.acceptForScope(blueprintId, {
        subject_type: "trial_measurement",
        subject_id: item.id,
        proposed_verdict: "The recorded figure reproduces from its source row",
        reviewer_role: "independent",
        reviewer: (reviewer[item.id] ?? "").trim(),
        signed_off_scope: `${item.definition.kind} on ${item.period_start.slice(0, 10)}`,
        rationale: "Reproduced from the cited source row.",
        reproduced_numerator: (reproNum[item.id] ?? "").trim(),
        reproduced_denominator: (reproDen[item.id] ?? "").trim(),
        decision: "accepted",
      });
    }, "Verified: an independent reviewer reproduced the figure.");

  const defsReady = defKey.trim() && defPopulation.trim() && defInclusion.trim() && defWindow.trim();

  return (
    <Fieldset id={`trial-measure-${trialId}`} legend="Record a typed measurement">
      <p className="small muted">
        The observation box above is a historical report: it is kept as written, never read as a figure and cannot be
        verified. A figure that can be verified is recorded here, with its source row.
      </p>
      <SelectField
        id={`tm-definition-${trialId}`}
        label="Definition"
        value={draft.definitionId}
        onChange={(value) => patch({ definitionId: value })}
        placeholder={definitions.length ? "Choose a definition" : "No definition yet: define one below"}
        options={definitions.map((item) => ({
          value: item.id,
          label: `${item.definition_key} v${item.version} (${item.kind.replace(/_/g, " ")}, ${item.unit})`,
        }))}
      />
      <details>
        <summary>Define a measure</summary>
        <TextField id={`tm-def-key-${trialId}`} label="Key (for example reopened_cases)" value={defKey} onChange={setDefKey} />
        <SelectField
          id={`tm-def-kind-${trialId}`}
          label="Kind"
          value={defKind}
          onChange={(value) => setDefKind(value as "conversion" | "throughput")}
          options={[
            { value: "conversion", label: "A conversion (a share of a population)" },
            { value: "throughput", label: "A throughput (a count in a period)" },
          ]}
        />
        {defKind === "throughput" && (
          <TextField id={`tm-def-unit-${trialId}`} label="Unit" value={defUnit} onChange={setDefUnit} />
        )}
        <TextField id={`tm-def-pop-${trialId}`} label="Eligible population" value={defPopulation} onChange={setDefPopulation} />
        <TextField id={`tm-def-inc-${trialId}`} label="What counts" value={defInclusion} onChange={setDefInclusion} />
        <TextField id={`tm-def-win-${trialId}`} label="Time window" value={defWindow} onChange={setDefWindow} />
        <button
          id={`tm-def-submit-${trialId}`}
          type="button"
          className="button button--quiet"
          disabled={!defsReady}
          onClick={() =>
            void run(async () => {
              if (!blueprintId) return;
              const made = await createDefinition(blueprintId, {
                definition_key: defKey.trim(),
                kind: defKind,
                unit: defKind === "throughput" ? defUnit.trim() || "cases" : null,
                direction: "neutral",
                eligible_population: defPopulation.trim(),
                inclusion: defInclusion.trim(),
                time_window: defWindow.trim(),
                missing_data: "exclude_and_report",
                created_by: draft.recorder.trim() || null,
              });
              patch({ definitionId: made.id });
            }, "Definition saved.")
          }
        >
          Save the definition
        </button>
      </details>
      <SelectField
        id={`tm-role-${trialId}`}
        label="What it measures"
        value={draft.role}
        onChange={(value) => patch({ role: value as "baseline" | "intervention" })}
        options={[
          { value: "baseline", label: "The baseline, before the change" },
          { value: "intervention", label: "The result under the change" },
        ]}
      />
      <div className="two-up">
        <TextField id={`tm-numerator-${trialId}`} label="Numerator" value={draft.numerator} onChange={(value) => patch({ numerator: value })} />
        <TextField id={`tm-denominator-${trialId}`} label="Denominator" value={draft.denominator} onChange={(value) => patch({ denominator: value })} />
      </div>
      <TextField id={`tm-on-${trialId}`} label="Date observed" type="date" value={draft.observedOn} onChange={(value) => patch({ observedOn: value })} />
      <SelectField
        id={`tm-source-${trialId}`}
        label="Source the figure comes from"
        value={draft.sourceId}
        onChange={(value) => patch({ sourceId: value })}
        placeholder="Choose a source"
        options={sources.map((source) => ({ value: source.id, label: `${source.title} v${source.version}` }))}
      />
      <TextField id={`tm-locator-${trialId}`} label="Row or cell in the source (for example row 14)" value={draft.rowLocator} onChange={(value) => patch({ rowLocator: value })} />
      <TextField id={`tm-limits-${trialId}`} label="What it cannot be attributed to" value={draft.limits} onChange={(value) => patch({ limits: value })} />
      <TextField id={`tm-recorder-${trialId}`} label="Recorded by" value={draft.recorder} onChange={(value) => patch({ recorder: value })} />
      {problem && (
        <p id={`tm-problem-${trialId}`} role="status" className="small error-text">
          {problem}
        </p>
      )}
      <button
        id={`tm-submit-${trialId}`}
        type="button"
        className="button"
        disabled={problem !== null || !draft.recorder.trim()}
        onClick={() =>
          void run(async () => {
            await recordMeasurement(trialId, measurementBody(draft));
            patch({ numerator: "", denominator: "", rowLocator: "" });
          }, "Typed measurement recorded.")
        }
      >
        Record the measurement
      </button>
      {notice && (
        <p id={`tm-notice-${trialId}`} role="status" className="small">
          {notice}
        </p>
      )}
      {error && (
        <p id={`tm-error-${trialId}`} role="alert" className="error-text">
          {error}
        </p>
      )}
      <ul className="log-list" id={`tm-list-${trialId}`}>
        {measurements.map((item) => {
          const accepted = (reviews[item.id] ?? []).find(
            (entry) => entry.current && entry.independent && entry.decision === "accepted" && entry.value_match,
          );
          return (
            <li key={item.id} data-measurement={item.id} data-verified={accepted ? "yes" : "no"}>
              {item.role} · {item.period_start.slice(0, 10)} · {item.numerator ?? item.value} of {item.denominator ?? "?"}
              {item.sources?.[0] ? ` · source row ${item.sources[0].row_locator}` : ""}
              {accepted ? ` · verified by ${accepted.reviewer}` : " · not yet verified"}
              {!accepted && (
                <span className="row">
                  <TextField
                    id={`tm-reviewer-${item.id}`}
                    label="Independent reviewer"
                    value={reviewer[item.id] ?? ""}
                    onChange={(value) => setReviewer((current) => ({ ...current, [item.id]: value }))}
                  />
                  <TextField
                    id={`tm-repro-num-${item.id}`}
                    label="Reviewer's numerator"
                    value={reproNum[item.id] ?? ""}
                    onChange={(value) => setReproNum((current) => ({ ...current, [item.id]: value }))}
                  />
                  <TextField
                    id={`tm-repro-den-${item.id}`}
                    label="Reviewer's denominator"
                    value={reproDen[item.id] ?? ""}
                    onChange={(value) => setReproDen((current) => ({ ...current, [item.id]: value }))}
                  />
                  <button
                    id={`tm-verify-${item.id}`}
                    type="button"
                    className="button button--quiet"
                    disabled={!(reviewer[item.id] ?? "").trim() || !(reproNum[item.id] ?? "").trim() || !(reproDen[item.id] ?? "").trim()}
                    onClick={() => void verify(item)}
                  >
                    Verify the figure
                  </button>
                </span>
              )}
            </li>
          );
        })}
        {!measurements.length && <li className="hint">No typed measurement yet.</li>}
      </ul>
    </Fieldset>
  );
}
