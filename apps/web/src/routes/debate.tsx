/**
 * The Debate route: a claim, its contradiction, and the correction offered for it.
 *
 * Which claim? The first one in the most recent notebook that has a **contradicting
 * citation**. That is not a convenience — it is the case a debate exists for. A
 * claim nobody's evidence disputes has nothing to resolve, and the panel would
 * correctly say `nothing_to_resolve`; a route that defaulted to it would show an
 * empty screen and teach a reader nothing about what the machine does.
 *
 * The correction is typed by a person, on purpose. `debate/resolve.py` can
 * establish that a premise is wrong; it cannot write the replacement, and a form
 * that pre-filled one would be the machine inventing the thing it is asking a
 * reader to accept. Title and body are pre-filled with the claim's own words
 * because copying them is not inventing them — a weakening correction is usually
 * the same sentence with a narrower claim — and the two sentences that make it
 * conditional are left blank.
 *
 * Reachable from the primary navigation and from a notebook's own toolbar, the
 * same rule the frontier inbox follows: a panel that only exists at a URL somebody
 * typed is an orphan.
 */
import { useCallback, useEffect, useState } from "react";
import type { DebateObjection } from "../api/client";
import type { AppState } from "./app";
import { errorText } from "./app";
import { DebatePanel } from "../notebook/DebatePanel";

type Citation = {
  passage_id: string;
  stance: "supports" | "contradicts" | "context";
  status: string;
  reason?: string;
  quote?: string | null;
  source?: { title?: string };
};

type Candidate = {
  notebookId: string;
  notebookTitle: string;
  branchId: string;
  nodeId: string;
  revision: number;
  title: string;
  body: string;
  epistemic: string;
  contradiction: Citation;
};

/** A stable, readable objection id from the passage it rests on. */
const objectionId = (passageId: string): string =>
  `obj.contradiction.${passageId.slice(0, 8)}`;

