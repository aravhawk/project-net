import "server-only";
import { and, eq, inArray, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { uploads, users } from "@/lib/db/schema";
import { approvedMediaUrl } from "@/lib/media-sign";

/**
 * Inline images in entry and comment bodies are stored as `/media/<id>` (lib/markdown.ts). Served as stored, each one
 * costs the browser a request to our /media route (a function and a database lookup) that answers with an uncacheable
 * redirect to the signed media host, and arrives without a size, so the text under it jumps when it loads. At read
 * time we look every one of them up in a single query and point approved ones straight at the URL the /media route
 * would serve, with width and height. Anything else keeps its /media/<id> src and goes through the route as before.
 *
 * Only our own sanitized HTML is rewritten, never markdown. rehype-stringify writes `src` first on every img (it is the
 * first property mdast-util-to-hast sets, and rehypeLocalImages only lets /media/ sources through), and a `"` inside
 * any attribute value or text is escaped, so this exact prefix can only be the start of a real image tag.
 */
const INLINE_MEDIA = /<img src="\/media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\?v=\w+)?"/g;

/** One page never needs more; past this, images simply keep their /media/ src. Keeps the query's parameter list small. */
const MAX_LOOKUP = 500;

/** Stored dimensions of an approved upload's full variant. Null for rows written before they were recorded. */
export type InlineMedia = { width: number | null; height: number | null };

export type MediaUrlFor = (uploadId: string, variant?: "thumb") => string | null;

/** Upload ids of the inline images in sanitized HTML, deduplicated, in order of appearance. */
export function inlineMediaIds(html: string): string[] {
  if (!html.includes("/media/")) return [];
  const ids = new Set<string>();
  for (const m of html.matchAll(INLINE_MEDIA)) ids.add(m[1]);
  return [...ids];
}

/**
 * Which of these uploads may be linked directly, in one query. The rule is the signed host's
 * (app/m/[id]/[file]/route.ts): approved, and the owner not deleted. That is also what an active member gets from
 * /media/<id>, which redirects approved images there. Pending and held images are only ever shown to their owner and
 * staff by the /media route itself, so they are left out here and keep going through it.
 */
export async function loadInlineMedia(db: DbOrTx, ids: string[]): Promise<Map<string, InlineMedia>> {
  const unique = [...new Set(ids)].slice(0, MAX_LOOKUP);
  if (unique.length === 0) return new Map();
  const rows = await db
    .select({ id: uploads.id, width: uploads.width, height: uploads.height })
    .from(uploads)
    .innerJoin(users, eq(users.id, uploads.ownerId))
    .where(and(inArray(uploads.id, unique), eq(uploads.status, "approved"), ne(users.status, "deleted")));
  return new Map(rows.map((r) => [r.id, { width: r.width, height: r.height }]));
}

const escapeAttr = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const dimension = (n: number | null): n is number => typeof n === "number" && Number.isInteger(n) && n > 0;

/**
 * Point the inline images found in `media` at their direct URL and give them their size. Ids not in `media` are left
 * exactly as they are. `?v=thumb` keeps the thumb variant, like the /media route; stored sizes describe the full
 * variant, so a thumb gets no size. Without MEDIA_BASE_URL the direct URL is /media/<id> itself, and only the size is
 * added.
 */
export function rewriteInlineMedia(html: string, media: Map<string, InlineMedia>, urlFor: MediaUrlFor = approvedMediaUrl): string {
  if (media.size === 0 || !html.includes("/media/")) return html;
  return html.replace(INLINE_MEDIA, (whole, id: string, query: string | undefined) => {
    const found = media.get(id);
    if (!found) return whole;
    const thumb = query === "?v=thumb";
    const src = urlFor(id, thumb ? "thumb" : undefined);
    if (!src) return whole;
    const size = !thumb && dimension(found.width) && dimension(found.height) ? ` width="${found.width}" height="${found.height}"` : "";
    return `<img src="${escapeAttr(src)}"${size}`;
  });
}

/** Rewrite the inline images of one piece of sanitized HTML. One query, none when there are no images. */
export async function resolveInlineMedia(db: DbOrTx, html: string): Promise<string> {
  const ids = inlineMediaIds(html);
  if (ids.length === 0) return html;
  return rewriteInlineMedia(html, await loadInlineMedia(db, ids));
}

type HtmlNode<T> = { bodyHtml: string; children: T[] };

/** The same for a whole comment tree: every comment's images in one query, none when no comment has one. */
export async function resolveTreeMedia<T extends HtmlNode<T>>(db: DbOrTx, tree: T[]): Promise<T[]> {
  const ids = new Set<string>();
  const collect = (list: T[]) => {
    for (const n of list) {
      for (const id of inlineMediaIds(n.bodyHtml)) ids.add(id);
      collect(n.children);
    }
  };
  collect(tree);
  if (ids.size === 0) return tree;
  const media = await loadInlineMedia(db, [...ids]);
  if (media.size === 0) return tree;
  const apply = (list: T[]): T[] => list.map((n) => ({ ...n, bodyHtml: rewriteInlineMedia(n.bodyHtml, media), children: apply(n.children) }));
  return apply(tree);
}
