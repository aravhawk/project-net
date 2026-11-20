import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser, memoryStorage } from "@/test/mod-fixtures";
import { auditLog, uploads, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { cachedUrlsFor, purgeConfigured, purgeUpload, purgeUploads } from "./media-purge";
import { revokeUpload } from "@/lib/moderation/uploads";
import { purgeAccount, type PurgeDeps } from "@/lib/account/deletion";
import { liveMediaExpiries, signMedia } from "./media-sign";

const ID = "7d1f3c52-0b4e-4c7a-9a52-1f0d3d4a8b11";

function stubCloudflare() {
  vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
  vi.stubEnv("CLOUDFLARE_ZONE_ID", "zone123");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "tok456");
}

describe("purgeUpload", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("purges the current and next bucket URLs of both variants by URL", async () => {
    stubCloudflare();
    expect(purgeConfigured()).toBe(true);
    expect(await purgeUpload(ID)).toBe(true);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.cloudflare.com/client/v4/zones/zone123/purge_cache");
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok456");
    const { files } = JSON.parse(init.body as string) as { files: string[] };
    expect(files).toHaveLength(4);
    const [a, b] = liveMediaExpiries();
    for (const expiry of [a, b]) {
      for (const variant of ["full", "thumb"] as const) {
        expect(files).toContain(`https://media.example.org/m/${ID}/${variant}.webp?e=${expiry}&s=${signMedia(ID, variant, expiry)}`);
      }
    }
  });

  it("batches within Cloudflare's 30 URL limit and de-duplicates ids", async () => {
    stubCloudflare();
    const ids = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(await purgeUploads([...ids, ids[0]])).toBe(true);
    const sizes = fetchMock.mock.calls.map(([, init]) => (JSON.parse((init as RequestInit).body as string) as { files: string[] }).files.length);
    expect(sizes.reduce((x, y) => x + y, 0)).toBe(80);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(30);
  });

  it("does nothing without credentials, without a media host, or without ids", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    expect(purgeConfigured()).toBe(false);
    expect(await purgeUpload(ID)).toBe(true);
    stubCloudflare();
    vi.stubEnv("MEDIA_BASE_URL", "");
    expect(await purgeUpload(ID)).toBe(true);
    expect(cachedUrlsFor([ID])).toEqual([]);
    stubCloudflare();
    expect(await purgeUploads([])).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never throws: an API error or a network failure is logged and reported as false", async () => {
    stubCloudflare();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 403 }));
    expect(await purgeUpload(ID)).toBe(false);
    fetchMock.mockRejectedValueOnce(new Error("network down"));
    expect(await purgeUpload(ID)).toBe(false);
    expect(error).toHaveBeenCalled();
  });
});

describe("purge on status change", () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const makeUpload = async (ownerId: string, status: "approved" | "held") => {
    const [row] = await db.insert(uploads).values({ ownerId, purpose: "cover", storageKey: "x", mime: "image/webp", bytes: 1, status }).returning();
    return row.id;
  };

  it("revoking an approved image rejects it, deletes the bytes, audits it and purges its cached copies", async () => {
    const mod = await makeUser(db, { role: "moderator" });
    const owner = await makeUser(db);
    const id = await makeUpload(owner.id, "approved");
    const storage = memoryStorage();
    await storage.put(`${id}/full.webp`, Buffer.from("a"), "image/webp");
    await storage.put(`${id}/thumb.webp`, Buffer.from("b"), "image/webp");
    const purge = vi.fn(async () => true);

    await revokeUpload(db, mod.id, id, { storage, purge });

    expect(purge).toHaveBeenCalledWith(id);
    expect(storage.objects.size).toBe(0);
    const [row] = await db.select().from(uploads).where(eq(uploads.id, id));
    expect(row.status).toBe("rejected");
    expect((await db.select().from(auditLog)).map((r) => r.action)).toContain("upload.revoke");
  });

  it("calls Cloudflare's purge API by default when credentials are set", async () => {
    stubCloudflare();
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const mod = await makeUser(db, { role: "moderator" });
    const id = await makeUpload((await makeUser(db)).id, "approved");
    await revokeUpload(db, mod.id, id, { storage: memoryStorage() });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("only revokes approved images and does not purge otherwise", async () => {
    const mod = await makeUser(db, { role: "moderator" });
    const id = await makeUpload((await makeUser(db)).id, "held");
    const purge = vi.fn();
    await expect(revokeUpload(db, mod.id, id, { storage: memoryStorage(), purge })).rejects.toMatchObject({ code: "conflict" });
    expect(purge).not.toHaveBeenCalled();
  });

  it("an account purge purges the approved uploads after it commits, and nothing else", async () => {
    const owner = await makeUser(db, { deletionRequestedAt: new Date(Date.now() - 31 * 86400_000) });
    const approved = await makeUpload(owner.id, "approved");
    await makeUpload(owner.id, "held");
    const purged: string[][] = [];
    const deps: PurgeDeps = {
      deleteObject: async () => {},
      deleteApp: async () => {},
      deleteIdentity: async () => {},
      purgeMedia: async (ids) => void purged.push(ids),
    };
    expect(await purgeAccount(db, owner.id, deps)).toBe("purged");
    expect(purged).toEqual([[approved]]);
    expect(await db.select().from(users).where(eq(users.id, owner.id))).toHaveLength(0);
  });

  it("a failing cache purge never undoes an account purge", async () => {
    const owner = await makeUser(db, { deletionRequestedAt: new Date(Date.now() - 31 * 86400_000) });
    await makeUpload(owner.id, "approved");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps: PurgeDeps = {
      deleteObject: async () => {},
      deleteApp: async () => {},
      deleteIdentity: async () => {},
      purgeMedia: async () => {
        throw new Error("cloudflare down");
      },
    };
    expect(await purgeAccount(db, owner.id, deps)).toBe("purged");
  });

  it("skipped purges purge nothing", async () => {
    const owner = await makeUser(db);
    await makeUpload(owner.id, "approved");
    const purgeMedia = vi.fn();
    expect(await purgeAccount(db, owner.id, { deleteObject: async () => {}, deleteApp: async () => {}, deleteIdentity: async () => {}, purgeMedia })).toBe("skipped");
    expect(purgeMedia).not.toHaveBeenCalled();
  });
});
