/**
 * A conflicting revision, offered as a decision rather than an error string.
 *
 * Why a sheet and not a message: three different things have gone wrong by the
 * time this is open, and the person's next action differs for each.
 *
 *  1. Their text is out of date, but the two edits do not overlap. A line-level
 *     three-way merge can combine them, and the person reviews the result before
 *     it is sent. Nothing is guessed at silently: the merged text is in an
 *     editable field, and overlapping lines are shown with both sides intact.
 *  2. They want the version that is on the server. "Keep current" is explicit
 *     and says what it discards; it is never the default and never automatic.
 *  3. Neither side should win. Forking pins the notebook at the sequence the
 *     person was looking at and replays their text on the new branch, so both
 *     readings survive and the parent is untouched.
 *
 * What this component must never do: close itself, drop the pending entry, or
 * clear the draft unless the person chose a resolution that committed
 * something. The caller owns those effects; see `ConflictDecision`.
 */
import { useEffect, useMemo, useRef, useState } from "react";

export type MergeResult = {
  text: string;
  /** Regions where both sides changed the same lines; both are kept inline. */
  conflicts: number;
  /** True when every changed region could be combined without a conflict. */
  clean: boolean;
};

/**
 * Diff two line arrays and return base-index → other-index for lines that are
 * unchanged, as a longest-common-subsequence alignment.
 *
 * A plain LCS is enough here: notebook bodies are prose of at most 24k
 * characters, and the alignment only decides which regions may be merged. Above
 * the guard the two texts are treated as one changed region, which degrades to
 * "show both sides" rather than producing a wrong merge.
 */
function lcsAlignment(base: string[], other: string[]): Map<number, number> {
  const matched = new Map<number, number>();
  if (base.length === 0 || other.length === 0) return matched;
  if (base.length * other.length > 4_000_000) return matched;
  const rows = base.length + 1;
  const columns = other.length + 1;
  // length[i][j] = LCS of base[i:] and other[j:]
  const length = new Uint32Array(rows * columns);
  for (let i = base.length - 1; i >= 0; i -= 1) {
    for (let j = other.length - 1; j >= 0; j -= 1) {
      length[i * columns + j] = base[i] === other[j]
        ? (length[(i + 1) * columns + (j + 1)] ?? 0) + 1
        : Math.max(length[(i + 1) * columns + j] ?? 0, length[i * columns + (j + 1)] ?? 0);
    }
  }
  let i = 0;
  let j = 0;
  while (i < base.length && j < other.length) {
    if (base[i] === other[j]) {
      matched.set(i, j);
      i += 1;
      j += 1;
    } else {
      const skipBase = length[(i + 1) * columns + j] ?? 0;
      const skipOther = length[i * columns + (j + 1)] ?? 0;
      if (skipBase >= skipOther) i += 1;
      else j += 1;
    }
  }
  return matched;
}

function equalLines(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((line, index) => line === right[index]);
}

/** One contiguous rewrite of `base[start..end)` into `lines`. */
type Change = { baseStart: number; baseEnd: number; lines: string[] };

/**
 * Turn an LCS alignment into the base ranges a side actually rewrote.
 *
 * Anchors alone are not enough: two sides can each rewrite a *different* line
 * between the same pair of anchors, and treating the whole inter-anchor span as
 * one change would report a conflict where none exists. The change list keeps
 * the granularity that a merge needs.
 */
function changesTo(base: string[], other: string[], anchors: Map<number, number>): Change[] {
  const changes: Change[] = [];
  const pairs = [...anchors.entries()].sort((left, right) => left[0] - right[0]);
  let baseAt = -1;
  let otherAt = -1;
  for (const [baseIndex, otherIndex] of pairs) {
    if (baseIndex > baseAt + 1 || otherIndex > otherAt + 1) {
      changes.push({
        baseStart: baseAt + 1,
        baseEnd: baseIndex,
        lines: other.slice(otherAt + 1, otherIndex),
      });
    }
    baseAt = baseIndex;
    otherAt = otherIndex;
  }
  if (baseAt + 1 < base.length || otherAt + 1 < other.length) {
    changes.push({ baseStart: baseAt + 1, baseEnd: base.length, lines: other.slice(otherAt + 1) });
  }
  return changes;
}

