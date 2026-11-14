import "server-only";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { uploads, users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { notify } from "@/lib/notify";
import { getStorage, fullKey, thumbKey, type Storage } from "@/lib/storage";
import { purgeUpload } from "@/lib/media-purge";
import { assertCanModerateContent, loadActor } from "./authz";
import { modMessage } from "./messages";

/** Human review of a held (or stuck pending) upload. */
export async function reviewUpload(
  db: Db,
  actorId: string,
  uploadId: string,
  outcome: "approved" | "rejected",
  deps: { storage?: Storage } = {},
) {
  const actor = await loadActor(db, actorId, "staff");
  const [row] = await db
    .select({ upload: uploads, ownerRole: users.role })
    .from(uploads)
    .innerJoin(users, eq(users.id, uploads.ownerId))
    .where(eq(uploads.id, uploadId))
    .limit(1);
  if (!row) throw new UserError("That image no longer exists.", "not_found");
  assertCanModerateContent(actor, row.ownerRole);

  const [updated] = await db
    .update(uploads)
    .set({ status: outcome, reviewedById: actor.id, reviewedAt: new Date() })
    .where(and(eq(uploads.id, uploadId), inArray(uploads.status, ["held", "pending"])))
    .returning({ id: uploads.id });
  if (!updated) throw new UserError("Someone already reviewed this image.", "conflict");

  await audit(db, actor.id, outcome === "approved" ? "upload.approve" : "upload.reject", { type: "upload", id: uploadId }, {
    ownerId: row.upload.ownerId,
    purpose: row.upload.purpose,
    manual: true,
  });
  if (outcome === "rejected") {
    const storage = deps.storage ?? getStorage();
    await Promise.allSettled([storage.del(fullKey(uploadId)), storage.del(thumbKey(uploadId))]);
  }
  await notify(db, {
    userId: row.upload.ownerId,
    type: "moderation",
    actorId: null,
    data: {
      action: outcome === "approved" ? "image_approved" : "image_rejected",
      purpose: row.upload.purpose,
      message: outcome === "approved" ? modMessage.imageApproved : modMessage.imageRejected,
    },
  });
}

/**
 * Take back an image that was already approved (and so may be cached at Cloudflare): it becomes rejected, the bytes
 * are deleted, and the cached copies are purged (best effort; without Cloudflare credentials they can stay cached for
 * up to 12 hours, lib/media-purge.ts). The origin stops serving it immediately either way. No screen calls this yet.
 */
export async function revokeUpload(
  db: Db,
  actorId: string,
  uploadId: string,
  deps: { storage?: Storage; purge?: (uploadId: string) => Promise<unknown> } = {},
) {
  const actor = await loadActor(db, actorId, "staff");
  const [row] = await db
    .select({ upload: uploads, ownerRole: users.role })
    .from(uploads)
    .innerJoin(users, eq(users.id, uploads.ownerId))
    .where(eq(uploads.id, uploadId))
    .limit(1);
  if (!row) throw new UserError("That image no longer exists.", "not_found");
  assertCanModerateContent(actor, row.ownerRole);

  const [updated] = await db
    .update(uploads)
    .set({ status: "rejected", reviewedById: actor.id, reviewedAt: new Date() })
    .where(and(eq(uploads.id, uploadId), eq(uploads.status, "approved")))
    .returning({ id: uploads.id });
  if (!updated) throw new UserError("That image is not approved.", "conflict");

  await audit(db, actor.id, "upload.revoke", { type: "upload", id: uploadId }, { ownerId: row.upload.ownerId, purpose: row.upload.purpose });
  const storage = deps.storage ?? getStorage();
  await Promise.allSettled([storage.del(fullKey(uploadId)), storage.del(thumbKey(uploadId))]);
  await (deps.purge ?? purgeUpload)(uploadId);
  await notify(db, {
    userId: row.upload.ownerId,
    type: "moderation",
    actorId: null,
    data: { action: "image_rejected", purpose: row.upload.purpose, message: modMessage.imageRejected },
  });
}
