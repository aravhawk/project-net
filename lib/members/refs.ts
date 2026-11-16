import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { uploads, users, verifications } from "@/lib/db/schema";
import { approvedMediaUrl } from "@/lib/media-sign";
import type { MemberRef } from "@/components/member/member-name";

/** Load display refs (name, handle, avatar, verified) for a set of member ids. */
export async function loadMemberRefs(db: DbOrTx, ids: string[]): Promise<Map<string, MemberRef>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({
      id: users.id,
      handle: users.handle,
      legalName: users.legalName,
      memberNo: users.memberNo,
      avatarUploadId: users.avatarUploadId,
      avatarStatus: uploads.status,
      verified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
    })
    .from(users)
    .leftJoin(uploads, and(eq(uploads.id, users.avatarUploadId)))
    .where(inArray(users.id, unique));
  return new Map(rows.map((r) => [r.id, toMemberRef(r)]));
}

/** The columns `toMemberRef` reads. Selected here, and by queries that join the author in (lib/entries/cards.ts). */
export type MemberRefRow = {
  id: string;
  handle: string;
  legalName: string;
  memberNo: number;
  avatarUploadId: string | null;
  avatarStatus: string | null;
  verified: boolean | null;
};

export function toMemberRef(r: MemberRefRow): MemberRef {
  return {
    id: r.id,
    handle: r.handle,
    legalName: r.legalName,
    memberNo: r.memberNo,
    avatarUrl: r.avatarStatus === "approved" ? approvedMediaUrl(r.avatarUploadId, "thumb") : null,
    verified: Boolean(r.verified),
  };
}

export async function loadMemberRef(db: DbOrTx, id: string) {
  return (await loadMemberRefs(db, [id])).get(id) ?? null;
}
