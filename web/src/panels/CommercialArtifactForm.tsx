import { useEffect, useState } from "react";
import { recordArtifact, type Engagement } from "../api/artifacts";
import {
  artifactBody,
  artifactMoneyLine,
  artifactProblem,
  recordSynthetic,
  nextChoices,
  MONEY_RECORDS,
  type ArtifactDraft,
} from "../domain/fieldForms";
import type { ArtifactKind } from "../api/artifacts";
import { useBlueprint } from "../state/blueprint";
import { CheckField, Fieldset, SelectField, TextField } from "./fieldForm";

type Props = {
  blueprintId: string;
  recorder: string;
  engagements: Engagement[];
  onRecorded: (message: string) => void | Promise<void>;
  onError: (problem: unknown) => void;
};

/**
 * W9 / G4: the buyer's and the reviewer's own records, the ones a destination proof is read from. A
 * signed order, an invoice, a cash receipt, a refund, a decline, a silence and an interviewer's feedback
 * each keep the day their event happened, an amount and currency where money is stated, the counterparty
 * by role, where the evidence is held, and whether the record is a rehearsal. It posts to the existing
 * artifacts route, so every server rule stands: one record never substitutes for another, a payment needs
 * its own evidence apart from the invoice, and a rehearsal record states no real money.
 */
export function CommercialArtifactForm({ blueprintId, recorder, engagements, onRecorded, onError }: Props) {
  const sources = useBlueprint((state) => state.sources);
  const [engagementId, setEngagementId] = useState("");
  const chosen = engagements.find((entry) => entry.id === engagementId);
  const choices = nextChoices(chosen);
  const [kind, setKind] = useState<ArtifactKind>(choices[0]?.kind ?? "customer_problem");
  const [subject, setSubject] = useState("");
  const [role, setRole] = useState("");
  const [on, setOn] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("CAD");
  const [sourceId, setSourceId] = useState("");
  const [locator, setLocator] = useState("");
  const [synthetic, setSynthetic] = useState(false);
  const [busy, setBusy] = useState(false);

  // The kind must stay one the chosen chain can take next.
  useEffect(() => {
    if (!choices.some((choice) => choice.kind === kind)) setKind(choices[0]?.kind ?? "customer_problem");
  }, [choices, kind]);

  // A chain is wholly real or wholly rehearsal: continuing one inherits its flag, and the box is locked.
  const effectiveSynthetic = recordSynthetic(chosen, synthetic);
  const draft: ArtifactDraft = {
    kind,
    engagementId,
    subject,
    counterpartyRole: role,
    occurredOn: on,
    amount,
    currency,
    sourceId,
    locator,
    synthetic: effectiveSynthetic,
    recorder,
  };
  const problem = choices.length ? artifactProblem(draft) : "This chain has ended; start another.";
  const money = MONEY_RECORDS.includes(kind);

  const submit = async () => {
    setBusy(true);
    try {
      await recordArtifact(blueprintId, artifactBody(draft));
      setSubject("");
      setAmount("");
      setLocator("");
      await onRecorded(
        effectiveSynthetic
          ? "Rehearsal record saved. It states no real money and counts toward no real total."
          : "Commercial record saved as its own dated event.",
      );
    } catch (failure) {
      onError(failure);
    } finally {
      setBusy(false);
    }
  };

  const records = engagements.flatMap((entry) => entry.history.map((record) => ({ record, track: entry.track })));

  return (
    <Fieldset id="commercial-artifact-form" legend="Commercial record (a buyer's or a reviewer's own evidence)">
      <SelectField
        id="ca-engagement"
        label="Chain"
        value={engagementId}
        onChange={setEngagementId}
        placeholder="Start a new chain"
        options={engagements
          .filter((entry) => entry.allowed_next.length > 0)
          .map((entry) => ({
            value: entry.id,
            label: `${entry.track} chain: ${entry.history[0]?.scope ?? entry.id}, now ${entry.state.replace(/_/g, " ")}${entry.synthetic ? " (rehearsal)" : ""}`,
          }))}
      />
      <SelectField
        id="ca-kind"
        label="Record"
        value={kind}
        onChange={(value) => setKind(value as ArtifactKind)}
        options={choices.map((choice) => ({ value: choice.kind, label: choice.label }))}
      />
      <TextField id="ca-subject" label="What it is about (no personal names)" value={subject} onChange={setSubject} />
      <TextField
        id="ca-counterparty"
        label="Counterparty, by role (for example buyer, budget owner, hiring reviewer)"
        value={role}
        onChange={setRole}
      />
      <TextField
        id="ca-on"
        label={money ? "Date the event happened" : "Date the event happened (optional)"}
        type="date"
        value={on}
        onChange={setOn}
      />
      {money && (
        <div className="two-up">
          <TextField id="ca-amount" label="Amount (major units, for example 2400.00; above zero)" value={amount} onChange={setAmount} />
          <TextField id="ca-currency" label="Currency (three letters)" value={currency} onChange={(value) => setCurrency(value.toUpperCase())} />
        </div>
      )}
      <SelectField
        id="ca-source"
        label="Source that shows it"
        value={sourceId}
        onChange={setSourceId}
        placeholder="No source (name the locator below)"
        options={sources.map((source) => ({ value: source.id, label: `${source.title} v${source.version}` }))}
      />
      <TextField id="ca-locator" label="Where the evidence is held (locator)" value={locator} onChange={setLocator} />
      <CheckField
        id="ca-synthetic"
        label={chosen ? "A rehearsal record (set by the chain)" : "A rehearsal record: it states no real money"}
        checked={effectiveSynthetic}
        disabled={Boolean(chosen)}
        onChange={setSynthetic}
      />
      {effectiveSynthetic && (
        <p id="ca-synthetic-note" className="small muted">
          A rehearsal record is listed apart. It never counts as cash, and a real participant cannot be backed by it.
        </p>
      )}
      {problem && (
        <p id="ca-problem" role="status" className="small error-text">
          {problem}
        </p>
      )}
      <button id="ca-submit" type="button" className="button" disabled={busy || problem !== null} onClick={() => void submit()}>
        Record the commercial record
      </button>
      <ul id="ca-list" className="log-list">
        {records.map(({ record, track }) => (
          <li key={record.id} data-artifact={record.id} data-kind={record.kind} data-synthetic={record.synthetic ? "yes" : "no"}>
            {track} · {record.kind.replace(/_/g, " ")} · {record.occurred_on ?? "date unknown"} · {artifactMoneyLine(record)}
            {record.synthetic ? " · rehearsal" : ""}
          </li>
        ))}
        {!records.length && <li className="hint">No commercial record yet.</li>}
      </ul>
    </Fieldset>
  );
}
