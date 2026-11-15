import { beforeEach, describe, expect, it, vi } from "vitest";

/** In-memory stand-in for a Netlify Blobs store, recording the options each call was made with. */
const objects = new Map<string, { data: Uint8Array; metadata: Record<string, unknown> }>();
const getStore = vi.fn((opts: { name: string; consistency?: string }) => ({
  opts,
  async set(key: string, blob: Blob, o: { metadata: Record<string, unknown>; onlyIfNew?: boolean }) {
    if (o.onlyIfNew && objects.has(key)) return { modified: false };
    objects.set(key, { data: new Uint8Array(await blob.arrayBuffer()), metadata: o.metadata });
    return { modified: true, etag: "e" };
  },
  async getWithMetadata(key: string) {
    const o = objects.get(key);
    if (!o) return null;
    return { data: new Blob([o.data as BlobPart]).stream(), metadata: o.metadata, etag: "e" };
  },
  async delete(key: string) {
    objects.delete(key);
  },
}));
vi.mock("@netlify/blobs", () => ({ getStore }));

const { blobStoreName, createNetlifyBlobStorage } = await import("./storage");

beforeEach(() => {
  objects.clear();
  getStore.mockClear();
});

describe("Netlify Blobs storage", () => {
  it("keeps production, previews and local development in separate stores", () => {
    expect(blobStoreName("production")).toBe("uploads");
    expect(blobStoreName("deploy-preview")).toBe("uploads-preview");
    expect(blobStoreName("branch-deploy")).toBe("uploads-preview");
    expect(blobStoreName("dev")).toBe("uploads-dev");
    expect(blobStoreName("")).toBe("uploads-dev");
  });

  it("round-trips bytes with their content type and size, using strong consistency", async () => {
    const s = createNetlifyBlobStorage("uploads");
    const bytes = Buffer.from("not really a webp");
    await s.put("abc/full.webp", bytes, "image/webp");
    const got = await s.get("abc/full.webp");
    expect(got).toMatchObject({ contentType: "image/webp", size: bytes.length });
    const read = Buffer.from(await new Response(got!.body as ReadableStream).arrayBuffer());
    expect(read.equals(bytes)).toBe(true);
    // Strong consistency so a deleted or revoked image is gone at once (the default is eventual, up to 60 s).
    expect(getStore).toHaveBeenCalledWith({ name: "uploads", consistency: "strong" });
  });

  it("never overwrites an existing object, returns null when missing, and deletes", async () => {
    const s = createNetlifyBlobStorage("uploads");
    await s.put("abc/thumb.webp", Buffer.from("a"), "image/webp");
    await expect(s.put("abc/thumb.webp", Buffer.from("b"), "image/webp")).rejects.toThrow(/already exists/);
    await s.del("abc/thumb.webp");
    expect(await s.get("abc/thumb.webp")).toBeNull();
  });

  it("rejects unsafe keys before touching the store", async () => {
    const s = createNetlifyBlobStorage("uploads");
    await expect(s.put("../etc/passwd", Buffer.from("x"), "image/webp")).rejects.toThrow(/Invalid storage key/);
    await expect(s.get("/abs")).rejects.toThrow(/Invalid storage key/);
    expect(getStore).not.toHaveBeenCalled();
  });
});
