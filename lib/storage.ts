import "server-only";
import path from "node:path";
import { promises as fs } from "node:fs";
import { blobToken } from "@/lib/env";

/**
 * Object storage behind a tiny interface.
 * - Production: Vercel Blob (when BLOB_READ_WRITE_TOKEN is set). Objects are written to a PRIVATE store with unguessable
 *   keys and are NEVER linked to from the app: every byte is read server side with the token and streamed through
 *   app/media/[id]/route.ts, which does the authentication and moderation-status checks. Blob URLs are never stored
 *   or exposed. (Set BLOB_ACCESS=public only if the store was created public: quarantined images then rely on
 *   unguessable URLs alone, which is weaker.)
 * - Development and tests: local disk under .data/uploads.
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

export function createBlobStorage(token: string): Storage {
  // Private by default: held and quarantined images must not be fetchable by URL. A store created as public needs
  // BLOB_ACCESS=public, otherwise Vercel Blob rejects the write loudly (better than quietly publishing).
  const access = process.env.BLOB_ACCESS === "public" ? "public" : "private";
  return {
    async put(key, bytes, contentType) {
      assertValidKey(key);
      const { put } = await import("@vercel/blob");
      await put(key, bytes, {
        access,
        token,
        contentType,
        addRandomSuffix: false,
        allowOverwrite: false,
        cacheControlMaxAge: 31536000, // only matters for a public store; private reads always pass through our route
      });
    },
    async get(key) {
      assertValidKey(key);
      const { get, BlobNotFoundError } = await import("@vercel/blob");
      try {
        const res = await get(key, { access, token });
        if (!res || res.statusCode !== 200) return null;
        return { body: res.stream, contentType: res.blob.contentType, size: res.blob.size };
      } catch (err) {
        if (err instanceof BlobNotFoundError) return null;
        throw err;
      }
    },
    async del(key) {
      assertValidKey(key);
      const { del } = await import("@vercel/blob");
      await del(key, { token });
    },
  };
}

let cached: Storage | undefined;

export function getStorage(): Storage {
  cached ??= blobToken ? createBlobStorage(blobToken) : createLocalStorage();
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
