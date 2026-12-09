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

describe("the envelope read", () => {
  it("returns no envelope when the read fails or is incomplete", async () => {
    vi.stubGlobal("fetch", reply(500, { code: "internal", message: "locked" }));
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "print")).rejects.toBeInstanceOf(EnvelopeUnavailable);
    vi.stubGlobal("fetch", reply(200, { envelope_id: "env_1" }));
    await expect(fetchOutwardEnvelope("bp_1", "br_1", "print")).rejects.toBeInstanceOf(EnvelopeUnavailable);
  });
});
