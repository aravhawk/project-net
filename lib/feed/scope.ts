import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db, DbOrTx } from "@/lib/db";
import { spaces, users, type User } from "@/lib/db/schema";
import { isStaff } from "@/lib/auth/viewer";
import { getViewableCollection } from "@/lib/collections/service";
import {
  discoverFeed,
  followingFeed,
  profileFeed,
  savedFeed,
  searchEntries,
  spaceFeed,
  tagFeed,
  collectionFeed,
  type FeedPage,
  type FeedViewer,
} from "./queries";

export const KINDS = ["project", "update", "research", "ask", "note"] as const;
export const STATUSES = ["idea", "building", "shipped", "paused", "archived"] as const;

const kind = z.enum(KINDS).optional();
const status = z.enum(STATUSES).optional();

/** Everything needed to continue a feed from the client. Validated again on every request. */
export const feedScopeSchema = z.discriminatedUnion("feed", [
  z.object({ feed: z.literal("following"), kind, status }),
  z.object({ feed: z.literal("discover"), kind, status }),
  z.object({ feed: z.literal("space"), slug: z.string().min(1).max(80), kind, status }),
  z.object({ feed: z.literal("profile"), handle: z.string().min(1).max(40), kind, status }),
  z.object({ feed: z.literal("tag"), tag: z.string().min(1).max(60), kind, status }),
  z.object({ feed: z.literal("search"), q: z.string().min(1).max(200), kind, status }),
  z.object({ feed: z.literal("saved"), kind, status }),
  z.object({ feed: z.literal("collection"), id: z.uuid(), kind, status }),
]);
export type FeedScope = z.infer<typeof feedScopeSchema>;

export function feedViewer(user: Pick<User, "id" | "role">): FeedViewer {
  return { id: user.id, staff: isStaff(user) };
}

const EMPTY: FeedPage = { cards: [], nextCursor: null };

/** One entry point for first pages (server) and "Load more" (server action). */
export async function loadFeedPage(
  db: Db | DbOrTx,
  viewer: FeedViewer,
  scope: FeedScope,
  cursor?: string | null,
): Promise<FeedPage> {
  const f = { kind: scope.kind, status: scope.status, cursor };
  switch (scope.feed) {
    case "following":
      return followingFeed(db, viewer, f);
    case "discover":
      return discoverFeed(db, viewer, f);
    case "space": {
      const [s] = await db.select({ id: spaces.id }).from(spaces).where(eq(spaces.slug, scope.slug)).limit(1);
      return s ? spaceFeed(db, viewer, s.id, f) : EMPTY;
    }
    case "profile": {
      const [u] = await db.select({ id: users.id }).from(users).where(eq(users.handle, scope.handle.toLowerCase())).limit(1);
      return u ? profileFeed(db, viewer, u.id, f) : EMPTY;
    }
    case "tag":
      return tagFeed(db, viewer, scope.tag, f);
    case "search":
      return searchEntries(db, viewer, scope.q, f);
    case "saved":
      return savedFeed(db, viewer, f);
    case "collection": {
      const c = await getViewableCollection(db, viewer, scope.id);
      return c ? collectionFeed(db, viewer, c.id, f) : EMPTY;
    }
  }
}

type ResolvedScope = Extract<FeedScope, { feed: "space" | "profile" | "collection" }>;

/**
 * The first page of a space, profile or collection feed whose page already looked up (and, for a collection, checked)
 * that space, member or collection: `id` is what loadFeedPage would resolve from the scope, so the lookup is not
 * repeated. "Load more" still sends the scope and goes through loadFeedPage.
 */
export function loadResolvedFeedPage(db: Db | DbOrTx, viewer: FeedViewer, scope: ResolvedScope, id: string): Promise<FeedPage> {
  const f = { kind: scope.kind, status: scope.status, cursor: undefined };
  switch (scope.feed) {
    case "space":
      return spaceFeed(db, viewer, id, f);
    case "profile":
      return profileFeed(db, viewer, id, f);
    case "collection":
      return collectionFeed(db, viewer, id, f);
  }
}
