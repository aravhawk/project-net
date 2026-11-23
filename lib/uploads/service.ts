import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { uploads, users, type Upload } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { mediaUrl } from "@/lib/media";
import { approvedMediaUrl } from "@/lib/media-sign";
import { getStorage, fullKey, thumbKey, type Storage } from "@/lib/storage";
import { getModerationProvider, type ModerationProvider } from "@/lib/moderation/provider";
import { getHashMatchProvider, type HashMatchProvider, type HashMatchResult } from "@/lib/moderation/hash-match";
import { classify } from "@/lib/moderation/thresholds";
import { MAX_UPLOAD_BYTES, moderationImage, processImage, type UploadPurpose } from "./image";
import { isStaffRole, type Role } from "@/lib/roles";

export type UploadStatus = Upload["status"];
export type UploadResult = { id: string; status: UploadStatus; url: string | null };
export type UploadDeps = { storage?: Storage; provider?: ModerationProvider; hashMatch?: HashMatchProvider };

/** After this many failed moderation attempts the upload is escalated to human review (still hidden from everyone else). */
export const MAX_MODERATION_ATTEMPTS = 5;
/** Repeated rejections within a day lock further uploads for that member (SPEC 5.2.5). */
const REJECTION_STRIKE_LIMIT = 5;

/**
 * Owner-visible URL. Rejected uploads have none. Approved ones use the signed media host URL when it is configured;
 * pending and held ones stay on the login-gated /media route (app/media/[id]/route.ts), which enforces visibility.
 */
export function uploadUrl(id: string, status: UploadStatus) {
  if (status === "rejected") return null;
  return status === "approved" ? approvedMediaUrl(id) : mediaUrl(id);
}

/** Who may fetch the bytes: anyone active for approved; only the owner and staff for pending/held; nobody for rejected. */
export function canViewUpload(
  viewer: { id: string; role: Role; status: string },
  upload: { status: UploadStatus; ownerId: string },
) {
  if (viewer.status !== "active") return false;
  if (upload.status === "approved") return true;
  if (upload.status === "pending" || upload.status === "held") {
    return upload.ownerId === viewer.id || isStaffRole(viewer.role);
  }
  return false;
}

async function bodyToBuffer(body: ReadableStream<Uint8Array> | Buffer): Promise<Buffer> {
  if (Buffer.isBuffer(body)) return body;
  return Buffer.from(await new Response(body).arrayBuffer());
}

/**
 * Full upload pipeline: authorize, rate limit, validate + re-encode, store both variants, insert a pending row,
 * then moderate synchronously. Fails closed: a provider failure leaves the row pending for the cron retry.
 */
export async function createUpload(
  db: Db,
  ownerId: string,
  input: { purpose: UploadPurpose; bytes: Buffer },
  deps: UploadDeps = {},
): Promise<UploadResult> {
  const storage = deps.storage ?? getStorage();
  const { purpose, bytes } = input;
  if (bytes.length === 0) throw new UserError("That file is empty.", "invalid_image");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new UserError("That image is larger than 4 MB. Choose a smaller one.", "too_large");

  const [owner] = await db.select({ status: users.status }).from(users).where(eq(users.id, ownerId)).limit(1);
  if (!owner || owner.status !== "active") throw new UserError("Your account can’t upload images right now.", "forbidden");

  const [{ rejected }] = await db
    .select({ rejected: sql<number>`count(*)`.mapWith(Number) })
    .from(uploads)
    .where(
      and(eq(uploads.ownerId, ownerId), eq(uploads.status, "rejected"), gt(uploads.createdAt, sql`now() - interval '1 day'`)),
    );
  if (rejected >= REJECTION_STRIKE_LIMIT) {
    throw new UserError("Several of your images were rejected today. Try again tomorrow.", "rate_limited");
  }
  await rateLimit(db, "upload", ownerId);

  const processed = await processImage(bytes, purpose);

  // Known-abuse hash matching runs first: before anything is stored and before the model scan (SPEC 5.2 step 3).
  const match = await runHashMatch(deps.hashMatch ?? getHashMatchProvider(), { image: processed.full, original: bytes, ownerId, purpose });
  if (match.matched) return blockHashMatch(db, ownerId, purpose, processed.full, bytes, match, deps.hashMatch ?? getHashMatchProvider());

  const id = randomUUID(); // 122 bits of CSPRNG output: the storage keys are unguessable
  const keyFull = fullKey(id);
  const keyThumb = thumbKey(id);
  try {
    await Promise.all([
      storage.put(keyFull, processed.full, "image/webp"),
      storage.put(keyThumb, processed.thumb, "image/webp"),
    ]);
  } catch (err) {
    console.error("upload storage failed", err);
    await Promise.allSettled([storage.del(keyFull), storage.del(keyThumb)]);
    throw new UserError("We couldn’t save that image. Try again.", "storage_failed");
  }

  try {
    await db.insert(uploads).values({
      id,
      ownerId,
      purpose,
      storageKey: keyFull,
      mime: "image/webp",
      bytes: processed.full.length,
      width: processed.width,
      height: processed.height,
      status: "pending",
    });
  } catch (err) {
    await Promise.allSettled([storage.del(keyFull), storage.del(keyThumb)]);
    throw err;
  }

  const status = await moderateUpload(db, { id, ownerId, purpose, attempts: 0 }, processed.full, deps);
  return { id, status, url: uploadUrl(id, status) };
}

