import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";

const objects = new Map<string, Buffer>();
let storageFails = false;
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  getStorage: () => ({
    async put(key: string, bytes: Buffer) {
      objects.set(key, bytes);
    },
    async get(key: string) {
      if (storageFails) throw new Error("blob down");
      const body = objects.get(key);
      return body ? { body, contentType: "image/png", size: body.length } : null;
    },
    async del(key: string) {
      objects.delete(key);
    },
  }),
}));

const MEDIA = "https://media.example.org";
const BYTES = Buffer.from("RIFF....WEBPfake");

async function setup(status: "approved" | "held" | "pending" | "rejected" = "approved") {
  const { getDb } = await import("@/lib/db");
  const { uploads, users } = await import("@/lib/db/schema");
  const db = await getDb();
  const [u] = await db
    .insert(users)
    .values({ email: `m${Math.random()}@example.org`, handle: `m_${Math.random().toString(36).slice(2, 8)}`, legalName: "Media Owner", status: "active" })
    .returning();
  const [up] = await db
    .insert(uploads)
    .values({ ownerId: u.id, purpose: "cover", storageKey: "x", mime: "image/webp", bytes: BYTES.length, status })
    .returning();
  objects.set(`${up.id}/full.webp`, BYTES);
  objects.set(`${up.id}/thumb.webp`, Buffer.from("thumb-bytes"));
  return { db, owner: u, upload: up, uploads, users };
}

async function call(path: string, headers: Record<string, string> = { host: "media.example.org" }) {
  const { GET } = await import("./route");
  const req = new NextRequest(`${MEDIA}${path}`, { headers });
  const parts = new URL(`${MEDIA}${path}`).pathname.split("/");
  return GET(req, { params: Promise.resolve({ id: parts[2], file: parts[3] }) });
}

describe("GET /m/<id>/<variant>.webp", () => {
  beforeEach(() => {
    vi.resetModules();
    objects.clear();
    storageFails = false;
    vi.stubEnv("MEDIA_BASE_URL", MEDIA);
  });
  afterEach(() => vi.unstubAllEnvs());

  const signed = async (id: string, variant: "full" | "thumb" = "full", nowMs = Date.now()) => {
    const { signedMediaPath } = await import("@/lib/media-sign");
    const { mediaExpiry } = await import("@/lib/media-sign");
    return signedMediaPath(id, variant, mediaExpiry(nowMs));
  };

  const expect404 = (res: Response) => {
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("no-store");
  };

  it("streams an approved image with public, expiry-bound cache headers and locked-down response headers", async () => {
    const { upload } = await setup();
    const res = await call(await signed(upload.id));
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(BYTES)).toBe(true);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe("inline");
    expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    const cc = res.headers.get("cache-control")!;
    const ttl = Number(/max-age=(\d+)/.exec(cc)![1]);
    expect(cc).toBe(`public, max-age=${ttl}, s-maxage=${ttl}, immutable`);
    expect(ttl).toBeGreaterThan(6 * 3600 - 5);
    expect(ttl).toBeLessThanOrEqual(12 * 3600);
    expect(res.headers.get("set-cookie")).toBeNull();
    // Netlify's CDN must not cache it (it would skip the approval check and ignore Cloudflare purges).
    expect(res.headers.get("netlify-cdn-cache-control")).toBe("no-store");
  });

  it("serves the thumbnail variant", async () => {
    const { upload } = await setup();
    const res = await call(await signed(upload.id, "thumb"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("thumb-bytes");
  });

  it("answers a conditional request with 304 and the same cache headers", async () => {
    const { upload } = await setup();
    const res = await call(await signed(upload.id), { host: "media.example.org", "if-none-match": `"${upload.id}-full"` });
    expect(res.status).toBe(304);
    expect(res.headers.get("cache-control")).toMatch(/^public, max-age=\d+, s-maxage=\d+, immutable$/);
  });

  it.each(["held", "pending", "rejected"] as const)("404s a %s upload, uncacheable, even with a valid signature", async (status) => {
    const { upload } = await setup(status);
    expect404(await call(await signed(upload.id)));
  });

  it("stops serving the moment an approved upload is no longer approved, and when its owner is deleted", async () => {
    const { upload, db, uploads, users, owner } = await setup();
    const path = await signed(upload.id);
    expect((await call(path)).status).toBe(200);
    await db.update(users).set({ status: "deleted" }).where(eq(users.id, owner.id));
    expect404(await call(path));
    await db.update(users).set({ status: "active" }).where(eq(users.id, owner.id));
    expect((await call(path)).status).toBe(200);
    await db.update(uploads).set({ status: "rejected" }).where(eq(uploads.id, upload.id));
    expect404(await call(path));
  });

  it("404s a missing upload, a bad id, a bad file name and missing or garbage parameters", async () => {
    const { upload } = await setup();
    const good = await signed(upload.id);
    const missing = "6b1b3b4e-8f0a-4b0e-8a4e-0c2f0f1d9a77";
    expect404(await call(await signed(missing)));
    expect404(await call(good.replace(`/${upload.id}/`, "/not-a-uuid/")));
    expect404(await call(good.replace("full.webp", "full.png")));
    expect404(await call(good.replace(/\?.*/, "")));
    expect404(await call(good.replace(/&s=.*/, "")));
    expect404(await call(good.replace(/e=\d+/, "e=abc")));
  });

  it("404s a tampered signature, another upload's signature and the wrong variant", async () => {
    const a = await setup();
    const b = await setup();
    const good = await signed(a.upload.id);
    expect404(await call(good.slice(0, -2) + (good.endsWith("AA") ? "BB" : "AA")));
    expect404(await call(good.replace(a.upload.id, b.upload.id)));
    expect404(await call(good.replace("full.webp", "thumb.webp")));
  });

  it("404s an expired URL and one whose expiry was extended by hand", async () => {
    const { upload } = await setup();
    const { mediaExpiry } = await import("@/lib/media-sign");
    const old = Date.now() - 13 * 3600 * 1000;
    expect404(await call(await signed(upload.id, "full", old)));
    const extended = (await signed(upload.id)).replace(/e=\d+/, `e=${mediaExpiry() + 6 * 3600}`);
    expect404(await call(extended));
  });

  it("answers only on the media host", async () => {
    const { upload } = await setup();
    const path = await signed(upload.id);
    expect404(await call(path, { host: "theprojectnet.com" }));
    expect404(await call(path, { host: "media.example.org.evil.test" }));
    expect404(await call(path, {}));
    expect((await call(path, { host: "MEDIA.example.org" })).status).toBe(200);
    expect((await call(path, { host: "media.example.org." })).status).toBe(200);
    expect((await call(path, { host: "media.example.org:443" })).status).toBe(200);
    expect404(await call(path, { host: "media.example.org:8443" }));
  });

  it("does not exist without MEDIA_BASE_URL", async () => {
    const { upload } = await setup();
    const path = await signed(upload.id);
    vi.stubEnv("MEDIA_BASE_URL", "");
    expect404(await call(path));
  });

  it("reports a storage failure as a retryable, uncacheable error, and a vanished object as 404", async () => {
    const { upload } = await setup();
    const path = await signed(upload.id);
    storageFails = true;
    const down = await call(path);
    expect(down.status).toBe(503);
    expect(down.headers.get("cache-control")).toBe("no-store");
    storageFails = false;
    objects.clear();
    expect404(await call(path));
  });
});