export function DebateRoute({ state }: { state: AppState }) {
  const [candidate, setCandidate] = useState<Candidate | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [condition, setCondition] = useState("");
  const [observation, setObservation] = useState("");
  const [submitted, setSubmitted] = useState(false);

  // Discovery depends on the session and the client, NOT on `state`'s identity.
  //
  // `state` is rebuilt on every App render (app.tsx constructs the object inline), and
  // `announce()` triggers such a render. Depending on `state` therefore re-ran discovery
  // after every announcement — including the "Revision accepted" announcement — and the
  // re-run found no contradiction at the claim's NEW revision, cleared the candidate, and
  // unmounted the panel. The person who clicked Accept never saw that it worked: the
  // success erased its own acknowledgement. These two fields are the real inputs.
  const client = state.client;
  const session = state.session;

  const load = useCallback(async () => {
    if (!session) {
      setLoading(false);
      return;
    }
    try {
      const list = await client.listNotebooks();
      for (const notebook of list.items) {
        const snapshot = await client.snapshot(notebook.notebook_id);
        const branch = snapshot.branches[0];
        if (!branch) continue;
        for (const node of branch.nodes) {
          if (node.node_type !== "claim") continue;
          const response = await fetch(
            `/v1/notebooks/${notebook.notebook_id}/nodes/${node.node_id}/evidence` +
              `?branch=${branch.branch.branch_id}&revision=${node.revision}`,
          );
          if (!response.ok) continue;
          const view = (await response.json()) as { citations?: Citation[] };
          const contradiction = (view.citations ?? []).find(
            (citation) =>
              citation.stance === "contradicts" && citation.status === "resolved",
          );
          if (!contradiction) continue;
          setCandidate({
            notebookId: notebook.notebook_id,
            notebookTitle: notebook.title,
            branchId: branch.branch.branch_id,
            nodeId: node.node_id,
            revision: node.revision,
            title: node.title,
            body: node.body ?? "",
            epistemic: node.epistemic_status,
            contradiction,
          });
          setTitle(node.title);
          setBody(node.body ?? "");
          setLoading(false);
          return;
        }
      }
      setCandidate(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [client, session]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="route debate-route">
        <header className="route-head">
          <h1>Debate</h1>
        </header>
        <p className="muted">Looking for a claim its own evidence disputes…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="route debate-route">
        <header className="route-head">
          <h1>Debate</h1>
        </header>
        <p className="banner danger" role="alert">
          {error}
        </p>
      </div>
    );
  }

  if (!candidate) {
    return (
      <div className="route debate-route">
        <header className="route-head">
          <h1>Debate</h1>
        </header>
        <div className="empty-state" data-testid="debate-no-contradiction">
          <h2>No claim is disputed by its own evidence</h2>
          <p className="muted">
            A debate resolves an objection that a check can settle. Attach a
            contradicting passage to a claim in a notebook and it will appear here.
          </p>
        </div>
      </div>
    );
  }

  const objections: DebateObjection[] = [
    {
      objection_id: objectionId(candidate.contradiction.passage_id),
      persona_id: "persona.evidence",
      statement:
        `The claim is contradicted by a passage it relies on: ` +
        (candidate.contradiction.quote ?? "a contradicting source").slice(0, 300),
      target: {
        kind: "evidence",
        ref: candidate.contradiction.passage_id,
        statement:
          "This passage contradicts the premise the claim asserts, so the claim " +
          "as worded is not what the record says.",
      },
      basis: "evidence",
      backed: true,
      admitted_refs: [candidate.contradiction.passage_id],
    },
  ];

  const rebuttals = [
    {
      rebuttal_id: "reb.verify.1",
      persona_id: "persona.evidence",
      objection_id: objections[0]!.objection_id,
      statement:
        "Read the contradicting passage against the claim's wording before " +
        "deciding which one the record supports.",
      target: objections[0]!.target,
      check: {
        check_id: "check.verify.1",
        kind: "verify_evidence",
        statement: "Resolve the contradicting passage from the store.",
        alters: ["retain", "revise"],
        bound: {
          max_attempts: 1,
          max_hours: 0.25,
          max_cost_microusd: 0,
          stop_condition:
            "The passage either resolves to its stored quote or reports a typed " +
            "unavailability reason; there is no third outcome.",
        },
        cost_microusd: 0,
      },
      finding: candidate.contradiction.quote ?? null,
      revision: submitted
        ? {
            title,
            body,
            condition,
            next_observation: observation,
            basis: [
              {
                ref: candidate.contradiction.passage_id,
                stance_toward_previous: "contradicts",
                observation_kind: "reported",
                status: "resolved",
                declared_support: true,
              },
            ],
            status: "sourced_report",
          }
        : undefined,
    },
  ];

  return (
    <div className="route debate-route">
      <header className="route-head">
        <h1>Debate</h1>
        <p className="small muted">
          {candidate.notebookTitle} · claim revision {candidate.revision}
        </p>
      </header>

      {!submitted && (
        <form
          className="debate-propose"
          data-testid="debate-propose"
          onSubmit={(event) => {
            event.preventDefault();
            setSubmitted(true);
          }}
        >
          <h2>Propose the correction</h2>
          <p className="small muted">
            The machine can establish that the premise is wrong. It cannot write
            the replacement, so the replacement is yours — with the condition it
            holds under and the observation that would confirm it.
          </p>
          <label htmlFor="debate-title">Corrected claim</label>
          <input
            id="debate-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            required
          />
          <label htmlFor="debate-body">What it now asserts</label>
          <textarea
            id="debate-body"
            rows={3}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            required
          />
          <label htmlFor="debate-condition">Holds while</label>
          <textarea
            id="debate-condition"
            rows={2}
            value={condition}
            placeholder="The condition under which this wording is right"
            onChange={(event) => setCondition(event.target.value)}
            required
          />
          <label htmlFor="debate-observation">Next observation</label>
          <textarea
            id="debate-observation"
            rows={2}
            value={observation}
            placeholder="The observation that would confirm or withdraw it"
            onChange={(event) => setObservation(event.target.value)}
            required
          />
          <button type="submit">Resolve the objection</button>
        </form>
      )}

      {submitted && (
        <DebatePanel
          state={state}
          notebookId={candidate.notebookId}
          branchId={candidate.branchId}
          claim={{
            node_id: candidate.nodeId,
            revision: candidate.revision,
            title: candidate.title,
            body: candidate.body,
            premise: candidate.body || candidate.title,
            epistemic_status: candidate.epistemic,
          }}
          objections={objections}
          rebuttals={rebuttals}
        />
      )}
    </div>
  );
}
