import {
  parseEnvelope,
  type OutwardDestination,
  type OutwardEnvelope,
} from "../domain/outwardEnvelope";

export type { OutwardDestination, OutwardEnvelope } from "../domain/outwardEnvelope";

/**
 * The authorization read could not be completed or could not be trusted. The
 * caller must treat this as "nothing may leave"; there is no partial result.
 */
export class EnvelopeUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvelopeUnavailable";
  }
}

/**
 * How long the sharing-state read may take before it is treated as unavailable
 * (R3-6): the same bound as the print release check. Without one a hung request
 * left the preview and the print preparation waiting forever, neither held nor
 * released.
 */
export const ENVELOPE_READ_TIMEOUT_MS = 10_000;

/**
 * One fetch of the destination-specific authorization envelope (handbook M1.4).
 * The server reads sources, observations, the transitive blocker set and the
 * branch revision in one transaction; this returns that answer whole.
 */
export async function fetchOutwardEnvelope(
  blueprintId: string,
  branchId: string,
  destination: OutwardDestination,
  options: { timeoutMs?: number } = {},
): Promise<OutwardEnvelope> {
  const query = new URLSearchParams({ destination, branch_id: branchId });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? ENVELOPE_READ_TIMEOUT_MS);
  // The bound stays armed until the body has been read, so a server that sends the
  // status line and then stalls cannot hang the read either (compare R2-10).
  try {
    let response: Response;
    try {
      response = await fetch(
        `/api/blueprints/${encodeURIComponent(blueprintId)}/outward-envelope?${query.toString()}`,
        { cache: "no-store", credentials: "same-origin", signal: controller.signal },
      );
    } catch {
      throw new EnvelopeUnavailable(
        controller.signal.aborted
          ? "The sharing state did not answer in time, so nothing is shown or released."
          : "The sharing state could not be read.",
      );
    }
    if (!response.ok) {
      throw new EnvelopeUnavailable(`The sharing state could not be read (${response.status}).`);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new EnvelopeUnavailable(
        controller.signal.aborted
          ? "The sharing state did not answer in time, so nothing is shown or released."
          : "The sharing state could not be read.",
      );
    }
    return readEnvelope(body);
  } finally {
    clearTimeout(timer);
  }
}

function readEnvelope(body: unknown): OutwardEnvelope {
  const envelope = parseEnvelope(body);
  if (!envelope) throw new EnvelopeUnavailable("The sharing state could not be read: incomplete answer.");
  return envelope;
}

/**
 * The server refused to release a prepared print. `code` is the server's name for
 * why: `print_expired`, `print_generation_mismatch` (the sharing state or branch
 * moved on, or the wrong generation was named) or `print_unknown` (not prepared
 * here, or the app restarted). Anything else, including a network failure, is
 * `print_unverified`: a print that could not be checked does not go out.
 */
export class PrintRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "PrintRefused";
  }
}

/**
 * How long the release check may take before the print is treated as unverified.
 * Without a bound a hung connection left the sheet waiting forever, and a sheet
 * that is not released must not be printable (R1-4).
 */
export const PRINT_RELEASE_TIMEOUT_MS = 10_000;

/** The last check before the printer: unexpired, and still the same generation. */
export async function releasePrintArtifact(
  blueprintId: string,
  artifact: { envelopeId: string; generationId: string },
  options: { timeoutMs?: number } = {},
): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? PRINT_RELEASE_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(`/api/blueprints/${encodeURIComponent(blueprintId)}/print-artifacts/release`, {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ envelope_id: artifact.envelopeId, generation_id: artifact.generationId }),
      signal: controller.signal,
    });
  } catch {
    clearTimeout(timer);
    throw new PrintRefused(
      "print_unverified",
      controller.signal.aborted
        ? "The print check did not answer in time, so it did not go out."
        : "The print could not be checked, so it did not go out.",
    );
  }
  if (response.ok) {
    clearTimeout(timer);
    return;
  }
  // R2-10: the bound stays armed while the refusal body is read, so a server that
  // sends the status line and then stalls cannot leave the print waiting forever.
  let code = "print_unverified";
  let message = "The print could not be checked, so it did not go out.";
  try {
    const body = (await response.json()) as { code?: unknown; message?: unknown };
    if (typeof body.code === "string") code = body.code;
    if (typeof body.message === "string") message = body.message;
  } catch {
    // keep the fail-closed defaults (an aborted or unreadable body included)
  } finally {
    clearTimeout(timer);
  }
  throw new PrintRefused(code, message);
}
