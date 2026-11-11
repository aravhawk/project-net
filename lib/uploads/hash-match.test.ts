import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser, memoryStorage, png } from "@/test/mod-fixtures";
import { auditLog, uploads } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { HashMatchProvider } from "@/lib/moderation/hash-match";
import { getHashMatchProvider, noopHashMatchProvider, setHashMatchProvider } from "@/lib/moderation/hash-match";
import type { ModerationProvider } from "@/lib/moderation/provider";
import { createUpload } from "./service";

function scanner() {
  const s = {
    name: "mock",
    calls: 0,
    async moderateImage() {
      s.calls++;
      return { provider: "mock", categories: {}, flagged: false };
    },
  };
  return s satisfies ModerationProvider & { calls: number };
}

describe("hash matching in the upload pipeline", () => {
  let db: Db;
  let ownerId: string;
  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(async () => {
    db = await createTestDb();
    ownerId = (await makeUser(db)).id;
    storage = memoryStorage();
    setHashMatchProvider(undefined);
  });

  it("ships as a no-op that matches nothing, and says it is not configured", async () => {
    expect(getHashMatchProvider()).toBe(noopHashMatchProvider);
    expect(noopHashMatchProvider.configured).toBe(false);
    expect(await noopHashMatchProvider.check({ image: Buffer.alloc(1), original: Buffer.alloc(1), ownerId, purpose: "inline" })).toEqual({ matched: false });
    const res = await createUpload(db, ownerId, { purpose: "inline", bytes: await png() }, { storage, provider: scanner() });
    expect(res.status).toBe("approved");
  });

  it("a match rejects, stores nothing, skips the model scan, keeps evidence metadata and audits as critical", async () => {
    const hash: HashMatchProvider = {
      name: "vendor",
      configured: true,
      async check() {
        return { matched: true, list: "csam", matchId: "m-123", confidence: 0.99, evidence: { vendorCase: "c1" } };
      },
    };
    const model = scanner();
    const res = await createUpload(db, ownerId, { purpose: "avatar", bytes: await png(200, 200) }, { storage, provider: model, hashMatch: hash });

    expect(res).toEqual({ id: res.id, status: "rejected", url: null }); // nothing that hints at why
    expect(storage.objects.size).toBe(0); // never stored, full or thumbnail
    expect(model.calls).toBe(0); // runs before the OpenAI scan

    const [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row).toMatchObject({ status: "rejected", ownerId, purpose: "avatar", storageKey: "withheld" });
    const scores = row.scores as { severity: string; hashMatch: Record<string, unknown> };
    expect(scores.severity).toBe("critical");
    expect(scores.hashMatch).toMatchObject({ provider: "vendor", list: "csam", matchId: "m-123", confidence: 0.99, evidence: { vendorCase: "c1" } });
    expect(String(scores.hashMatch.sha256)).toMatch(/^[0-9a-f]{64}$/);

    const [log] = await db.select().from(auditLog).where(eq(auditLog.action, "upload.hash_match"));
    expect(log).toMatchObject({ actorId: null, targetType: "upload", targetId: res.id });
    expect(log.meta).toMatchObject({ severity: "critical", ownerId, list: "csam", matchId: "m-123" });
  });

  it("the registered provider is used by default and is given the re-encoded image and the original", async () => {
    let seen: { image: number; original: number } | null = null;
    setHashMatchProvider({
      name: "vendor",
      configured: true,
      async check(input) {
        seen = { image: input.image.length, original: input.original.length };
        return { matched: false };
      },
    });
    const bytes = await png(120, 80);
    const res = await createUpload(db, ownerId, { purpose: "inline", bytes }, { storage, provider: scanner() });
    expect(res.status).toBe("approved");
    expect(seen).toMatchObject({ original: bytes.length });
    expect(seen!.image).toBeGreaterThan(0);
    setHashMatchProvider(undefined);
  });

  it("fails closed when the vendor errors: nothing stored, no row, the member is asked to retry", async () => {
    const down: HashMatchProvider = {
      name: "vendor",
      configured: true,
      async check() {
        throw new Error("timeout");
      },
    };
    const model = scanner();
    await expect(createUpload(db, ownerId, { purpose: "inline", bytes: await png() }, { storage, provider: model, hashMatch: down })).rejects.toMatchObject({
      code: "scan_unavailable",
    });
    expect(storage.objects.size).toBe(0);
    expect(model.calls).toBe(0);
    expect(await db.select().from(uploads)).toHaveLength(0);
  });
});
