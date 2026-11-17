import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Viewer = { id: string; role: "member" | "outreach" | "moderator" | "founder"; status: string };
let viewer: Viewer | null = null;
vi.mock("@/lib/auth/api", () => ({ getActiveApiViewer: async () => viewer }));

const objects = new Map<string, Buffer>();
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  getStorage: () => ({
    async put() {},
    async get(key: string) {
      const body = objects.get(key);
      return body ? { body, contentType: "image/webp", size: body.length } : null;
    },
    async del() {},
  }),
}));

async function setup(status: "approved" | "held" | "pending" | "rejected") {
  const { getDb } = await import("@/lib/db");
  const { uploads, users } = await import("@/lib/db/schema");
  const db = await getDb();
  const [owner] = await db
    .insert(users)
    .values({ email: `o${Math.random()}@example.org`, handle: `o_${Math.random().toString(36).slice(2, 8)}`, legalName: "Owner", status: "active" })
    .returning();
  const [up] = await db
    .insert(uploads)
    .values({ ownerId: owner.id, purpose: "cover", storageKey: "x", mime: "image/webp", bytes: 4, status })
    .returning();
  objects.set(`${up.id}/full.webp`, Buffer.from("full"));
  objects.set(`${up.id}/thumb.webp`, Buffer.from("thumb"));
  return { owner, upload: up };
}

async function get(id: string, query = "") {
  const { GET } = await import("./route");
  return GET(new NextRequest(`http://localhost:3000/media/${id}${query}`), { params: Promise.resolve({ id }) });
}

describe("GET /media/<id>", () => {
  beforeEach(() => {
    vi.resetModules();
    objects.clear();
    viewer = { id: "00000000-0000-4000-8000-000000000001", role: "member", status: "active" };
  });
  afterEach(() => vi.unstubAllEnvs());

  describe("without MEDIA_BASE_URL", () => {
    it("streams approved images exactly as before, privately cached", async () => {
      const { upload } = await setup("approved");
      const res = await get(upload.id);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("full");
      expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    });

    it("still requires a sign in", async () => {
      const { upload } = await setup("approved");
      viewer = null;
      expect((await get(upload.id)).status).toBe(401);
    });
  });

  describe("with MEDIA_BASE_URL", () => {
    beforeEach(() => vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org"));

    it("redirects an approved image to its signed media host URL, privately and uncached", async () => {
      const { upload } = await setup("approved");
      const res = await get(upload.id);
      expect(res.status).toBe(302);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      const target = new URL(res.headers.get("location")!);
      expect(target.origin).toBe("https://media.example.org");
      expect(target.pathname).toBe(`/m/${upload.id}/full.webp`);
      const { verifyMedia } = await import("@/lib/media-sign");
      expect(verifyMedia(upload.id, "full", Number(target.searchParams.get("e")), target.searchParams.get("s")!)).toBe(true);
    });

    it("redirects the thumbnail variant to the thumbnail URL", async () => {
      const { upload } = await setup("approved");
      const res = await get(upload.id, "?v=thumb");
      expect(new URL(res.headers.get("location")!).pathname).toBe(`/m/${upload.id}/thumb.webp`);
    });

    it("keeps the sign in requirement: nobody gets a media URL without being an active member", async () => {
      const { upload } = await setup("approved");
      viewer = null;
      const res = await get(upload.id);
      expect(res.status).toBe(401);
      expect(res.headers.get("location")).toBeNull();
    });

    it.each(["held", "pending"] as const)("streams a %s image to its owner directly, never via the media host", async (status) => {
      const { owner, upload } = await setup(status);
      viewer = { id: owner.id, role: "member", status: "active" };
      const res = await get(upload.id);
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.text()).toBe("full");
    });

    it("streams a held image to staff directly and 404s it for other members", async () => {
      const { upload } = await setup("held");
      viewer = { id: "00000000-0000-4000-8000-000000000002", role: "moderator", status: "active" };
      expect((await get(upload.id)).status).toBe(200);
      viewer = { id: "00000000-0000-4000-8000-000000000003", role: "member", status: "active" };
      expect((await get(upload.id)).status).toBe(404);
    });

    it("404s a rejected image for everyone", async () => {
      const { owner, upload } = await setup("rejected");
      viewer = { id: owner.id, role: "member", status: "active" };
      expect((await get(upload.id)).status).toBe(404);
    });
  });
});
