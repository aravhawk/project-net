import { describe, expect, it, beforeEach, vi } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { jpeg, makeUser, memoryStorage, png, solid } from "@/test/mod-fixtures";
import { auditLog, rateLimits, uploads } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { ModerationProvider, ModerationResult } from "@/lib/moderation/provider";
import { createUpload, canViewUpload, getOwnUpload, retryOwnUpload, retryPendingUploads, MAX_MODERATION_ATTEMPTS } from "./service";
import { MAX_UPLOAD_BYTES, sniffImage } from "./image";
import { UserError } from "@/lib/errors";

function provider(impl: () => Promise<ModerationResult>): ModerationProvider & { calls: number } {
  const p = {
    name: "mock",
    calls: 0,
    async moderateImage() {
      p.calls++;
      return impl();
    },
  };
  return p;
}
const clean = (): ModerationResult => ({ provider: "mock", categories: { sexual: 0.001, violence: 0.1 }, flagged: false });

describe("upload pipeline", () => {
  let db: Db;
  let storage: ReturnType<typeof memoryStorage>;
  let ownerId: string;
  beforeEach(async () => {
    db = await createTestDb();
    storage = memoryStorage();
    ownerId = (await makeUser(db)).id;
  });

  const run = async (bytes: Buffer, purpose: "avatar" | "cover" | "inline", p: ModerationProvider) =>
    createUpload(db, ownerId, { purpose, bytes }, { storage, provider: p });

  it("approves a clean image, stores full + thumb as WebP, and strips metadata", async () => {
    const withExif = await sharp(solid(400, 200)).jpeg().withExif({ IFD0: { Copyright: "secret" } }).withMetadata({ orientation: 6 }).toBuffer();
    const res = await run(withExif, "inline", provider(async () => clean()));
    expect(res.status).toBe("approved");
    expect(res.url).toBe(`/media/${res.id}`);
    const full = storage.objects.get(`${res.id}/full.webp`)!;
    const thumb = storage.objects.get(`${res.id}/thumb.webp`)!;
    const fm = await sharp(full).metadata();
    expect(fm.format).toBe("webp");
    expect(fm.exif).toBeUndefined();
    expect(fm.icc).toBeUndefined();
    // EXIF orientation 6 rotates 400x200 into 200x400.
    expect([fm.width, fm.height]).toEqual([200, 400]);
    expect((await sharp(thumb).metadata()).format).toBe("webp");
    const [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.status).toBe("approved");
    expect(row.mime).toBe("image/webp");
    expect(row.storageKey).toBe(`${res.id}/full.webp`);
  });

  it("limits dimensions: 2400 long edge, 480 thumb, never enlarges", async () => {
    const big = await sharp(solid(3000, 1500)).png().toBuffer();
    const res = await run(big, "cover", provider(async () => clean()));
    const full = await sharp(storage.objects.get(`${res.id}/full.webp`)!).metadata();
    const thumb = await sharp(storage.objects.get(`${res.id}/thumb.webp`)!).metadata();
    expect([full.width, full.height]).toEqual([2400, 1200]);
    expect([thumb.width, thumb.height]).toEqual([480, 240]);
    const small = await run(await png(100, 60), "inline", provider(async () => clean()));
    expect((await sharp(storage.objects.get(`${small.id}/full.webp`)!).metadata()).width).toBe(100);
  });

  it("crops avatars to 512 and 128 squares", async () => {
    const res = await run(await jpeg(900, 600), "avatar", provider(async () => clean()));
    const full = await sharp(storage.objects.get(`${res.id}/full.webp`)!).metadata();
    const thumb = await sharp(storage.objects.get(`${res.id}/thumb.webp`)!).metadata();
    expect([full.width, full.height]).toEqual([512, 512]);
    expect([thumb.width, thumb.height]).toEqual([128, 128]);
  });

  it("holds mid-band scores (owner sees it, others do not)", async () => {
    const res = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { sexual: 0.5 }, flagged: false })));
    expect(res.status).toBe("held");
    expect(res.url).toBe(`/media/${res.id}`);
    expect(canViewUpload({ id: ownerId, role: "member", status: "active" }, { status: "held", ownerId })).toBe(true);
    expect(canViewUpload({ id: "other", role: "member", status: "active" }, { status: "held", ownerId })).toBe(false);
    expect(canViewUpload({ id: "mod", role: "moderator", status: "active" }, { status: "held", ownerId })).toBe(true);
  });

  it("is stricter for avatars than inline images", async () => {
    const p = () => provider(async () => ({ provider: "mock", categories: { sexual: 0.3 }, flagged: false }));
    expect((await run(await png(), "inline", p())).status).toBe("approved");
    expect((await run(await png(), "avatar", p())).status).toBe("held");
  });

  it("rejects above the high threshold, audits, and deletes the blobs", async () => {
    const res = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { "violence/graphic": 0.95 }, flagged: true })));
    expect(res).toEqual({ id: res.id, status: "rejected", url: null });
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "upload.reject"));
    expect(log).toHaveLength(1);
    expect(log[0].meta).toMatchObject({ severity: "elevated" });
    expect(storage.objects.size).toBe(0);
    expect(canViewUpload({ id: ownerId, role: "founder", status: "active" }, { status: "rejected", ownerId })).toBe(false);
  });

  it("rejects ANY non-trivial sexual/minors score with critical severity and preserves evidence", async () => {
    const res = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { "sexual/minors": 0.02 }, flagged: false })));
    expect(res.status).toBe("rejected");
    const crit = await db.select().from(auditLog).where(eq(auditLog.action, "upload.reject.critical"));
    expect(crit).toHaveLength(1);
    expect(storage.objects.size).toBe(2); // kept, never served
    const trivial = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { "sexual/minors": 0.002 }, flagged: false })));
    expect(trivial.status).toBe("approved");
  });

  it("fails closed on provider errors and the cron retry resolves them", async () => {
    const failing = provider(async () => {
      throw new Error("timeout");
    });
    const res = await run(await png(), "inline", failing);
    expect(res.status).toBe("pending");
    let [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.attempts).toBe(1);
    expect(row.status).toBe("pending");

    const ok = provider(async () => clean());
    const report = await retryPendingUploads(db, { storage, provider: ok });
    expect(report).toMatchObject({ checked: 1, resolved: 1 });
    [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.status).toBe("approved");
  });

  it("keeps an upload pending when the storage read fails, and rejects it only when the object is confirmed missing (#36)", async () => {
    const failing = provider(async () => {
      throw new Error("down");
    });
    const res = await run(await png(), "inline", failing);
    const flaky = { ...storage, get: async () => { throw new Error("blob store timeout"); } };
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const report = await retryPendingUploads(db, { storage: flaky as typeof storage, provider: provider(async () => clean()) });
    errSpy.mockRestore();
    expect(report).toMatchObject({ checked: 1, resolved: 0, stillPending: 1 });
    let [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row).toMatchObject({ status: "pending", attempts: 1 });

    const missing = { ...storage, get: async () => null };
    expect(await retryPendingUploads(db, { storage: missing as typeof storage, provider: provider(async () => clean()) })).toMatchObject({ resolved: 1 });
    [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.status).toBe("rejected");
  });

  it("stops starting uploads once its time budget is spent and takes the untried ones first next time (#15)", async () => {
    const failing = provider(async () => {
      throw new Error("down");
    });
    const first = await run(await png(), "inline", failing);
    const second = await run(await png(), "inline", failing);
    const slow = provider(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      throw new Error("still down");
    });
    const report = await retryPendingUploads(db, { storage, provider: slow }, 25, 30);
    expect(report).toMatchObject({ checked: 1, deferred: 1 });
    const attempts = async (id: string) => (await db.select().from(uploads).where(eq(uploads.id, id)))[0].attempts;
    expect([await attempts(first.id), await attempts(second.id)].sort()).toEqual([1, 2]);
    await retryPendingUploads(db, { storage, provider: slow }, 25, 30);
    expect([await attempts(first.id), await attempts(second.id)]).toEqual([2, 2]);
  });

  it("escalates to held after the last failed attempt", async () => {
    const failing = provider(async () => {
      throw new Error("down");
    });
    const res = await run(await png(), "inline", failing);
    for (let i = 1; i < MAX_MODERATION_ATTEMPTS; i++) await retryPendingUploads(db, { storage, provider: failing });
    const [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.status).toBe("held");
    expect(row.attempts).toBe(MAX_MODERATION_ATTEMPTS);
    // No longer retried.
    expect((await retryPendingUploads(db, { storage, provider: failing })).checked).toBe(0);
  });

  it("forces the outcome when no provider is configured", async () => {
    const approve = provider(async () => ({ provider: "none", categories: {}, flagged: false, override: "approve" }));
    const res = await run(await png(), "inline", approve);
    expect(res.status).toBe("approved");
    const [row] = await db.select().from(uploads).where(eq(uploads.id, res.id));
    expect(row.scores).toEqual({ provider: "none" });
    const hold = provider(async () => ({ provider: "none", categories: {}, flagged: false, override: "hold" }));
    expect((await run(await png(), "inline", hold)).status).toBe("held");
  });

  it("validates magic bytes, never the client mime", async () => {
    expect(sniffImage(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>".padEnd(40)))).toBeNull();
    const p = provider(async () => clean());
    await expect(run(Buffer.from("<script>alert(1)</script>".padEnd(64)), "inline", p)).rejects.toMatchObject({ code: "invalid_image" });
    // PNG header with garbage body.
    const fake = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
    await expect(run(fake, "inline", p)).rejects.toBeInstanceOf(UserError);
    expect(p.calls).toBe(0);
    expect(storage.objects.size).toBe(0);
  });

  it("detects avif and rejects heic-like containers", async () => {
    const avif = await sharp(solid(32, 32)).avif().toBuffer();
    expect(sniffImage(avif)).toBe("avif");
    expect((await run(avif, "inline", provider(async () => clean()))).status).toBe("approved");
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypheic"), Buffer.alloc(32)]);
    expect(sniffImage(heic)).toBeNull();
  });

  it("rejects oversize bytes and decompression bombs", async () => {
    const p = provider(async () => clean());
    await expect(run(Buffer.alloc(MAX_UPLOAD_BYTES + 1), "inline", p)).rejects.toMatchObject({ code: "too_large" });
    // 9000 x 9000 = 81 MP, tiny on disk.
    const bomb = await sharp({ create: { width: 9000, height: 9000, channels: 3, background: "#000" } }).png({ compressionLevel: 9 }).toBuffer();
    expect(bomb.length).toBeLessThan(MAX_UPLOAD_BYTES);
    await expect(run(bomb, "cover", p)).rejects.toMatchObject({ code: "invalid_image" });
  });

  it("rejects animated images for avatar/cover but takes the first frame for inline", async () => {
    const f = (c: string) => sharp(solid(40, 30, c)).png().toBuffer();
    const gif = await sharp([await f("#f00"), await f("#0f0")], { join: { animated: true } }).gif().toBuffer();
    const p = provider(async () => clean());
    await expect(run(gif, "avatar", p)).rejects.toMatchObject({ code: "invalid_image" });
    await expect(run(gif, "cover", p)).rejects.toMatchObject({ code: "invalid_image" });
    const res = await run(gif, "inline", p);
    expect(res.status).toBe("approved");
    expect((await sharp(storage.objects.get(`${res.id}/full.webp`)!).metadata()).pages ?? 1).toBe(1);
  });

  it("requires an active member and rate limits", async () => {
    const suspended = await makeUser(db, { status: "suspended" });
    const p = provider(async () => clean());
    await expect(createUpload(db, suspended.id, { purpose: "inline", bytes: await png() }, { storage, provider: p })).rejects.toMatchObject({ code: "forbidden" });
    await db.insert(rateLimits).values({
      key: `upload:${ownerId}`,
      windowStart: new Date(Math.floor(Date.now() / 1000 / 86400) * 86400 * 1000),
      count: 40,
    });
    await expect(run(await png(), "inline", p)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("locks uploads after repeated rejections in a day", async () => {
    const bad = () => provider(async () => ({ provider: "mock", categories: { hate: 0.99 }, flagged: true }));
    for (let i = 0; i < 5; i++) expect((await run(await png(), "inline", bad())).status).toBe("rejected");
    await expect(run(await png(), "inline", bad())).rejects.toMatchObject({ code: "rate_limited" });
  });

  describe("owner status and retry", () => {
    it("tells only the owner the true status of an upload", async () => {
      const held = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { sexual: 0.5 }, flagged: false })));
      expect(await getOwnUpload(db, ownerId, held.id)).toEqual({ id: held.id, status: "held", url: `/media/${held.id}`, purpose: "inline" });
      const stranger = (await makeUser(db)).id;
      expect(await getOwnUpload(db, stranger, held.id)).toBeNull();
      expect(await getOwnUpload(db, ownerId, crypto.randomUUID())).toBeNull();
      const bad = await run(await png(), "inline", provider(async () => ({ provider: "mock", categories: { hate: 0.99 }, flagged: true })));
      expect(await getOwnUpload(db, ownerId, bad.id)).toMatchObject({ status: "rejected", url: null });
    });

    it("lets the owner retry a pending upload, throttled, and only their own", async () => {
      const failing = provider(async () => {
        throw new Error("down");
      });
      const res = await run(await png(), "inline", failing);
      expect(res.status).toBe("pending");

      // Throttled right after a failed attempt: no new provider call.
      const ok = provider(async () => clean());
      expect(await retryOwnUpload(db, ownerId, res.id, { storage, provider: ok })).toMatchObject({ status: "pending" });
      expect(ok.calls).toBe(0);

      // Once the gap has passed it goes through the normal path.
      await db.update(uploads).set({ scores: { provider: "mock", error: "down", at: new Date(Date.now() - 60_000).toISOString() } }).where(eq(uploads.id, res.id));
      const stranger = (await makeUser(db)).id;
      expect(await retryOwnUpload(db, stranger, res.id, { storage, provider: ok })).toBeNull();
      expect(await retryOwnUpload(db, ownerId, res.id, { storage, provider: ok })).toMatchObject({ status: "approved", url: `/media/${res.id}` });
      expect(ok.calls).toBe(1);
      // Settled uploads just report their status.
      expect(await retryOwnUpload(db, ownerId, res.id, { storage, provider: ok })).toMatchObject({ status: "approved" });
      expect(ok.calls).toBe(1);
    });
  });
});