/** Fail closed: if the vendor can't answer, nothing is stored and the member tries again. */
async function runHashMatch(provider: HashMatchProvider, input: Parameters<HashMatchProvider["check"]>[0]): Promise<HashMatchResult> {
  try {
    return await provider.check(input);
  } catch (err) {
    console.error("hash match unavailable", provider.name, err instanceof Error ? err.message : err);
    throw new UserError("We couldn’t check that image right now. Try again in a moment.", "scan_unavailable");
  }
}

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/**
 * A positive hash match. The image is never stored. The upload row is kept as rejected with the match evidence
 * (provider, list, match id, SHA-256 of the file, never pixels), the event is audited with critical severity, and the
 * member sees the same generic rejection as any other. Reporting and account action remain human processes.
 */
async function blockHashMatch(
  db: Db,
  ownerId: string,
  purpose: UploadPurpose,
  image: Buffer,
  original: Buffer,
  match: Extract<HashMatchResult, { matched: true }>,
  provider: HashMatchProvider,
): Promise<UploadResult> {
  const id = randomUUID();
  const hashMatch = {
    provider: provider.name,
    list: match.list,
    matchId: match.matchId ?? null,
    confidence: match.confidence ?? null,
    sha256: sha256(original),
    sha256Reencoded: sha256(image),
    matchedAt: new Date().toISOString(),
    ...(match.evidence ? { evidence: match.evidence } : {}),
  };
  await db.insert(uploads).values({
    id,
    ownerId,
    purpose,
    storageKey: "withheld", // nothing was written to storage
    mime: "image/webp",
    bytes: image.length,
    status: "rejected",
    scores: { provider: "hash_match", severity: "critical", hashMatch },
  });
  await audit(db, null, "upload.hash_match", { type: "upload", id }, {
    severity: "critical",
    ownerId,
    purpose,
    provider: provider.name,
    list: match.list,
    matchId: match.matchId ?? null,
    sha256: hashMatch.sha256,
  });
  return { id, status: "rejected", url: null };
}

type Moderatable = Pick<Upload, "id" | "ownerId" | "purpose" | "attempts">;

/**
 * Run moderation for a pending upload and persist the outcome. Safe to call concurrently: only a row that is still
 * pending is updated. Provider errors keep the row pending (attempts++), escalating to "held" after the last attempt.
 */
export async function moderateUpload(
  db: DbOrTx,
  upload: Moderatable,
  full: Buffer,
  deps: UploadDeps = {},
): Promise<UploadStatus> {
  const provider = deps.provider ?? getModerationProvider();
  const storage = deps.storage ?? getStorage();
  const pendingOnly = and(eq(uploads.id, upload.id), eq(uploads.status, "pending"));

  let result;
  try {
    result = await provider.moderateImage(await moderationImage(full));
  } catch (err) {
    const attempts = upload.attempts + 1;
    const escalate = attempts >= MAX_MODERATION_ATTEMPTS;
    const message = err instanceof Error ? err.message.slice(0, 200) : "moderation failed";
    const [row] = await db
      .update(uploads)
      .set({
        attempts,
        status: escalate ? "held" : "pending",
        scores: { provider: provider.name, error: message, at: new Date().toISOString() },
      })
      .where(pendingOnly)
      .returning({ status: uploads.status });
    if (escalate && row) await audit(db, null, "upload.hold", { type: "upload", id: upload.id }, { reason: "provider_unavailable", attempts });
    return row?.status ?? (await currentStatus(db, upload.id));
  }

  const verdict = classify(result, upload.purpose);
  const scores: Record<string, unknown> =
    result.provider === "none"
      ? { provider: "none", ...(result.override === "hold" ? { held: "no_provider_configured" } : {}) }
      : { provider: result.provider, flagged: result.flagged, categories: result.categories, reasons: verdict.reasons, severity: verdict.severity };

  const [row] = await db
    .update(uploads)
    .set({ status: verdict.status, scores, attempts: upload.attempts + 1 })
    .where(pendingOnly)
    .returning({ status: uploads.status });
  if (!row) return currentStatus(db, upload.id);

  const target = { type: "upload", id: upload.id };
  if (verdict.status === "rejected") {
    await audit(db, null, "upload.reject", target, { ownerId: upload.ownerId, purpose: upload.purpose, severity: verdict.severity, reasons: verdict.reasons });
    if (verdict.severity === "critical") {
      // Evidence is preserved on purpose: blobs are kept (never served) until the CSAM reporting flow exists.
      await audit(db, null, "upload.reject.critical", target, { ownerId: upload.ownerId, reasons: verdict.reasons });
    } else {
      await Promise.allSettled([storage.del(fullKey(upload.id)), storage.del(thumbKey(upload.id))]);
    }
  } else if (verdict.status === "held") {
    await audit(db, null, "upload.hold", target, { ownerId: upload.ownerId, purpose: upload.purpose, reasons: verdict.reasons });
  }
  return verdict.status;
}

