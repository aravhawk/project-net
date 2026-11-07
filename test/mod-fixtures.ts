/** Fixtures for the trust & safety / admin slice tests. */
import sharp from "sharp";
import { users, entries, comments, spaces, type User } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { Storage } from "@/lib/storage";

let n = 0;

export async function makeUser(db: Db, over: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  n++;
  const [u] = await db
    .insert(users)
    .values({
      email: `user${n}-${Math.random().toString(36).slice(2, 7)}@example.org`,
      handle: `user_${n}_${Math.random().toString(36).slice(2, 6)}`,
      legalName: `Test Person ${n}`,
      status: "active",
      onboardedAt: new Date(),
      activatedAt: new Date(),
      ...over,
    })
    .returning();
  return u;
}

export async function makeSpace(db: Db) {
  n++;
  const [s] = await db.insert(spaces).values({ slug: `space-${n}`, name: `Space ${n}` }).returning();
  return s;
}

export async function makeEntry(db: Db, authorId: string, over: Partial<typeof entries.$inferInsert> = {}) {
  const space = await makeSpace(db);
  const [e] = await db
    .insert(entries)
    .values({ kind: "note", authorId, spaceId: space.id, bodyMd: "Hello", bodyHtml: "<p>Hello</p>", tags: ["x"], ...over })
    .returning();
  return e;
}

export async function makeComment(db: Db, entryId: string, authorId: string) {
  const [c] = await db.insert(comments).values({ entryId, authorId, bodyMd: "c", bodyHtml: "<p>c</p>" }).returning();
  return c;
}

export function memoryStorage(): Storage & { objects: Map<string, Buffer> } {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    async put(key, bytes) {
      objects.set(key, bytes);
    },
    async get(key) {
      const body = objects.get(key);
      return body ? { body, contentType: "image/webp" } : null;
    },
    async del(key) {
      objects.delete(key);
    },
  };
}

export const solid = (width: number, height: number, background = "#336699") => ({
  create: { width, height, channels: 3 as const, background },
});

export const png = (w = 64, h = 48) => sharp(solid(w, h)).png().toBuffer();
export const jpeg = (w = 64, h = 48) => sharp(solid(w, h)).jpeg().toBuffer();
