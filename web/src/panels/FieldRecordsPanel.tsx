import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import type { FieldOverview } from "../domain/fieldRecords";
import { useBlueprint } from "../state/blueprint";
import { FieldDenominators } from "./FieldDenominators";
import { FieldRoster } from "./FieldRoster";
import { FieldSessions } from "./FieldSessions";
import { InterviewRecord } from "./InterviewRecord";
import { TextField } from "./fieldForm";
import { UsabilitySession } from "./UsabilitySession";

type Tab = "roster" | "interview" | "usability" | "sessions" | "counts";

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "roster", label: "Cohorts and people" },
  { key: "interview", label: "Interview record" },
  { key: "usability", label: "Usability session" },
  { key: "sessions", label: "First day, return, use, proof" },
  { key: "counts", label: "Counts" },
];

/**
 * Field records (W3d). The room work of the human-study runbook is done by people; this
 * drawer records it. Consent comes first, the cohort is fixed before anyone is enrolled,
 * and the counts keep everyone enrolled. It never completes an outcome for anyone.
 */
export function FieldRecordsPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [tab, setTab] = useState<Tab>("roster");
  const [overview, setOverview] = useState<FieldOverview | null>(null);
  const [recorder, setRecorder] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = useCallback((problem: unknown) => {
    setNotice(null);
    setError(problem instanceof ApiError || problem instanceof Error ? problem.message : "That did not work.");
  }, []);

  const load = useCallback(async () => {
    if (!blueprintId) return;
    try {
      setOverview(await api.fieldOverview(blueprintId));
    } catch (problem) {
      fail(problem);
    }
  }, [blueprintId, fail]);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = useCallback(
    async (message: string) => {
      setError(null);
      setNotice(message);
      await load();
    },
    [load],
  );

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Field records" id="field-records">
      <header className="drawer__head">
        <h2>Field records</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <p className="small muted">
          Records what people did in the room: who, when, with what consent. It does not fill in an outcome nobody observed, and
          nothing here is edited afterwards; a correction is a new record.
        </p>
        <TextField id="field-recorder" label="Recorded by" value={recorder} onChange={setRecorder} />
        <div className="field-tabs" role="tablist">
          {TABS.map((entry) => (
            <button
              key={entry.key}
              id={`field-tab-${entry.key}`}
              type="button"
              role="tab"
              aria-selected={tab === entry.key}
              aria-controls="field-tabpanel"
              className="button button--quiet"
              onClick={() => setTab(entry.key)}
            >
              {entry.label}
            </button>
          ))}
        </div>
        {error && (
          <p id="field-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {notice && (
          <p id="field-notice" role="status" className="small">
            {notice}
          </p>
        )}
        {!recorder.trim() && (
          <p id="field-recorder-hint" className="hint">
            Name who is recording before saving anything.
          </p>
        )}
        {blueprintId && overview ? (
          <div id="field-tabpanel" role="tabpanel" aria-labelledby={`field-tab-${tab}`}>
            {tab === "roster" && (
              <FieldRoster blueprintId={blueprintId} overview={overview} recorder={recorder} onChange={changed} onError={fail} />
            )}
            {tab === "interview" && (
              <InterviewRecord blueprintId={blueprintId} overview={overview} recorder={recorder} onChange={changed} onError={fail} />
            )}
            {tab === "usability" && (
              <UsabilitySession blueprintId={blueprintId} overview={overview} recorder={recorder} onChange={changed} onError={fail} />
            )}
            {tab === "sessions" && (
              <FieldSessions blueprintId={blueprintId} overview={overview} recorder={recorder} onChange={changed} onError={fail} />
            )}
            {tab === "counts" && <FieldDenominators overview={overview} />}
          </div>
        ) : (
          !error && <p className="hint">Loading the field records.</p>
        )}
      </section>
    </div>
  );
}