/** Apply one side's changes to the slice `base[start..end)`. */
function applyChanges(
  base: string[], start: number, end: number, changes: Change[],
): string[] {
  const out: string[] = [];
  let cursor = start;
  for (const change of changes) {
    // A change may start before the slice when an insertion sits exactly on its
    // left edge; clamping keeps the slice's own base text in place.
    const from = Math.max(change.baseStart, cursor);
    const to = Math.max(change.baseEnd, from);
    out.push(...base.slice(cursor, from));
    if (change.baseStart >= start && change.baseEnd <= end) out.push(...change.lines);
    cursor = to;
  }
  out.push(...base.slice(cursor, end));
  return out;
}

function overlaps(left: Change, right: Change): boolean {
  const leftEmpty = left.baseStart === left.baseEnd;
  const rightEmpty = right.baseStart === right.baseEnd;
  if (leftEmpty && rightEmpty) return left.baseStart === right.baseStart;
  return Math.max(left.baseStart, right.baseStart) < Math.min(left.baseEnd, right.baseEnd)
    // An insertion strictly inside the other side's rewritten range is ambiguous
    // too: it could belong before or after the replacement, so both are kept.
    || (leftEmpty && left.baseStart > right.baseStart && left.baseStart < right.baseEnd)
    || (rightEmpty && right.baseStart > left.baseStart && right.baseStart < left.baseEnd);
}

type SideChange = { side: "mine" | "theirs"; change: Change };

/** Line-level three-way merge of a body, keeping both sides of a real conflict. */
export function mergeTexts(base: string, mine: string, theirs: string): MergeResult {
  if (mine === theirs) return { text: mine, conflicts: 0, clean: true };
  if (mine === base) return { text: theirs, conflicts: 0, clean: true };
  if (theirs === base) return { text: mine, conflicts: 0, clean: true };

  const baseLines = base.split("\n");
  const mineLines = mine.split("\n");
  const theirsLines = theirs.split("\n");
  const mineChanges = changesTo(baseLines, mineLines, lcsAlignment(baseLines, mineLines));
  const theirsChanges = changesTo(baseLines, theirsLines, lcsAlignment(baseLines, theirsLines));

  const all: SideChange[] = [
    ...mineChanges.map((change) => ({ side: "mine" as const, change })),
    ...theirsChanges.map((change) => ({ side: "theirs" as const, change })),
  ].sort((left, right) =>
    left.change.baseStart - right.change.baseStart
    || left.change.baseEnd - right.change.baseEnd);

  // Group changes that overlap: those are the only places a decision is needed.
  const groups: { start: number; end: number; items: SideChange[] }[] = [];
  for (const item of all) {
    const { baseStart, baseEnd } = item.change;
    const current = groups[groups.length - 1];
    if (current && overlaps(current.items[0]!.change, item.change)) {
      current.items.push(item);
      current.end = Math.max(current.end, baseEnd);
      continue;
    }
    if (current && item.change.baseStart < current.end) {
      current.items.push(item);
      current.end = Math.max(current.end, baseEnd);
      continue;
    }
    groups.push({ start: baseStart, end: baseEnd, items: [item] });
  }

  const pieces: string[] = [];
  let conflicts = 0;
  let cursor = 0;
  for (const group of groups) {
    pieces.push(...baseLines.slice(cursor, group.start));
    const mineGroup = group.items
      .filter((item) => item.side === "mine")
      .map((item) => item.change);
    const theirsGroup = group.items
      .filter((item) => item.side === "theirs")
      .map((item) => item.change);
    const baseText = baseLines.slice(group.start, group.end);
    const mineText = applyChanges(baseLines, group.start, group.end, mineGroup);
    const theirsText = applyChanges(baseLines, group.start, group.end, theirsGroup);

    if (equalLines(mineText, baseText)) {
      pieces.push(...theirsText);
    } else if (equalLines(theirsText, baseText)) {
      pieces.push(...mineText);
    } else if (equalLines(mineText, theirsText)) {
      pieces.push(...mineText);
    } else {
      // Both sides rewrote the same lines. Keep both, labelled, so nothing typed
      // is destroyed and the person can choose line by line.
      pieces.push(
        "<<<<<<< your text",
        ...mineText,
        "=======",
        ...theirsText,
        ">>>>>>> current version",
      );
      conflicts += 1;
    }
    cursor = group.end;
  }
  pieces.push(...baseLines.slice(cursor));

  return { text: pieces.join("\n"), conflicts, clean: conflicts === 0 };
}

