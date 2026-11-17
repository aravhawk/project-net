import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db";
import { entries, spaceMembers, spaces } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { loadActor } from "@/lib/moderation/authz";

export const SPACE_NAME_MAX = 60;
export const SPACE_DESC_MAX = 400;

export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

export type SpaceInput = { name: string; description?: string; position?: number };

function validate(input: SpaceInput) {
  const name = input.name?.trim() ?? "";
  const description = input.description?.trim() ?? "";
  if (name.length < 2 || name.length > SPACE_NAME_MAX) throw new UserError(`Name the space in 2 to ${SPACE_NAME_MAX} characters.`, "invalid");
  if (description.length > SPACE_DESC_MAX) throw new UserError(`Keep the description under ${SPACE_DESC_MAX} characters.`, "invalid");
  const position = Number.isFinite(input.position) ? Math.trunc(input.position as number) : undefined;
  if (position !== undefined && (position < 0 || position > 9999)) throw new UserError("Position must be between 0 and 9999.", "invalid");
  return { name, description, position };
}

/** Administrators only. The slug is derived from the name once and never changes afterwards. */
export async function createSpace(db: Db, actorId: string, input: SpaceInput) {
  const actor = await loadActor(db, actorId, "founder");
  const { name, description, position } = validate(input);
  const base = slugify(name);
  if (base.length < 2) throw new UserError("Use letters or numbers in the name.", "invalid");
  return db.transaction(async (tx) => {
    let slug = base;
    for (let i = 2; ; i++) {
      const [taken] = await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.slug, slug)).limit(1);
      if (!taken) break;
      slug = `${base}-${i}`;
    }
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${spaces.position}), -1) + 1`.mapWith(Number) }).from(spaces);
    const [space] = await tx
      .insert(spaces)
      .values({ slug, name, description, position: position ?? next, createdById: actor.id })
      .returning();
    await audit(tx, actor.id, "space.create", { type: "space", id: space.id }, { slug, name });
    return space;
  });
}

export async function updateSpace(db: Db, actorId: string, spaceId: string, input: SpaceInput) {
  const actor = await loadActor(db, actorId, "founder");
  const { name, description, position } = validate(input);
  return db.transaction(async (tx) => {
    const [before] = await tx.select().from(spaces).where(eq(spaces.id, spaceId)).for("update");
    if (!before) throw new UserError("That space doesn’t exist.", "not_found");
    await tx
      .update(spaces)
      .set({ name, description, ...(position !== undefined ? { position } : {}) })
      .where(eq(spaces.id, spaceId));
    await audit(tx, actor.id, "space.update", { type: "space", id: spaceId }, {
      slug: before.slug,
      from: { name: before.name, description: before.description, position: before.position },
      to: { name, description, position: position ?? before.position },
    });
  });
}

export async function setSpaceArchived(db: Db, actorId: string, spaceId: string, archived: boolean) {
  const actor = await loadActor(db, actorId, "founder");
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(spaces).where(eq(spaces.id, spaceId)).for("update");
    if (!before) throw new UserError("That space doesn’t exist.", "not_found");
    if (Boolean(before.archivedAt) === archived) return;
    await tx.update(spaces).set({ archivedAt: archived ? new Date() : null }).where(eq(spaces.id, spaceId));
    await audit(tx, actor.id, archived ? "space.archive" : "space.unarchive", { type: "space", id: spaceId }, { slug: before.slug });
  });
}

export type AdminSpace = typeof spaces.$inferSelect & { members: number; entries: number };

export async function listAdminSpaces(db: DbOrTx): Promise<AdminSpace[]> {
  const rows = await db
    .select({
      space: spaces,
      members: sql<number>`(select count(*) from ${spaceMembers} m where m.space_id = ${spaces}.id)`.mapWith(Number),
      entries: sql<number>`(select count(*) from ${entries} e where e.space_id = ${spaces}.id and e.deleted_at is null)`.mapWith(Number),
    })
    .from(spaces)
    .orderBy(asc(spaces.position), asc(spaces.name));
  return rows.map((r) => ({ ...r.space, members: r.members, entries: r.entries }));
}
