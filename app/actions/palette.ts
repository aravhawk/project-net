"use server";

import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { feedViewer } from "@/lib/feed/scope";
import { and, desc, eq, ilike, isNull, sql } from "drizzle-orm";
import { entries, users, verifications } from "@/lib/db/schema";
import { mutedOut, searchEntries, searchMembers, searchTags, visibleEntries } from "@/lib/feed/queries";
import { plural } from "@/lib/format";
import { rateLimit } from "@/lib/rate-limit";

/** `verified` puts the checkmark after a member's name (the title of a member hit); `metaVerified` after the author named in an entry hit's meta. */
export type PaletteHit =
  | { type: "member"; href: string; title: string; meta: string; verified: boolean }
  | { type: "tag"; href: string; title: string; meta: string }
  | { type: "entry"; href: string; title: string; meta: string; metaVerified: boolean };

/**
 * Search results for the command palette (there is no search page): a few members, tags and entries matching what was
 * typed. A leading # asks for tags only.
 */
export async function paletteSearchAction(query: string) {
  const viewer = await requireActiveMember();
  return toResult(async (): Promise<PaletteHit[]> => {
    const q = String(query ?? "").trim().slice(0, 80);
    if (q.length < 2) return [];
    const db = await getDb();
    await rateLimit(db, "preview", viewer.id);
    const fv = feedViewer(viewer);
    // Full-text search only matches whole words, so titles are also matched as you type.
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const tagHit = (t: { tag: string; count: number }) => ({
      type: "tag" as const,
      href: `/tags/${encodeURIComponent(t.tag)}`,
      title: `#${t.tag}`,
      meta: plural(t.count, "entry", "entries"),
    });
    if (q.startsWith("#")) return (await searchTags(db, fv, q, 8)).map(tagHit);
    const [members, tags, found, titled] = await Promise.all([
      searchMembers(db, fv, q, 4),
      searchTags(db, fv, q, 3),
      searchEntries(db, fv, q, { limit: 5 }),
      db
        .select({
          id: entries.id,
          title: entries.title,
          author: users.legalName,
          authorVerified: sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`,
        })
        .from(entries)
        .innerJoin(users, eq(users.id, entries.authorId))
        .where(and(isNull(entries.deletedAt), ilike(entries.title, like), visibleEntries(fv), mutedOut(fv)))
        .orderBy(desc(entries.publishedAt))
        .limit(5),
    ]);
    const seen = new Set<string>();
    return [
      ...members.map((m) => ({ type: "member" as const, href: `/u/${m.handle}`, title: m.legalName, meta: `@${m.handle}`, verified: m.verified })),
      ...tags.map(tagHit),
      ...[
        ...titled.map((t) => ({ id: t.id, title: t.title ?? "", meta: t.author, metaVerified: Boolean(t.authorVerified) })),
        ...found.cards.map((c) => ({ id: c.id, title: c.title ?? c.excerpt.slice(0, 80), meta: c.author.legalName, metaVerified: c.author.verified })),
      ]
        .filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
        .slice(0, 6)
        .map((e) => ({ type: "entry" as const, href: `/e/${e.id}`, title: e.title, meta: e.meta, metaVerified: e.metaVerified })),
    ];
  });
}
