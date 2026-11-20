import { describe, expect, it } from "vitest";
import { ArtifactError, MAX_ARTIFACT_BYTES, uploadArtifact } from "./artifacts";

type Seen = { url: string; method: string; auth: string | undefined; type: string | undefined; bytes: number };

function stub(status = 204, seen: Seen[] = []): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    seen.push({ url, method: String(init.method), auth: headers.authorization, type: headers["content-type"], bytes: (init.body as Uint8Array).byteLength });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
}

const base = { appsUrl: "https://apps.test", slug: "lk-abc123", token: "deploy-token", sleep: async () => undefined };

describe("uploadArtifact", () => {
  it("PUTs the bytes to /_artifact/<slug>/<name> with the deploy token", async () => {
    const seen: Seen[] = [];
    await uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(10), contentType: "image/gif", fetch: stub(204, seen) });
    expect(seen).toEqual([{ url: "https://apps.test/_artifact/lk-abc123/demo.gif", method: "PUT", auth: "Bearer deploy-token", type: "image/gif", bytes: 10 }]);
  });

  it.each(["Demo.gif", ".hidden", "a/b.png", "", "x".repeat(61), "ü.png"])("refuses the name %j before any request", async (name) => {
    const seen: Seen[] = [];
    await expect(uploadArtifact({ ...base, name, bytes: new Uint8Array(1), fetch: stub(204, seen) })).rejects.toThrow(ArtifactError);
    expect(seen).toEqual([]);
  });

  it("refuses a file over 8 MB", async () => {
    await expect(uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(MAX_ARTIFACT_BYTES + 1), fetch: stub() })).rejects.toThrow(/over 8 MB/);
    await expect(uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(MAX_ARTIFACT_BYTES), fetch: stub() })).resolves.toBeUndefined();
  });

  it("fails with a plain error when the Worker refuses, and retries a 5xx first", async () => {
    await expect(uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(1), fetch: stub(403) })).rejects.toThrow(/failed \(403\)/);
    const seen: Seen[] = [];
    await expect(uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(1), fetch: stub(503, seen) })).rejects.toThrow(/failed \(503\)/);
    expect(seen.length).toBeGreaterThan(1);
  });

  it("fails with a plain error when the connection drops", async () => {
    const fetchFail = (async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    await expect(uploadArtifact({ ...base, name: "demo.gif", bytes: new Uint8Array(1), fetch: fetchFail })).rejects.toThrow(/connection dropped/);
  });
});