/** A single-line field merged with the same rules, reported as a conflict. */
export function mergeLine(base: string, mine: string, theirs: string): {
  value: string;
  conflicted: boolean;
} {
  if (mine === theirs) return { value: mine, conflicted: false };
  if (mine === base) return { value: theirs, conflicted: false };
  if (theirs === base) return { value: mine, conflicted: false };
  return { value: mine, conflicted: true };
}

export type ConflictSide = { title: string; body: string; revision: number };

/**
 * What the editor knows at the moment a save is refused: the text it tried to
 * send and the revision it started from.
 *
 * The server's *current* text is deliberately not here. A 409 carries only the
 * revision number, so inventing the other side from the stale prop would show
 * the person their own old text labelled "current version" — the exact class of
 * lie this milestone exists to remove. The caller fetches the real head first.
 */
export type ConflictIntent = {
  nodeId: string;
  /** What the person calls the object, so the sheet names it rather than an id. */
  label: string;
  /** The revision the person was editing, and its text. */
  base: ConflictSide;
  /** What they typed. Never rendered as "theirs"; this is the text to protect. */
  mine: ConflictSide;
  /** Set when this conflict came from the queue rather than an inline save. */
  queuedCommandId?: string;
  /** Sequence the notebook had when the conflict was raised, for a fork base. */
  notebookSeq: number;
  /**
   * The revision the server reported in the 409, when it said. It names what the
   * caller must re-read; it is not the other side's text.
   */
  serverRevision?: number;
};

export type ConflictState = ConflictIntent & { theirs: ConflictSide };

export type ConflictDecision =
  | { choice: "keep_current" }
  | { choice: "merge"; title: string; body: string }
  | { choice: "fork"; title: string; body: string };

export type ConflictSheetProps = {
  conflict: ConflictState;
  /** Busy disables every action, so a double click cannot commit twice. */
  busy?: boolean;
  error?: string | null;
  onResolve: (decision: ConflictDecision) => void | Promise<void>;
  onClose: () => void;
  /** Injectable for tests; defaults to the real merge. */
  merge?: typeof mergeTexts;
};

