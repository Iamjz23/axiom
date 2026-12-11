import { useState } from "react";
import type {
  DecisionRun,
  ProtocolConsent,
  ProtocolReviewerRole,
  ProtocolVisibility,
  SourceSummary,
} from "../api/client";
import { fromLocalInput, toLocalInput, type PracticeMeta } from "../domain/protocolPractice";

/** The practice context a draft carries (the keys of the API's `context`). */
export type ProtocolFormContext = {
  reviewer_role: ProtocolReviewerRole;
  observed_at: string;
  consent: ProtocolConsent;
  evidence_visibility: ProtocolVisibility;
  /** The frozen run this practice is about, when the notebook has one. */
  decision_run_id: string | null;
};

export const ROLE_LABELS: Record<ProtocolReviewerRole, string> = {
  self: "Self (the learner reviewed their own answer)",
  operator: "Operator (the person running the session)",
  independent: "Independent reviewer",
  practitioner: "Domain practitioner",
};

export const CONSENT_LABELS: Record<ProtocolConsent, string> = {
  not_recorded: "Not recorded",
  granted: "Granted",
  not_granted: "Not granted",
};

export const VISIBILITY_LABELS: Record<ProtocolVisibility, string> = {
  private: "Private (this notebook only)",
  shareable: "Shareable (needs granted consent)",
  unknown: "Unknown",
};

type Props = {
  practice: PracticeMeta;
  context: ProtocolFormContext;
  sources: SourceSummary[];
  runs: DecisionRun[];
  onPractice: (patch: Partial<PracticeMeta>) => void;
  onContext: (patch: Partial<ProtocolFormContext>) => void;
};

/**
 * UX-09: who reviewed, who watched, what help was given, what consent covers the
 * evidence and which sources it rests on. All of it is saved with the draft and
 * frozen with the finalized assessment.
 */
export function ProtocolPracticeFields({
  practice,
  context,
  sources,
  runs,
  onPractice,
  onContext,
}: Props) {
  const [hint, setHint] = useState("");

  const addHint = () => {
    const text = hint.trim().slice(0, 300);
    if (!text || practice.assistance.length >= 20) return;
    onPractice({ assistance: [...practice.assistance, text] });
    setHint("");
  };

  const linked = new Set(practice.evidence.map((link) => link.id));
  const toggleEvidence = (source: SourceSummary, on: boolean) => {
    onPractice({
      evidence: on
        ? [...practice.evidence, { id: source.id, title: source.title, version: source.version }]
        : practice.evidence.filter((link) => link.id !== source.id),
    });
  };

  return (
    <fieldset className="mini-field protocol-practice" id="protocol-practice">
      <legend>Session context</legend>

      <label className="mini-field" htmlFor="protocol-reviewer-role">
        <span>Reviewer role</span>
        <select
          id="protocol-reviewer-role"
          value={context.reviewer_role}
          onChange={(event) =>
            onContext({ reviewer_role: event.target.value as ProtocolReviewerRole })
          }
        >
          {(Object.keys(ROLE_LABELS) as ProtocolReviewerRole[]).map((role) => (
            <option key={role} value={role}>
              {ROLE_LABELS[role]}
            </option>
          ))}
        </select>
      </label>

      {runs.length > 0 && (
        <label className="mini-field" htmlFor="protocol-run">
          <span>Frozen run this practice is about (optional)</span>
          <select
            id="protocol-run"
            value={context.decision_run_id ?? ""}
            onChange={(event) => onContext({ decision_run_id: event.target.value || null })}
          >
            <option value="">None</option>
            {runs.map((run) => (
              <option key={run.id} value={run.id}>
                {run.id} · {run.metric} · {new Date(run.created_at).toLocaleDateString()}
              </option>
            ))}
          </select>
        </label>
      )}

      <label className="mini-field" htmlFor="protocol-observer">
        <span>Observer (who was present)</span>
        <input
          id="protocol-observer"
          type="text"
          maxLength={120}
          value={practice.observer}
          onChange={(event) => onPractice({ observer: event.target.value })}
        />
      </label>

      <label className="mini-field" htmlFor="protocol-observed-at">
        <span>Observed at</span>
        <input
          id="protocol-observed-at"
          type="datetime-local"
          value={toLocalInput(context.observed_at)}
          onChange={(event) => {
            const iso = fromLocalInput(event.target.value);
            if (iso) onContext({ observed_at: iso });
          }}
        />
      </label>

      <label className="mini-field" htmlFor="protocol-consent">
        <span>Participant consent</span>
        <select
          id="protocol-consent"
          value={context.consent}
          onChange={(event) => onContext({ consent: event.target.value as ProtocolConsent })}
        >
          {(Object.keys(CONSENT_LABELS) as ProtocolConsent[]).map((value) => (
            <option key={value} value={value}>
              {CONSENT_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      <label className="mini-field" htmlFor="protocol-visibility">
        <span>Evidence visibility</span>
        <select
          id="protocol-visibility"
          value={context.evidence_visibility}
          onChange={(event) =>
            onContext({ evidence_visibility: event.target.value as ProtocolVisibility })
          }
        >
          {(Object.keys(VISIBILITY_LABELS) as ProtocolVisibility[]).map((value) => (
            <option key={value} value={value}>
              {VISIBILITY_LABELS[value]}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="mini-field" id="protocol-assistance">
        <legend>Assistance received (hints, prompts, help)</legend>
        <div className="row">
          <label htmlFor="protocol-assistance-input" className="visually-hidden">
            New assistance entry
          </label>
          <input
            id="protocol-assistance-input"
            type="text"
            maxLength={300}
            placeholder="e.g. told which pool to look at"
            value={hint}
            onChange={(event) => setHint(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addHint();
              }
            }}
          />
          <button
            id="protocol-assistance-add"
            type="button"
            className="button button--quiet"
            disabled={!hint.trim() || practice.assistance.length >= 20}
            onClick={addHint}
          >
            Add assistance entry
          </button>
        </div>
        {practice.assistance.length === 0 ? (
          <p className="small muted" id="protocol-assistance-none">
            None recorded. That is not the same as unaided: record each hint as it is given.
          </p>
        ) : (
          <ul className="log-list" id="protocol-assistance-list">
            {practice.assistance.map((entry, index) => (
              <li key={`${index}-${entry}`} className="row">
                <span>{entry}</span>
                <button
                  type="button"
                  className="quiet small"
                  aria-label={`Remove assistance entry: ${entry}`}
                  onClick={() =>
                    onPractice({
                      assistance: practice.assistance.filter((_, at) => at !== index),
                    })
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <fieldset className="mini-field" id="protocol-evidence">
        <legend>Evidence links (sources in this project)</legend>
        {sources.length === 0 ? (
          <p className="small muted">This project has no sources yet. Add one under Sources.</p>
        ) : (
          sources.map((source) => (
            <label key={source.id} className="small" htmlFor={`protocol-evidence-${source.id}`}>
              <input
                id={`protocol-evidence-${source.id}`}
                type="checkbox"
                checked={linked.has(source.id)}
                onChange={(event) => toggleEvidence(source, event.target.checked)}
              />{" "}
              {source.title}
            </label>
          ))
        )}
      </fieldset>
    </fieldset>
  );
}
