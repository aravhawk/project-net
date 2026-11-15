"use server";

import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { feedViewer } from "@/lib/feed/scope";
import { and, desc, eq, ilike, isNull } from "drizzle-orm";
import { entries, users } from "@/lib/db/schema";
import { mutedOut, searchEntries, searchMembers, visibleEntries } from "@/lib/feed/queries";
import { rateLimit } from "@/lib/rate-limit";

export type PaletteHit =
  | { type: "member"; href: string; title: string; meta: string }
  | { type: "entry"; href: string; title: string; meta: string };

/** Quick results for the command palette: a few members and entries matching what was typed. */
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
    const [members, found, titled] = await Promise.all([
      searchMembers(db, fv, q, 4),
      searchEntries(db, fv, q, { limit: 5 }),
      db
        .select({ id: entries.id, title: entries.title, author: users.legalName })
        .from(entries)
        .innerJoin(users, eq(users.id, entries.authorId))
        .where(and(isNull(entries.deletedAt), ilike(entries.title, like), visibleEntries(fv), mutedOut(fv)))
        .orderBy(desc(entries.publishedAt))
        .limit(5),
    ]);
    const seen = new Set<string>();
    return [
      ...members.map((m) => ({ type: "member" as const, href: `/u/${m.handle}`, title: m.legalName, meta: `@${m.handle}` })),
      ...[
        ...titled.map((t) => ({ id: t.id, title: t.title ?? "", meta: t.author })),
        ...found.cards.map((c) => ({ id: c.id, title: c.title ?? c.excerpt.slice(0, 80), meta: c.author.legalName })),
      ]
        .filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
        .slice(0, 6)
        .map((e) => ({ type: "entry" as const, href: `/e/${e.id}`, title: e.title, meta: e.meta })),
    ];
  });
}
