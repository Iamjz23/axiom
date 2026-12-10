import { afterEach, describe, expect, it, vi } from "vitest";
import { EnvelopeUnavailable, fetchOutwardEnvelope, PrintRefused, releasePrintArtifact } from "../../src/api/envelope";

const reply = (status: number, body: unknown) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));

afterEach(() => vi.unstubAllGlobals());

describe("the print release gate", () => {
  it("passes when the server releases the artifact", async () => {
    const fetchMock = reply(200, { released: true });
    vi.stubGlobal("fetch", fetchMock);
    await expect(releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" })).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/blueprints/bp_1/print-artifacts/release");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ envelope_id: "env_1", generation_id: "gen_1" });
  });

  it("surfaces the server's named refusal", async () => {
    for (const [status, code] of [
      [410, "print_expired"],
      [409, "print_generation_mismatch"],
      [404, "print_unknown"],
    ] as const) {
      vi.stubGlobal("fetch", reply(status, { code, message: "Prepare it again." }));
      await expect(
        releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" }),
      ).rejects.toMatchObject({ name: "PrintRefused", code });
    }
  });

  it("fails closed when the check itself cannot be made", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(
      releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" }),
    ).rejects.toBeInstanceOf(PrintRefused);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>", { status: 502 })));
    await expect(
      releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" }),
    ).rejects.toMatchObject({ code: "print_unverified" });
  });
});

describe("R1-4: a release that never answers is unverified", () => {
  it("aborts the request and names print_unverified when the timeout passes", async () => {
    let signalSeen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signalSeen = init.signal ?? undefined;
        // A connection that hangs until it is aborted.
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );
    const outcome = releasePrintArtifact(
      "bp_1",
      { envelopeId: "env_1", generationId: "gen_1" },
      { timeoutMs: 20 },
    );
    await expect(outcome).rejects.toMatchObject({ name: "PrintRefused", code: "print_unverified" });
    await expect(outcome).rejects.toThrow(/in time/);
    expect(signalSeen?.aborted).toBe(true);
  });

  it("keeps the bound while a refusal body is still being read (R2-10)", async () => {
    let signalSeen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        signalSeen = init.signal ?? undefined;
        // The status line arrives, then the body stalls until the request is aborted.
        const body = new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError")),
            );
          },
        });
        return new Response(body, { status: 409 });
      }),
    );
    await expect(
      releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" }, { timeoutMs: 30 }),
    ).rejects.toMatchObject({ name: "PrintRefused", code: "print_unverified" });
    expect(signalSeen?.aborted).toBe(true);
  });

  it("does not abort a release that answers in time", async () => {
    vi.stubGlobal("fetch", reply(200, { released: true }));
    await expect(
      releasePrintArtifact("bp_1", { envelopeId: "env_1", generationId: "gen_1" }, { timeoutMs: 1000 }),
    ).resolves.toBeUndefined();
  });
});

describe("the envelope read", () => {
  it("returns no envelope when the read fails or is incomplete", async () => {
    vi.stubGlobal("fetch", reply(500, { code: "internal", message: "locked" }));
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "print")).rejects.toBeInstanceOf(EnvelopeUnavailable);
    vi.stubGlobal("fetch", reply(200, { envelope_id: "env_1" }));
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "print")).rejects.toBeInstanceOf(EnvelopeUnavailable);
  });
});

describe("R3-6: an envelope read that never answers is unavailable, not a hang", () => {
  it("aborts the request and says it did not answer in time", async () => {
    let signalSeen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signalSeen = init.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        });
      }),
    );
    const outcome = fetchOutwardEnvelope("bp_1", "br_1", "markdown", { timeoutMs: 20 });
    await expect(outcome).rejects.toBeInstanceOf(EnvelopeUnavailable);
    await expect(outcome).rejects.toThrow(/in time/);
    expect(signalSeen?.aborted).toBe(true);
  });

  it("keeps the bound while the body is still being read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = new ReadableStream({
          start(controller) {
            init.signal?.addEventListener("abort", () =>
              controller.error(new DOMException("aborted", "AbortError")),
            );
          },
        });
        return new Response(body, { status: 200 });
      }),
    );
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "markdown", { timeoutMs: 30 })).rejects.toThrow(/in time/);
  });

  it("does not abort a read that answers in time", async () => {
    const fetchMock = reply(500, { code: "internal" });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "print", { timeoutMs: 1000 })).rejects.toThrow(/\(500\)/);
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(false);
  });
});