export function ConflictSheet(props: ConflictSheetProps) {
  const { conflict } = props;
  const merge = props.merge ?? mergeTexts;
  const initial = useMemo(
    () => merge(conflict.base.body, conflict.mine.body, conflict.theirs.body),
    [merge, conflict.base.body, conflict.mine.body, conflict.theirs.body],
  );
  const [body, setBody] = useState(initial.text);
  const [title, setTitle] = useState(
    () => mergeLine(conflict.base.title, conflict.mine.title, conflict.theirs.title).value,
  );
  const [mode, setMode] = useState<"merge" | "theirs">("merge");
  const panelRef = useRef<HTMLDivElement>(null);

  // A new conflict replaces the old text; otherwise the sheet would show the
  // previous object's merge while claiming to be about this one.
  useEffect(() => {
    setBody(initial.text);
    setTitle(mergeLine(conflict.base.title, conflict.mine.title, conflict.theirs.title).value);
    setMode("merge");
  }, [conflict.nodeId, conflict.theirs.revision, initial.text, conflict.base.title,
      conflict.mine.title, conflict.theirs.title]);

  useEffect(() => {
    panelRef.current?.focus();
  }, [conflict.nodeId]);

  const titleMerge = mergeLine(conflict.base.title, conflict.mine.title, conflict.theirs.title);
  const keepsTitleConflict = titleMerge.conflicted;

  return (
    <div className="sheet-backdrop conflict-backdrop">
      <div
        className="conflict-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="conflict-title"
        aria-describedby="conflict-summary"
        tabIndex={-1}
        ref={panelRef}
      >
        <header className="conflict-head">
          <div>
            <p className="small muted">Revision {conflict.theirs.revision} arrived from another device</p>
            <h2 id="conflict-title">“{conflict.label}” changed while you were editing</h2>
          </div>
          <button
            type="button"
            className="quiet small"
            onClick={props.onClose}
            disabled={props.busy}
          >
            Decide later
          </button>
        </header>

        <p id="conflict-summary" className="small">
          Your text is still here. Choose what happens to it — nothing is sent
          without your answer, and closing this sheet keeps your draft on this device.
        </p>

        {initial.conflicts > 0 && (
          <p className="banner info" role="status">
            {initial.conflicts === 1 ? "One passage was" : `${initial.conflicts} passages were`} rewritten
            on both sides. Both versions are kept below, marked “your text” and “current version”.
          </p>
        )}
        {keepsTitleConflict && (
          <p className="banner info" role="status">
            The title was renamed in both places; your title is kept in the field below.
          </p>
        )}

        <div className="conflict-columns">
          <section aria-labelledby="conflict-mine">
            <h3 id="conflict-mine">Your text (revision {conflict.mine.revision})</h3>
            <pre className="conflict-text" data-testid="conflict-mine">{conflict.mine.body}</pre>
          </section>
          <section aria-labelledby="conflict-theirs">
            <h3 id="conflict-theirs">Current version (revision {conflict.theirs.revision})</h3>
            <pre className="conflict-text" data-testid="conflict-theirs">{conflict.theirs.body}</pre>
          </section>
        </div>

        <div role="group" aria-label="Resolution" className="conflict-choices">
          <button
            type="button"
            className={mode === "merge" ? "primary" : "quiet"}
            aria-pressed={mode === "merge"}
            onClick={() => setMode("merge")}
            disabled={props.busy}
          >
            Edit and merge
          </button>
          <button
            type="button"
            className={mode === "theirs" ? "primary" : "quiet"}
            aria-pressed={mode === "theirs"}
            onClick={() => setMode("theirs")}
            disabled={props.busy}
          >
            Keep current version
          </button>
        </div>

        {mode === "theirs" ? (
          <div className="conflict-preview">
            <p>
              Saving will keep revision {conflict.theirs.revision} exactly as it is and
              discard <strong>your</strong> uncommitted wording. Your draft stays on this
              device until you choose “Discard my text”.
            </p>
            <pre className="conflict-text" data-testid="conflict-preview">{conflict.theirs.body}</pre>
          </div>
        ) : (
          <div className="conflict-merge">
            <label className="field" htmlFor="conflict-title-field">
              <span>Title to save</span>
              <input
                id="conflict-title-field"
                type="text"
                value={title}
                maxLength={240}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="field" htmlFor="conflict-body-field">
              <span>Text to save (review the merged result)</span>
              <textarea
                id="conflict-body-field"
                rows={8}
                value={body}
                maxLength={24000}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
          </div>
        )}

        {props.error && <p className="banner danger" role="alert">{props.error}</p>}

        <div className="conflict-actions">
          {mode === "merge" ? (
            <button
              type="button"
              className="primary"
              disabled={props.busy || !title.trim() || !body.trim()}
              onClick={() => void props.onResolve({ choice: "merge", title, body })}
            >
              Save the merged text
            </button>
          ) : (
            <button
              type="button"
              className="primary"
              disabled={props.busy}
              onClick={() => void props.onResolve({ choice: "keep_current" })}
            >
              Keep the current version
            </button>
          )}
          <button
            type="button"
            className="quiet"
            disabled={props.busy}
            onClick={() => void props.onResolve({ choice: "fork", title, body })}
          >
            Fork and keep both
          </button>
        </div>
        <p className="small muted">
          Forking copies this notebook at the point you were reading and puts your text
          on the new branch. The current version stays untouched on this branch.
        </p>
      </div>
    </div>
  );
}
