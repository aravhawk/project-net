import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { entries, uploads } from "@/lib/db/schema";
import { approvedMediaUrl } from "@/lib/media-sign";

/** Projects the member authored (candidates for "Currently working on"). */
export async function listOwnProjects(db: DbOrTx, userId: string) {
  const rows = await db
    .select({ id: entries.id, title: entries.title })
    .from(entries)
    .where(and(eq(entries.authorId, userId), eq(entries.kind, "project"), isNull(entries.deletedAt)))
    .orderBy(desc(entries.publishedAt));
  return rows.map((r) => ({ id: r.id, title: r.title ?? "Untitled project" }));
}

/** The member's current avatar in the shape ImageUpload expects. Unapproved images have no public URL. */
export async function currentAvatar(db: DbOrTx, avatarUploadId: string | null): Promise<{ id: string; url: string | null; status: string } | null> {
  if (!avatarUploadId) return null;
  const [row] = await db.select({ status: uploads.status }).from(uploads).where(eq(uploads.id, avatarUploadId));
  if (!row) return null;
  return { id: avatarUploadId, url: row.status === "approved" ? approvedMediaUrl(avatarUploadId, "thumb") : null, status: row.status };
}
