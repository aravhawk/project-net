import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeEntry, makeUser } from "@/test/mod-fixtures";
import { entries, uploads, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { loadMemberRefs } from "@/lib/members/refs";
import { hydrateEntryCards } from "@/lib/entries/cards";
import { currentAvatar } from "@/lib/identity/settings-data";
import { uploadUrl } from "@/lib/uploads/service";

/** Signed media host URLs are handed out for approved uploads only. Everything else keeps no URL or the login-gated one. */
describe("media URLs in server data", () => {
  let db: Db;
  const statuses = ["approved", "held", "pending", "rejected"] as const;

  beforeEach(async () => {
    db = await createTestDb();
  });
  afterEach(() => vi.unstubAllEnvs());

  const upload = async (ownerId: string, purpose: "avatar" | "cover", status: (typeof statuses)[number]) => {
    const [row] = await db.insert(uploads).values({ ownerId, purpose, storageKey: "x", mime: "image/webp", bytes: 1, status }).returning();
    return row.id;
  };
  const signedRe = (id: string, variant: string) => new RegExp(`^https://media\\.example\\.org/m/${id}/${variant}\\.webp\\?e=\\d+&s=[\\w-]+$`);

  it("member refs: avatars are signed only when approved", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const refs = new Map<string, { avatar: string; url: string | null }>();
    for (const status of statuses) {
      const user = await makeUser(db);
      const id = await upload(user.id, "avatar", status);
      await db.update(users).set({ avatarUploadId: id }).where(eq(users.id, user.id));
      refs.set(status, { avatar: id, url: (await loadMemberRefs(db, [user.id])).get(user.id)!.avatarUrl });
    }
    const approved = refs.get("approved")!;
    expect(approved.url).toMatch(signedRe(approved.avatar, "thumb"));
    for (const status of ["held", "pending", "rejected"] as const) expect(refs.get(status)!.url).toBeNull();
  });

  it("entry cards: covers are signed only when approved", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const author = await makeUser(db);
    const ids: Record<string, { entry: string; upload: string }> = {};
    for (const status of statuses) {
      const entry = await makeEntry(db, author.id);
      const up = await upload(author.id, "cover", status);
      await db.update(entries).set({ coverUploadId: up }).where(eq(entries.id, entry.id));
      ids[status] = { entry: entry.id, upload: up };
    }
    const cards = await hydrateEntryCards(db, Object.values(ids).map((i) => i.entry), author.id);
    const url = (status: string) => cards.find((c) => c.id === ids[status].entry)!.coverUrl;
    expect(url("approved")).toMatch(signedRe(ids.approved.upload, "thumb"));
    for (const status of ["held", "pending", "rejected"]) expect(url(status)).toBeNull();
  });

  it("falls back to the login-gated /media URL for approved uploads when no media host is configured", async () => {
    const user = await makeUser(db);
    const id = await upload(user.id, "avatar", "approved");
    await db.update(users).set({ avatarUploadId: id }).where(eq(users.id, user.id));
    expect((await loadMemberRefs(db, [user.id])).get(user.id)!.avatarUrl).toBe(`/media/${id}?v=thumb`);
    expect(await currentAvatar(db, id)).toMatchObject({ url: `/media/${id}?v=thumb`, status: "approved" });
  });

  it("settings avatar: signed when approved, no URL otherwise", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const user = await makeUser(db);
    const ok = await upload(user.id, "avatar", "approved");
    const held = await upload(user.id, "avatar", "held");
    expect((await currentAvatar(db, ok))!.url).toMatch(signedRe(ok, "thumb"));
    expect((await currentAvatar(db, held))!.url).toBeNull();
  });

  it("upload results: approved is signed, pending and held keep the login-gated URL, rejected has none", () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const id = "7d1f3c52-0b4e-4c7a-9a52-1f0d3d4a8b11";
    expect(uploadUrl(id, "approved")).toMatch(signedRe(id, "full"));
    expect(uploadUrl(id, "pending")).toBe(`/media/${id}`);
    expect(uploadUrl(id, "held")).toBe(`/media/${id}`);
    expect(uploadUrl(id, "rejected")).toBeNull();
  });
});
