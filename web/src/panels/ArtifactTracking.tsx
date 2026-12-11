import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api/client";
import {
  listEngagements,
  listMeasurements,
  listOffers,
  recordArtifact,
  type Engagement,
  type Measurement,
  type OfferRecord,
} from "../api/artifacts";
import { trackingFor, type TrackingAudience, type TrackingState } from "../domain/artifactTracking";
import type { FieldOverview } from "../domain/fieldRecords";
import { useBlueprint } from "../state/blueprint";

/**
 * W7b / D-69: the post-artifact log.
 *
 * It reads the engagement chain, the offer's purchase authority, the operator's
 * measurements and the destination proofs that already exist. It records a
 * decline or a silence through the same append-only state machine the rest of
 * the app uses; nothing here writes a total or fills in an outcome nobody
 * observed. A rehearsal is listed apart, never counted as a paying account.
 */

const AUDIENCES: Array<{ id: TrackingAudience; label: string; track: "buyer" | "career" }> = [
  { id: "pilot", label: "Paid pilot", track: "buyer" },
  { id: "product_transfer", label: "Product transfer", track: "buyer" },
  { id: "interview", label: "Interview", track: "career" },
];

const STATE_TEXT: Record<TrackingState, string> = {
  recorded: "recorded",
  declined: "declined",
  no_response: "no response",
  unobserved: "unobserved",
};

export function ArtifactTracking({ title }: { title: string }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [audience, setAudience] = useState<TrackingAudience>("pilot");
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [offers, setOffers] = useState<OfferRecord[]>([]);
  const [measurements, setMeasurements] = useState<Measurement[]>([]);
  const [overview, setOverview] = useState<FieldOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [recorder, setRecorder] = useState("");
  const [decisionMaker, setDecisionMaker] = useState("");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);

  const track = AUDIENCES.find((entry) => entry.id === audience)?.track ?? "buyer";

  const load = useCallback(async () => {
    if (!blueprintId) return;
    setError(null);
    try {
      const [chains, offerList, field] = await Promise.all([
        listEngagements(blueprintId, track),
        listOffers(blueprintId),
        api.fieldOverview(blueprintId),
      ]);
      const trialIds = Array.from(
        new Set(
          chains.items.flatMap((entry) =>
            entry.history.map((record) => record.trial_id).filter((id): id is string => Boolean(id)),
          ),
        ),
      );
      const lists = await Promise.all(trialIds.map((id) => listMeasurements(id).catch(() => ({ items: [] }))));
      setEngagements(chains.items);
      setOffers(offerList.experiments.flatMap((experiment) => experiment.offers));
      setMeasurements(lists.flatMap((list) => list.items));
      setOverview(field);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The post-artifact log could not be read.");
    }
  }, [blueprintId, track]);

  useEffect(() => {
    void load();
  }, [load]);

  const view = useMemo(
    () =>
      trackingFor(audience, {
        engagements,
        proofs: overview?.destination_proofs ?? [],
        offers,
        measurements,
        enrolments: (overview?.enrolments ?? []).map((person) => ({
          id: person.id,
          participant_label: person.participant_label,
          role: person.role,
          synthetic: person.synthetic,
        })),
      }),
    [audience, engagements, overview, offers, measurements],
  );

  const eligible = engagements.filter(
    (entry) => entry.allowed_next.includes("declined") || entry.allowed_next.includes("no_response"),
  );
  const chosen = eligible.find((entry) => entry.id === selected) ?? eligible[0] ?? null;
  const ready = Boolean(blueprintId && chosen && recorder.trim() && decisionMaker.trim());

  const record = async (kind: "declined" | "no_response") => {
    if (!blueprintId || !chosen || !ready) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // The chain's first record names the conversation; the answer row repeats
      // it instead of inventing a new subject.
      const conversation = chosen.history[0]?.scope || title;
      await recordArtifact(blueprintId, {
        engagement_id: chosen.id,
        kind,
        // The record names who could have answered, so a silence is never
        // recorded against an unnamed person.
        scope: `${conversation} · ${kind === "declined" ? "declined" : "no response"} · decision maker: ${decisionMaker.trim()}`,
        evidence_label: `${kind === "declined" ? "Decline" : "No response"} recorded by ${recorder.trim()}`,
        created_by: recorder.trim(),
        // W9-R2: the answer continues the chain, so it carries the chain's own flag.
        synthetic: Boolean(chosen.synthetic),
      });
      setNotice(`${kind === "declined" ? "Decline" : "No response"} recorded as its own dated event.`);
      setSelected("");
      await load();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The answer was refused.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="artifact-tracking" aria-label="Post-artifact tracking">
      <div className="two-up">
        <label className="mini-field" htmlFor="tracking-audience">
          <span>Track after the artifact</span>
          <select
            id="tracking-audience"
            value={audience}
            onChange={(event) => {
              setAudience(event.target.value as TrackingAudience);
              setSelected("");
            }}
          >
            {AUDIENCES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="small muted" id="tracking-headline">
        {view.headline}
      </p>
      <ul className="log-list" id="tracking-slots">
        {view.slots.map((entry) => (
          <li key={entry.key} id={`tracking-${entry.key}`} data-state={entry.state}>
            <strong>{entry.label}:</strong> {STATE_TEXT[entry.state]} — {entry.detail}
          </li>
        ))}
      </ul>
      <p className="small" id="tracking-counts">
        {view.counts.recorded} recorded · {view.counts.declined} declined ·{" "}
        {view.counts.no_response} no response · {view.counts.unobserved} unobserved. No-response and
        unobserved outcomes stay in the record; they are not successes.
      </p>
      <ul className="log-list" id="tracking-claim-classes">
        {view.claimClasses.map((line) => (
          <li key={line} className="small muted">
            {line}
          </li>
        ))}
      </ul>
      <p className="small" id="tracking-attribution">
        {view.attribution}
      </p>

      <div className="two-up">
        <label className="mini-field" htmlFor="tracking-recorder">
          <span>Recorded by</span>
          <input
            id="tracking-recorder"
            type="text"
            value={recorder}
            onChange={(event) => setRecorder(event.target.value)}
          />
        </label>
        <label className="mini-field" htmlFor="tracking-decision-maker">
          <span>Decision maker</span>
          <input
            id="tracking-decision-maker"
            type="text"
            value={decisionMaker}
            onChange={(event) => setDecisionMaker(event.target.value)}
          />
        </label>
      </div>
      {eligible.length > 0 ? (
        <label className="mini-field" htmlFor="tracking-engagement">
          <span>Open chain to answer</span>
          <select
            id="tracking-engagement"
            value={chosen?.id ?? ""}
            onChange={(event) => setSelected(event.target.value)}
          >
            {eligible.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.track} · {entry.state.replaceAll("_", " ")} · {entry.history[0]?.scope ?? entry.id}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <p className="hint" id="tracking-no-chain">
          No open offer or submission is waiting for an answer. A decline or a silence is recorded
          against an open offer or a submission, never against a success.
        </p>
      )}
      <div className="row">
        <button
          id="track-decline"
          type="button"
          className="button button--quiet"
          disabled={!ready || busy}
          onClick={() => void record("declined")}
        >
          Record a decline
        </button>
        <button
          id="track-no-response"
          type="button"
          className="button button--quiet"
          disabled={!ready || busy}
          onClick={() => void record("no_response")}
        >
          Record a no response
        </button>
      </div>
      {notice && (
        <p id="tracking-notice" role="status" className="small">
          {notice}
        </p>
      )}
      {error && (
        <p id="tracking-error" role="alert" className="error-text">
          {error}
        </p>
      )}
    </section>
  );
}