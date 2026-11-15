import "server-only";
import path from "node:path";
import { promises as fs } from "node:fs";
import { deployContext, onNetlifyDeployment } from "@/lib/env";

/**
 * Object storage behind a tiny interface.
 * - Netlify (production, previews, `netlify dev`): Netlify Blobs. Objects are written with unguessable keys and are
 *   NEVER linked to from the app: Netlify Blobs has no public URLs, so every byte is read server side and streamed
 *   through app/media/[id]/route.ts or the signed media host (app/m/[id]/[file]/route.ts), which do the
 *   authentication and moderation-status checks.
 * - Local development, tests and self-hosting (PN_PRODUCTION=1): local disk under .data/uploads.
 */
export type StoredObject = { body: ReadableStream<Uint8Array> | Buffer; contentType: string; /** Bytes, when the store reports it. */ size?: number };

export interface Storage {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<StoredObject | null>;
  del(key: string): Promise<void>;
}

/** Keys are `<segment>/<segment>`; segments start with an alphanumeric, so "..", absolute paths and hidden files are impossible. */
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

export function assertValidKey(key: string) {
  if (key.length > 200 || !KEY_RE.test(key)) throw new Error(`Invalid storage key: ${key}`);
}

const TYPES: Record<string, string> = { ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg" };

export function createLocalStorage(dir = path.join(process.cwd(), ".data", "uploads")): Storage {
  const resolve = (key: string) => {
    assertValidKey(key);
    const full = path.join(/*turbopackIgnore: true*/ dir, key);
    if (!full.startsWith(dir + path.sep)) throw new Error("Invalid storage key");
    return full;
  };
  return {
    async put(key, bytes) {
      const file = resolve(key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, bytes);
    },
    async get(key) {
      try {
        const body = await fs.readFile(resolve(key));
        return { body, contentType: TYPES[path.extname(key)] ?? "application/octet-stream", size: body.length };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
    async del(key) {
      try {
        await fs.unlink(resolve(key));
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    },
  };
}

/** Netlify Blobs store names: production and previews never share objects, and `netlify dev` has its own. */
export function blobStoreName(context = deployContext): string {
  if (context === "production") return "uploads";
  if (context === "deploy-preview" || context === "branch-deploy") return "uploads-preview";
  return "uploads-dev";
}

/**
 * Netlify Blobs, a site-wide store (objects survive every deploy). Reads, writes and deletes use STRONG consistency:
 * the default is eventual (up to 60 seconds to propagate), which would let a revoked or deleted image keep serving
 * from the store after the database says it is gone.
 *
 * The site ID and token come from the platform: Netlify Functions (which serve this app) and `netlify dev` provide
 * them automatically, so there is no configuration. The store is never public: blobs are only reachable through our
 * own routes, which do the authentication and moderation-status checks.
 */
export function createNetlifyBlobStorage(name = blobStoreName()): Storage {
  const store = async () => {
    const { getStore } = await import("@netlify/blobs");
    return getStore({ name, consistency: "strong" });
  };
  return {
    async put(key, bytes, contentType) {
      assertValidKey(key);
      const res = await (await store()).set(key, new Blob([new Uint8Array(bytes)], { type: contentType }), {
        metadata: { contentType, size: bytes.length },
        onlyIfNew: true, // keys are unguessable and written once; never silently replace an object
      });
      if (!res.modified) throw new Error(`Storage key already exists: ${key}`);
    },
    async get(key) {
      assertValidKey(key);
      const res = await (await store()).getWithMetadata(key, { type: "stream" });
      if (!res) return null;
      const meta = res.metadata as { contentType?: unknown; size?: unknown };
      return {
        body: res.data as ReadableStream<Uint8Array>,
        contentType: typeof meta.contentType === "string" ? meta.contentType : (TYPES[path.extname(key)] ?? "application/octet-stream"),
        size: typeof meta.size === "number" ? meta.size : undefined,
      };
    },
    async del(key) {
      assertValidKey(key);
      await (await store()).delete(key);
    },
  };
}

/**
 * Netlify Blobs is available inside Netlify Functions and `netlify dev` (the platform sets the context). On a Netlify
 * deploy it is always used, so a missing context fails loudly instead of writing to the function's throwaway disk.
 */
function netlifyBlobsAvailable(): boolean {
  if (onNetlifyDeployment) return true;
  return Boolean((globalThis as { netlifyBlobsContext?: unknown }).netlifyBlobsContext || process.env.NETLIFY_BLOBS_CONTEXT);
}

let cached: Storage | undefined;

export function getStorage(): Storage {
  cached ??= netlifyBlobsAvailable() ? createNetlifyBlobStorage() : createLocalStorage();
  return cached;
}

/** Convenience facade over the configured adapter. */
export const storage: Storage = {
  put: (key, bytes, contentType) => getStorage().put(key, bytes, contentType),
  get: (key) => getStorage().get(key),
  del: (key) => getStorage().del(key),
};

export const fullKey = (uploadId: string) => `${uploadId}/full.webp`;
export const thumbKey = (uploadId: string) => `${uploadId}/thumb.webp`;
