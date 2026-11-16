import "server-only";
import { and, asc, desc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db";
import {
  blocks,
  bookmarks,
  collectionItems,
  entries,
  follows,
  projectWatches,
  spaceMembers,
  tagFollows,
  users,
} from "@/lib/db/schema";
import { hydrateEntryCards, type EntryCard } from "@/lib/entries/cards";
import { loadMemberRefs } from "@/lib/members/refs";
import type { MemberRef } from "@/components/member/member-name";
import type { EntryKind, ProjectStatus } from "@/components/entry/kind-mark";

/**
 * Feed queries. Every feed is an indexed keyset query over entry ids that applies the visibility rule
 * (docs/architecture.md), followed by one batched hydration. Cursors are opaque base64url strings.
 *
 * - Chronological feeds: cursor = base64url(`<publishedAt microsecond ISO>|<id>`), ordered by
 *   published_at desc, id asc (matches entries_published_idx).
 * - Discover: ranking depends on the clock, so its cursor pins the ranking time:
 *   base64url(`<asOf ISO>|<score>|<id>`). Pages stay consistent while scrolling.
 * - Search: base64url(`<rank>|<publishedAt>|<id>`).
 * - Saved: base64url(`<bookmarkedAt>|<entryId>`).
 * - Collection: base64url(`<addedAt>|<entryId>`).
 *
 * Mutes (members and tags) hide entries from lists the viewer did not ask for by name. See `mutedOut`.
 */

export const PAGE_SIZE = 20;
export const DISCOVER_WINDOW_DAYS = 21;
export const DISCOVER_PER_AUTHOR = 2;

export type FeedViewer = { id: string; staff: boolean };
export type FeedFilter = { kind?: EntryKind; status?: ProjectStatus };
export type PageOpts = { cursor?: string | null; limit?: number };
export type FeedPage = { cards: EntryCard[]; nextCursor: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{6}\+00$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const NUM = /^-?\d+(\.\d+)?(e[-+]?\d+)?$/i;

function encodeCursor(...parts: string[]) {
  return Buffer.from(parts.join("|"), "utf8").toString("base64url");
}
function decodeCursor(cursor: string | null | undefined, arity: number): string[] | null {
  if (!cursor) return null;
  try {
    const parts = Buffer.from(cursor, "base64url").toString("utf8").split("|");
    return parts.length === arity ? parts : null;
  } catch {
    return null;
  }
}

/** Microsecond-exact text form of a timestamptz, used inside cursors. */
const tsText = (col: SQL | AnyPgColumn) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00'`;

/** The visibility rule for any list of entries. */
export function visibleEntries(viewer: FeedViewer): SQL {
  return and(
    sql`${entries.deletedAt} is null`,
    viewer.staff ? undefined : or(sql`${entries.hiddenAt} is null`, eq(entries.authorId, viewer.id)),
    sql`exists (select 1 from ${users} where ${users}.id = ${entries}.author_id and ${users}.status = 'active' and ${users}.deletion_requested_at is null)`,
    sql`not exists (select 1 from ${blocks} where (${blocks}.user_id = ${viewer.id} and ${blocks}.blocked_id = ${entries}.author_id) or (${blocks}.user_id = ${entries}.author_id and ${blocks}.blocked_id = ${viewer.id}))`,
  ) as SQL;
}

export type MuteScope = "all" | "tags" | "members" | "none";

/**
 * Hide what the viewer muted. The viewer's own entries are never muted.
 * - "all": Following, Discover, spaces, search.
 * - "tags": a member's profile (the member is the point of the page, their muted tags are not).
 * - "members": a tag page (the tag is the point of the page).
 * - "none": saved items, collections.
 */
export function mutedOut(viewer: FeedViewer, scope: MuteScope = "all"): SQL | undefined {
  if (scope === "none") return undefined;
  const parts: SQL[] = [];
  if (scope === "all" || scope === "members") {
    parts.push(
      sql`not exists (select 1 from mutes m where m.user_id = ${viewer.id} and m.target_type = 'user' and m.target = ${entries}.author_id::text)`,
    );
  }
  if (scope === "all" || scope === "tags") {
    parts.push(
      sql`not exists (select 1 from mutes m where m.user_id = ${viewer.id} and m.target_type = 'tag' and m.target = any(${entries.tags}))`,
    );
  }
  return or(eq(entries.authorId, viewer.id), and(...parts)) as SQL;
}

/** Same rule, expressed for member rows (people search, rails). */
function visibleMembers(viewer: FeedViewer): SQL {
  return and(
    eq(users.status, "active"),
    isNull(users.deletionRequestedAt),
    sql`not exists (select 1 from ${blocks} where (${blocks}.user_id = ${viewer.id} and ${blocks}.blocked_id = ${users}.id) or (${blocks}.user_id = ${users}.id and ${blocks}.blocked_id = ${viewer.id}))`,
  ) as SQL;
}

function filterWhere(f: FeedFilter | undefined): SQL | undefined {
  if (!f) return undefined;
  return and(
    f.kind ? eq(entries.kind, f.kind) : undefined,
    f.kind === "project" && f.status ? eq(entries.projectStatus, f.status) : undefined,
  );
}

function clampLimit(limit: number | undefined) {
  return Math.min(Math.max(limit ?? PAGE_SIZE, 1), 50);
}

async function finish(db: DbOrTx, viewer: FeedViewer, ids: string[], nextCursor: string | null): Promise<FeedPage> {
  return { cards: await hydrateEntryCards(db, ids, viewer.id), nextCursor };
}

// --------------------------------------------------------------------------- chronological

async function chronological(
  db: DbOrTx,
  viewer: FeedViewer,
  where: SQL | undefined,
  opts: PageOpts,
  mute: MuteScope = "all",
): Promise<FeedPage> {
  const limit = clampLimit(opts.limit);
  const cur = decodeCursor(opts.cursor, 2);
  const validCur = cur && TS.test(cur[0]) && UUID.test(cur[1]) ? { at: cur[0], id: cur[1] } : null;
  const rows = await db
    .select({ id: entries.id, at: tsText(entries.publishedAt) })
    .from(entries)
    .where(
      and(
        visibleEntries(viewer),
        mutedOut(viewer, mute),
        where,
        // Implied by the condition below; stated on its own, it gives the index scan a range to start from.
        validCur ? sql`${entries.publishedAt} <= ${validCur.at}::timestamptz` : undefined,
        validCur
          ? or(
              sql`${entries.publishedAt} < ${validCur.at}::timestamptz`,
              and(sql`${entries.publishedAt} = ${validCur.at}::timestamptz`, sql`${entries.id} > ${validCur.id}::uuid`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(entries.publishedAt), asc(entries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return finish(
    db,
    viewer,
    page.map((r) => r.id),
    rows.length > limit && last ? encodeCursor(last.at, last.id) : null,
  );
}

/** Entries by followed members, in joined spaces, carrying followed tags, updates of watched projects, and the viewer's own. */
export function followingFeed(db: DbOrTx, viewer: FeedViewer, opts: PageOpts & FeedFilter = {}) {
  const scope = or(
    eq(entries.authorId, viewer.id),
    sql`${entries.authorId} in (select ${follows.followeeId} from ${follows} where ${follows.followerId} = ${viewer.id})`,
    sql`${entries.spaceId} in (select ${spaceMembers.spaceId} from ${spaceMembers} where ${spaceMembers.userId} = ${viewer.id})`,
    sql`(${entries.kind} = 'update' and ${entries.parentId} in (select ${projectWatches.entryId} from ${projectWatches} where ${projectWatches.userId} = ${viewer.id}))`,
    sql`exists (select 1 from ${tagFollows} where ${tagFollows.userId} = ${viewer.id} and ${tagFollows.tag} = any(${entries.tags}))`,
  );
  return chronological(db, viewer, and(scope, filterWhere(opts)), opts);
}

export function spaceFeed(db: DbOrTx, viewer: FeedViewer, spaceId: string, opts: PageOpts & FeedFilter = {}) {
  return chronological(db, viewer, and(eq(entries.spaceId, spaceId), filterWhere(opts)), opts);
}

export function profileFeed(db: DbOrTx, viewer: FeedViewer, authorId: string, opts: PageOpts & FeedFilter = {}) {
  return chronological(db, viewer, and(eq(entries.authorId, authorId), filterWhere(opts)), opts, "tags");
}

export function normalizeTag(tag: string) {
  return tag.trim().replace(/^#+/, "").toLowerCase();
}

export function tagFeed(db: DbOrTx, viewer: FeedViewer, tag: string, opts: PageOpts & FeedFilter = {}) {
  const t = normalizeTag(tag);
  if (!t) return Promise.resolve<FeedPage>({ cards: [], nextCursor: null });
  return chronological(db, viewer, and(sql`${entries.tags} @> ARRAY[${t}]::text[]`, filterWhere(opts)), opts, "members");
}

/** How many visible entries carry a tag (for the tag page header). */
export async function countTagEntries(db: DbOrTx, viewer: FeedViewer, tag: string) {
  const t = normalizeTag(tag);
  if (!t) return 0;
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(entries)
    .where(and(visibleEntries(viewer), sql`${entries.tags} @> ARRAY[${t}]::text[]`));
  return row?.n ?? 0;
}

/** Most used tags over the last 30 days, for the empty search state. */
export async function activeTags(db: DbOrTx, limit = 12) {
  const rows = await db.execute<{ tag: string; n: number }>(sql`
    select t.tag, count(*)::int as n
    from ${entries} e, unnest(e.tags) as t(tag)
    where e.deleted_at is null and e.hidden_at is null and e.published_at > now() - interval '30 days'
    group by t.tag
    order by n desc, t.tag asc
    limit ${limit}
  `);
  return rows.rows.map((r) => ({ tag: r.tag, count: Number(r.n) }));
}

export type TagResult = { tag: string; count: number };

function escapeLikeTag(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Tags matching what the viewer typed (prefix matches first, then contains), with how many visible entries carry
 * each. Used for search results and as-you-type suggestions.
 */
export async function searchTags(db: DbOrTx, viewer: FeedViewer, query: string, limit = 8): Promise<TagResult[]> {
  const q = query.trim().replace(/^#+/, "").toLowerCase().replace(/[\s_]+/g, "-").slice(0, 32);
  if (!q || !/^[a-z0-9-]+$/.test(q)) return [];
  const contains = `%${escapeLikeTag(q)}%`;
  // An entry with a matching tag always has q somewhere in its joined tags, so the pn_tags_text test (trigram indexed,
  // drizzle/0006) only narrows which entries get unnested; the per-tag test still decides.
  const rows = await db.execute<{ tag: string; n: number }>(sql`
    select t.tag, count(*)::int as n
    from ${entries} cross join lateral unnest(${entries.tags}) as t(tag)
    where ${visibleEntries(viewer)} and pn_tags_text(${entries.tags}) like ${contains} and t.tag like ${contains}
    group by t.tag
    order by (t.tag = ${q}) desc, (t.tag like ${`${escapeLikeTag(q)}%`}) desc, n desc, t.tag asc
    limit ${Math.min(Math.max(limit, 1), 20)}
  `);
  return rows.rows.map((r) => ({ tag: r.tag, count: Number(r.n) }));
}

// --------------------------------------------------------------------------- discover

/**
 * Transparent, non-personalized ranking:
 *   score = (1 + signals + 2 * comments) / (hours since publish + 2) ^ 1.4
 * over the last 21 days, with at most 2 entries per author on a page.
 */
export async function discoverFeed(
  db: DbOrTx,
  viewer: FeedViewer,
  opts: PageOpts & FeedFilter & { now?: Date } = {},
): Promise<FeedPage> {
  const limit = clampLimit(opts.limit);
  const cur = decodeCursor(opts.cursor, 3);
  const validCur = cur && ISO.test(cur[0]) && NUM.test(cur[1]) && UUID.test(cur[2]) ? cur : null;
  const asOf = validCur ? new Date(validCur[0]) : (opts.now ?? new Date());
  const asOfIso = asOf.toISOString();

  const score = sql<number>`(1 + ${entries.signalCount} + 2 * ${entries.commentCount})::float8 / power(greatest(extract(epoch from (${asOfIso}::timestamptz - ${entries.publishedAt})) / 3600.0, 0) + 2, 1.4)`;

  const candidates = db
    .select({ id: entries.id, authorId: entries.authorId, score: score.as("score") })
    .from(entries)
    .where(
      and(
        visibleEntries(viewer),
        mutedOut(viewer),
        filterWhere(opts),
        sql`${entries.publishedAt} > ${asOfIso}::timestamptz - make_interval(days => ${DISCOVER_WINDOW_DAYS})`,
        sql`${entries.publishedAt} <= ${asOfIso}::timestamptz`,
        validCur
          ? or(
              sql`${score} < ${validCur[1]}::float8`,
              and(sql`${score} = ${validCur[1]}::float8`, sql`${entries.id} > ${validCur[2]}::uuid`),
            )
          : undefined,
      ),
    )
    .as("c");

  const ranked = db
    .select({
      id: candidates.id,
      score: candidates.score,
      rn: sql<number>`row_number() over (partition by ${candidates.authorId} order by ${candidates.score} desc, ${candidates.id} asc)`.as(
        "rn",
      ),
    })
    .from(candidates)
    .as("r");

  const rows = await db
    .select({ id: ranked.id, score: sql<string>`${ranked.score}::text` })
    .from(ranked)
    .where(sql`${ranked.rn} <= ${DISCOVER_PER_AUTHOR}`)
    .orderBy(desc(ranked.score), asc(ranked.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return finish(
    db,
    viewer,
    page.map((r) => r.id),
    rows.length > limit && last ? encodeCursor(asOfIso, last.score, last.id) : null,
  );
}

// --------------------------------------------------------------------------- search

/** Full text search over entries (websearch syntax), ranked by ts_rank then recency. */
export async function searchEntries(
  db: DbOrTx,
  viewer: FeedViewer,
  query: string,
  opts: PageOpts & FeedFilter = {},
): Promise<FeedPage> {
  const q = query.trim().slice(0, 200);
  if (!q) return { cards: [], nextCursor: null };
  const limit = clampLimit(opts.limit);
  const cur = decodeCursor(opts.cursor, 3);
  const validCur = cur && NUM.test(cur[0]) && TS.test(cur[1]) && UUID.test(cur[2]) ? cur : null;

  const tsq = sql`websearch_to_tsquery('english', ${q})`;
  const rank = sql<number>`ts_rank(${entries.search}, ${tsq})::float8`;

  const rows = await db
    .select({ id: entries.id, rank: sql<string>`${rank}::text`, at: tsText(entries.publishedAt) })
    .from(entries)
    .where(
      and(
        visibleEntries(viewer),
        mutedOut(viewer),
        filterWhere(opts),
        sql`${entries.search} @@ ${tsq}`,
        validCur
          ? or(
              sql`${rank} < ${validCur[0]}::float8`,
              and(
                sql`${rank} = ${validCur[0]}::float8`,
                or(
                  sql`${entries.publishedAt} < ${validCur[1]}::timestamptz`,
                  and(sql`${entries.publishedAt} = ${validCur[1]}::timestamptz`, sql`${entries.id} > ${validCur[2]}::uuid`),
                ),
              ),
            )
          : undefined,
      ),
    )
    .orderBy(desc(rank), desc(entries.publishedAt), asc(entries.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return finish(
    db,
    viewer,
    page.map((r) => r.id),
    rows.length > limit && last ? encodeCursor(last.rank, last.at, last.id) : null,
  );
}

export type MemberResult = MemberRef & { bio: string | null; location: string | null };

function escapeLike(s: string) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Members by handle or official name (substring, case-insensitive). Exact and prefix matches first. */
export async function searchMembers(
  db: DbOrTx,
  viewer: FeedViewer,
  query: string,
  limit = 12,
): Promise<MemberResult[]> {
  const q = query.trim().replace(/^@/, "").slice(0, 80);
  if (!q) return [];
  const contains = `%${escapeLike(q)}%`;
  const prefix = `${escapeLike(q)}%`;
  const rows = await db
    .select({ id: users.id, bio: users.bio, location: users.location })
    .from(users)
    .where(and(visibleMembers(viewer), or(ilike(users.handle, contains), ilike(users.legalName, contains))))
    .orderBy(
      sql`case when lower(${users.handle}) = lower(${q}) then 0 when ${users.handle} ilike ${prefix} then 1 when ${users.legalName} ilike ${prefix} then 2 else 3 end`,
      asc(users.memberNo),
    )
    .limit(Math.min(limit, 30));
  const refs = await loadMemberRefs(
    db,
    rows.map((r) => r.id),
  );
  return rows
    .map((r) => {
      const ref = refs.get(r.id);
      return ref ? { ...ref, bio: r.bio, location: r.location } : null;
    })
    .filter((m): m is MemberResult => Boolean(m));
}

// --------------------------------------------------------------------------- saved

/** The viewer's bookmarks, newest saved first. */
export async function savedFeed(db: DbOrTx, viewer: FeedViewer, opts: PageOpts & FeedFilter = {}): Promise<FeedPage> {
  const limit = clampLimit(opts.limit);
  const cur = decodeCursor(opts.cursor, 2);
  const validCur = cur && TS.test(cur[0]) && UUID.test(cur[1]) ? { at: cur[0], id: cur[1] } : null;
  const rows = await db
    .select({ id: entries.id, at: tsText(bookmarks.createdAt) })
    .from(bookmarks)
    .innerJoin(entries, eq(entries.id, bookmarks.entryId))
    .where(
      and(
        eq(bookmarks.userId, viewer.id),
        visibleEntries(viewer),
        filterWhere(opts),
        validCur ? sql`${bookmarks.createdAt} <= ${validCur.at}::timestamptz` : undefined,
        validCur
          ? or(
              sql`${bookmarks.createdAt} < ${validCur.at}::timestamptz`,
              and(sql`${bookmarks.createdAt} = ${validCur.at}::timestamptz`, sql`${entries.id} > ${validCur.id}::uuid`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(bookmarks.createdAt), asc(entries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return finish(
    db,
    viewer,
    page.map((r) => r.id),
    rows.length > limit && last ? encodeCursor(last.at, last.id) : null,
  );
}

/**
 * Entries in one collection, newest added first. Access to the collection itself is checked by the caller
 * (see getViewableCollection); entries still go through the visibility rule, and mutes do not apply.
 */
export async function collectionFeed(
  db: DbOrTx,
  viewer: FeedViewer,
  collectionId: string,
  opts: PageOpts & FeedFilter = {},
): Promise<FeedPage> {
  const limit = clampLimit(opts.limit);
  const cur = decodeCursor(opts.cursor, 2);
  const validCur = cur && TS.test(cur[0]) && UUID.test(cur[1]) ? { at: cur[0], id: cur[1] } : null;
  const rows = await db
    .select({ id: entries.id, at: tsText(collectionItems.addedAt) })
    .from(collectionItems)
    .innerJoin(entries, eq(entries.id, collectionItems.entryId))
    .where(
      and(
        eq(collectionItems.collectionId, collectionId),
        visibleEntries(viewer),
        filterWhere(opts),
        validCur
          ? or(
              sql`${collectionItems.addedAt} < ${validCur.at}::timestamptz`,
              and(sql`${collectionItems.addedAt} = ${validCur.at}::timestamptz`, sql`${entries.id} > ${validCur.id}::uuid`),
            )
          : undefined,
      ),
    )
    .orderBy(desc(collectionItems.addedAt), asc(entries.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return finish(
    db,
    viewer,
    page.map((r) => r.id),
    rows.length > limit && last ? encodeCursor(last.at, last.id) : null,
  );
}

// --------------------------------------------------------------------------- rails and empty states

export type FollowStats = { following: number; spaces: number; watches: number; tags: number };

/** What feeds the viewer's Following tab. Zero across the board means a first-run empty state. */
export async function getFollowStats(db: DbOrTx, viewerId: string): Promise<FollowStats> {
  const count = sql<number>`count(*)`.mapWith(Number);
  const [f, s, w, t] = await Promise.all([
    db.select({ n: count }).from(follows).where(eq(follows.followerId, viewerId)),
    db.select({ n: count }).from(spaceMembers).where(eq(spaceMembers.userId, viewerId)),
    db.select({ n: count }).from(projectWatches).where(eq(projectWatches.userId, viewerId)),
    db.select({ n: count }).from(tagFollows).where(eq(tagFollows.userId, viewerId)),
  ]);
  return { following: f[0]?.n ?? 0, spaces: s[0]?.n ?? 0, watches: w[0]?.n ?? 0, tags: t[0]?.n ?? 0 };
}

/** The last members to activate (excluding the viewer and blocked members). */
export async function recentMembers(db: DbOrTx, viewer: FeedViewer, limit = 5): Promise<MemberRef[]> {
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        visibleMembers(viewer),
        sql`${users.activatedAt} is not null`,
        sql`${users.id} <> ${viewer.id}`,
        sql`not exists (select 1 from mutes m where m.user_id = ${viewer.id} and m.target_type = 'user' and m.target = ${users}.id::text)`,
      ),
    )
    .orderBy(desc(users.activatedAt), asc(users.id))
    .limit(limit);
  const refs = await loadMemberRefs(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => refs.get(r.id)).filter((m): m is MemberRef => Boolean(m));
}

