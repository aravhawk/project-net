import { SLUG_HOLD_DAYS } from "../../../lib/agents/app-slug";

/** The slice of the R2 binding and Worker environment these Workers use, declared locally so no Workers types package is needed. */

export interface R2ObjectLike {
  key: string;
  size: number;
  /** When the object was last written. */
  uploaded: Date;
}

export interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream<Uint8Array>;
  text(): Promise<string>;
}

export interface R2ListResultLike {
  objects: R2ObjectLike[];
  truncated: boolean;
  cursor?: string;
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectBodyLike | null>;
  head(key: string): Promise<R2ObjectLike | null>;
  put(key: string, value: ArrayBuffer | string, options?: { httpMetadata?: { contentType?: string } }): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string; limit?: number }): Promise<R2ListResultLike>;
}

export interface Env {
  /** R2 binding. Holds apps/<slug>/<version>/<path>, apps/<slug>/live.json and private/<slug>/<version>/source.tgz. */
  APPS: R2BucketLike;
  /** Var. "subdomain" serves <slug>.<APPS_DOMAIN>, "path" serves <worker host>/<slug>/. */
  APPS_MODE: string;
  /** Var. The apps domain in subdomain mode. */
  APPS_DOMAIN?: string;
  /** Var. Origin of the app, used for the frame-ancestors header. */
  PN_APP_URL: string;
  /** Secret. Verifies deploy tokens and signed deletes. */
  AGENT_PROXY_SECRET: string;
}

export interface LiveManifest {
  version: string;
  /** The version that was live before this one. Its files are kept, so assets that older cached pages and open clients still ask for keep resolving. */
  previous?: string;
  files: number;
  bytes: number;
  deployedAt: string;
}

/**
 * Versions are deleted only once everything in them is older than this. The longest run is 25 minutes, so a version still
 * being staged or just committed is always younger, and a commit that read the live version long ago can never delete one
 * that became live since.
 */
export const PRUNE_GRACE_MS = 60 * 60 * 1000;

/** How long a tombstone refuses writes: the app's hold on a freed name (lib/agents/app-slug.ts), after which the name may belong to someone else. */
export const TOMBSTONE_TTL_MS = SLUG_HOLD_DAYS * 24 * 60 * 60 * 1000;

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 500;
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
export const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const appPrefix = (slug: string) => `apps/${slug}/`;
export const liveKey = (slug: string) => `apps/${slug}/live.json`;
/**
 * Everything private to an app, outside the `apps/` prefix so nothing that serves an app can reach it. The saved source is
 * kept per version (`private/<slug>/<version>/source.tgz`), so the one `live.json` names a version's files and its source together.
 */
/**
 * Written when an app is deleted: the slug takes no more uploads, commits or sources, so a runner that still holds a deploy
 * token cannot bring the app back. It holds the time of the delete and expires after `TOMBSTONE_TTL_MS`, when the app has
 * released the name for a new owner. Outside `apps/` and `private/`, so no prune or delete touches it.
 */
export const tombstoneKey = (slug: string) => `deleted/${slug}`;
export const privatePrefix = (slug: string) => `private/${slug}/`;
export const sourceKey = (slug: string, version: string) => `private/${slug}/${version}/source.tgz`;
/** A file a run made for its member (Launch Kit's demo GIF and covers), private like the source. */
export const artifactPrefix = (slug: string) => `artifacts/${slug}/`;

/** Lists every object under a prefix, following R2's pages. */
export async function listAll(bucket: R2BucketLike, prefix: string): Promise<R2ObjectLike[]> {
  const objects: R2ObjectLike[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix, cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

export function json(status: number, data: unknown, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
}

export function problem(status: number, code: string, message: string, headers?: Record<string, string>): Response {
  return json(status, { error: { code, message } }, headers);
}

/** Reads a body as bytes, or returns null as soon as it is known to exceed `max` bytes. */
export async function readLimited(request: Request, max: number): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (declared && Number(declared) > max) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

/**
 * Decodes and cleans a path from a URL: empty and "." segments drop out, and "..", backslashes and control characters
 * are refused. Returns null for a path that is not allowed. Decoding comes first so an encoded slash cannot hide a "..".
 */
export function normalizePath(raw: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x5c) return null;
  }
  const segments: string[] = [];
  for (const segment of decoded.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") return null;
    segments.push(segment);
  }
  const path = segments.join("/");
  return path.length > 512 ? null : path;
}