async function currentStatus(db: DbOrTx, id: string): Promise<UploadStatus> {
  const [row] = await db.select({ status: uploads.status }).from(uploads).where(eq(uploads.id, id));
  return row?.status ?? "rejected";
}

/**
 * Cron: retry uploads whose moderation call failed. Returns counts for the maintenance report. The pass stops starting
 * new uploads once `budgetMs` has passed (each moderation call can take 15 seconds), so it cannot use up the maintenance
 * request; what it did not reach is picked up by the next pass, which takes the least tried uploads first, so no upload
 * is kept waiting behind others that keep failing. A storage read that throws is not a missing file: the upload stays
 * pending, and only a read that confirms the object is absent rejects it.
 */
export async function retryPendingUploads(db: Db, deps: UploadDeps = {}, limit = 25, budgetMs = 20_000) {
  const storage = deps.storage ?? getStorage();
  const rows = await db
    .select({ id: uploads.id, ownerId: uploads.ownerId, purpose: uploads.purpose, attempts: uploads.attempts })
    .from(uploads)
    .where(and(eq(uploads.status, "pending"), lt(uploads.attempts, MAX_MODERATION_ATTEMPTS)))
    .orderBy(asc(uploads.attempts), asc(uploads.createdAt))
    .limit(limit);

  const startedAt = Date.now();
  let resolved = 0;
  let stillPending = 0;
  let deferred = 0;
  for (const row of rows) {
    if (Date.now() - startedAt >= budgetMs) {
      deferred += 1;
      continue;
    }
    let obj: Awaited<ReturnType<Storage["get"]>>;
    try {
      obj = await storage.get(fullKey(row.id));
    } catch (err) {
      console.error("upload retry: storage read failed", row.id, err);
      stillPending++;
      continue;
    }
    if (!obj) {
      // The bytes are gone: nothing can ever be approved, so close it out.
      const [r] = await db
        .update(uploads)
        .set({ status: "rejected", scores: { provider: "none", error: "missing_blob" } })
        .where(and(eq(uploads.id, row.id), eq(uploads.status, "pending")))
        .returning({ id: uploads.id });
      if (r) await audit(db, null, "upload.reject", { type: "upload", id: row.id }, { reason: "missing_blob" });
      resolved++;
      continue;
    }
    const status = await moderateUpload(db, row, await bodyToBuffer(obj.body), deps);
    if (status === "pending") stillPending++;
    else resolved++;
  }
  return { checked: rows.length - deferred, resolved, stillPending, deferred };
}

/** What the owner sees for one of their own uploads (never anyone else's: no existence leak). */
export async function getOwnUpload(db: DbOrTx, ownerId: string, id: string): Promise<(UploadResult & { purpose: UploadPurpose }) | null> {
  const [row] = await db
    .select({ id: uploads.id, status: uploads.status, purpose: uploads.purpose })
    .from(uploads)
    .where(and(eq(uploads.id, id), eq(uploads.ownerId, ownerId)))
    .limit(1);
  return row ? { id: row.id, status: row.status, url: uploadUrl(row.id, row.status), purpose: row.purpose } : null;
}

/** Minimum gap between moderation attempts triggered by the owner, so "check again" can't hammer the provider. */
const OWNER_RETRY_GAP_MS = 15_000;

/**
 * Owner-triggered retry for an upload stuck in pending (the provider was down when it was uploaded). Same safe path
 * as the cron retry: only a row that is still pending changes, attempts are counted, and repeated failure escalates
 * to human review. Anything that is not pending just reports its status.
 */
export async function retryOwnUpload(db: Db, ownerId: string, id: string, deps: UploadDeps = {}) {
  const [row] = await db.select().from(uploads).where(and(eq(uploads.id, id), eq(uploads.ownerId, ownerId))).limit(1);
  if (!row) return null;
  const done = (status: UploadStatus) => ({ id, status, url: uploadUrl(id, status), purpose: row.purpose });
  if (row.status !== "pending") return done(row.status);

  const at = typeof (row.scores as { at?: unknown } | null)?.at === "string" ? Date.parse((row.scores as { at: string }).at) : 0;
  if (at && Date.now() - at < OWNER_RETRY_GAP_MS) return done("pending");

  const obj = await (deps.storage ?? getStorage()).get(fullKey(id)).catch(() => null);
  if (!obj) return done("pending"); // the cron closes out rows whose bytes are gone
  return done(await moderateUpload(db, row, await bodyToBuffer(obj.body), deps));
}
