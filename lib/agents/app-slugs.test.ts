import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRuns, appSlugs } from "@/lib/db/schema";
import { SLUG_HOLD_DAYS } from "./app-slug";
import { checkAppSlug, claimAppSlug, claimAutoSlug, purgeExpiredAppSlugs, reconcileAppSlug, releaseAppSlugs, releaseAppSlugsOf } from "./app-slugs";
import { createRun } from "./runs";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

const NOW = new Date("2026-11-18T15:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const RUN = "7c0b25a8-1111-4222-8333-444455556666";
const outcome = (p: Promise<unknown>) => p.then(() => "ok", (err: { code?: string }) => err.code);

describe("claimAppSlug", () => {
  it("gives a free name to the first member and records who owns it", async () => {
    const user = await makeUser(db);
    await claimAppSlug(db, { slug: "study-timer", userId: user.id, runId: RUN, now: NOW });
    const [row] = await db.select().from(appSlugs).where(eq(appSlugs.slug, "study-timer"));
    expect(row).toMatchObject({ userId: user.id, runId: RUN, releasedAt: null });
  });

  it("refuses a name another member has, a reserved name and a malformed one", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    await claimAppSlug(db, { slug: "study-timer", userId: a.id, runId: RUN, now: NOW });
    await expect(claimAppSlug(db, { slug: "study-timer", userId: b.id, runId: RUN, now: NOW })).rejects.toThrow("That address is taken. Pick another.");
    await expect(claimAppSlug(db, { slug: "send", userId: b.id, runId: RUN, now: NOW })).rejects.toMatchObject({ code: "slug_taken", message: "That address is reserved. Pick another." });
    await expect(claimAppSlug(db, { slug: "Study Timer", userId: b.id, runId: RUN, now: NOW })).rejects.toMatchObject({ code: "invalid" });
    await expect(claimAppSlug(db, { slug: "lk-abc", userId: b.id, runId: RUN, now: NOW })).rejects.toMatchObject({ code: "slug_taken" });
  });

  it("lets exactly one of many members who claim the same name at once win", async () => {
    const members = await Promise.all(Array.from({ length: 8 }, () => makeUser(db)));
    const results = await Promise.all(members.map((m) => outcome(claimAppSlug(db, { slug: "study-timer", userId: m.id, runId: crypto.randomUUID(), now: NOW }))));
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "slug_taken")).toHaveLength(7);
    const rows = await db.select().from(appSlugs);
    expect(rows).toHaveLength(1);
    expect(members.map((m) => m.id)).toContain(rows[0].userId);
  });

  it("keeps a released name away from everyone for the whole hold, then gives it to the next member", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    await claimAppSlug(db, { slug: "study-timer", userId: a.id, runId: RUN, now: NOW });
    await releaseAppSlugs(db, a.id, NOW);
    const [freed] = await db.select().from(appSlugs);
    expect(freed).toMatchObject({ userId: null, runId: null, releasedAt: NOW });

    const justBefore = new Date(NOW.getTime() + SLUG_HOLD_DAYS * DAY - 1000);
    await expect(claimAppSlug(db, { slug: "study-timer", userId: b.id, runId: RUN, now: justBefore })).rejects.toThrow("held until 2026-12-18");
    await expect(claimAppSlug(db, { slug: "study-timer", userId: a.id, runId: RUN, now: justBefore })).rejects.toMatchObject({ code: "slug_taken" });

    const after = new Date(NOW.getTime() + SLUG_HOLD_DAYS * DAY);
    await claimAppSlug(db, { slug: "study-timer", userId: b.id, runId: RUN, now: after });
    const [row] = await db.select().from(appSlugs);
    expect(row).toMatchObject({ userId: b.id, runId: RUN, releasedAt: null });
  });

  it("lets a member take back a name of theirs that no build uses, and not one a build is using", async () => {
    const user = await makeUser(db);
    const first = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.update(agentRuns).set({ status: "failed" }).where(eq(agentRuns.id, first.id));
    const retry = await createRun(db, user.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    expect(retry.appSlug).toBe("study-timer");
    expect((await db.select().from(appSlugs))[0].runId).toBe(retry.id);

    await expect(createRun(db, user.id, { agent: "ship_it", prompt: "again", appSlug: "study-timer" }, NOW)).rejects.toMatchObject({ code: "slug_taken" });
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, retry.id));
    await expect(createRun(db, user.id, { agent: "ship_it", prompt: "again", appSlug: "study-timer" }, NOW)).rejects.toMatchObject({ code: "slug_taken" });
  });
});

describe("an app the code before addresses assigned after the backfill", () => {
  it("stays with its member: the registry catches up and nobody else can claim the name", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    const legacy = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.update(agentRuns).set({ status: "done" }).where(eq(agentRuns.id, legacy.id));
    await db.delete(appSlugs);

    expect(await checkAppSlug(db, other.id, "study-timer", NOW)).toMatchObject({ state: "taken" });
    expect(await checkAppSlug(db, owner.id, "study-timer", NOW)).toEqual({ state: "free" });
    await expect(createRun(db, other.id, { agent: "ship_it", prompt: "mine", appSlug: "study-timer" }, NOW)).rejects.toMatchObject({ code: "slug_taken" });
    await expect(claimAppSlug(db, { slug: "study-timer", userId: owner.id, runId: RUN, now: NOW })).rejects.toMatchObject({ code: "slug_taken" });
    const [row] = await db.select().from(appSlugs);
    expect(row).toMatchObject({ slug: "study-timer", userId: owner.id, runId: legacy.id, releasedAt: null });
  });
});

describe("purgeExpiredAppSlugs", () => {
  it("deletes rows once their hold has ended and keeps owned and still held ones", async () => {
    const [a, b, c] = [await makeUser(db), await makeUser(db), await makeUser(db)];
    await claimAppSlug(db, { slug: "old-name", userId: a.id, runId: RUN, now: NOW });
    await releaseAppSlugs(db, a.id, NOW);
    await claimAppSlug(db, { slug: "recent-name", userId: b.id, runId: RUN, now: NOW });
    await releaseAppSlugs(db, b.id, new Date(NOW.getTime() + 10 * DAY));
    await claimAppSlug(db, { slug: "owned-name", userId: c.id, runId: RUN, now: NOW });

    expect(await purgeExpiredAppSlugs(db, new Date(NOW.getTime() + SLUG_HOLD_DAYS * DAY))).toBe(1);
    expect((await db.select({ slug: appSlugs.slug }).from(appSlugs)).map((r) => r.slug).sort()).toEqual(["owned-name", "recent-name"]);
    expect(await purgeExpiredAppSlugs(db, new Date(NOW.getTime() + SLUG_HOLD_DAYS * DAY))).toBe(0);
  });
});

describe("reconcileAppSlug and releaseAppSlugsOf (#19)", () => {
  it("registers an unregistered legacy app to the member who ran it, and refuses the other member's claim on the name", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    const legacy = await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.delete(appSlugs);

    expect(await reconcileAppSlug(db, { slug: "study-timer", userId: other.id, runId: RUN })).toBe(false);
    expect(await reconcileAppSlug(db, { slug: "study-timer", userId: owner.id, runId: legacy.id })).toBe(true);
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "study-timer", userId: owner.id, releasedAt: null }]);
  });

  it("records a release even when the address never had a registry row, so it never looks free during the Worker's tombstone", async () => {
    const [owner, other] = [await makeUser(db), await makeUser(db)];
    await createRun(db, owner.id, { agent: "ship_it", prompt: "a study timer", appSlug: "study-timer" }, NOW);
    await db.delete(appSlugs);
    await db.delete(agentRuns);

    await releaseAppSlugsOf(db, owner.id, ["study-timer"], NOW);
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "study-timer", userId: null, releasedAt: NOW }]);
    expect(await checkAppSlug(db, other.id, "study-timer", NOW)).toMatchObject({ state: "held" });
    expect(await checkAppSlug(db, owner.id, "study-timer", NOW)).toMatchObject({ state: "held" });
    expect(await checkAppSlug(db, other.id, "study-timer", new Date(NOW.getTime() + SLUG_HOLD_DAYS * DAY))).toEqual({ state: "free" });
  });

  it("never releases a name another member owns", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    await claimAppSlug(db, { slug: "study-timer", userId: a.id, runId: RUN, now: NOW });
    await releaseAppSlugsOf(db, b.id, ["study-timer"], NOW);
    expect(await db.select().from(appSlugs)).toMatchObject([{ slug: "study-timer", userId: a.id, releasedAt: null }]);
  });
});

describe("claimAutoSlug", () => {
  it("makes a name from the first words and moves on to -2, -3 when it is taken", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    expect(await claimAutoSlug(db, { text: "Flashcards for AP Biology exams", userId: a.id, runId: crypto.randomUUID(), now: NOW })).toBe("flashcards-for-ap-biology");
    expect(await claimAutoSlug(db, { text: "Flashcards for AP Biology", userId: b.id, runId: crypto.randomUUID(), now: NOW })).toBe("flashcards-for-ap-biology-2");
    expect(await claimAutoSlug(db, { text: "Flashcards for AP Biology", userId: (await makeUser(db)).id, runId: crypto.randomUUID(), now: NOW })).toBe("flashcards-for-ap-biology-3");
  });

  it("falls back to my-app for a request with no usable word, and steps past reserved names", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    expect(await claimAutoSlug(db, { text: "☕", userId: a.id, runId: crypto.randomUUID(), now: NOW })).toBe("my-app");
    expect(await claimAutoSlug(db, { text: "send", userId: b.id, runId: crypto.randomUUID(), now: NOW })).toBe("send-2");
  });
});

describe("checkAppSlug", () => {
  it("says free, invalid, taken and held, with a free suggestion when the name is not", async () => {
    const [a, b] = [await makeUser(db), await makeUser(db)];
    await claimAppSlug(db, { slug: "study-timer", userId: a.id, runId: RUN, now: NOW });
    await claimAppSlug(db, { slug: "study-timer-2", userId: a.id, runId: crypto.randomUUID(), now: NOW });
    await claimAppSlug(db, { slug: "old-app", userId: a.id, runId: crypto.randomUUID(), now: NOW });
    await releaseAppSlugsOf(db, a.id, ["old-app"], NOW);

    const later = new Date(NOW.getTime() + 31 * DAY);
    expect(await checkAppSlug(db, b.id, "brand-new", later)).toEqual({ state: "free" });
    expect(await checkAppSlug(db, b.id, "send", later)).toMatchObject({ state: "invalid", message: "That address is reserved. Pick another." });
    expect(await checkAppSlug(db, b.id, "ab", later)).toMatchObject({ state: "invalid" });
    expect(await checkAppSlug(db, b.id, "study-timer", later)).toEqual({ state: "taken", message: "That address is taken. Pick another.", suggestion: "study-timer-3" });
    expect(await checkAppSlug(db, a.id, "study-timer", later)).toEqual({ state: "free" });
    expect(await checkAppSlug(db, b.id, "old-app", new Date(NOW.getTime() + 2 * DAY))).toMatchObject({ state: "held", message: expect.stringContaining("held until 2026-12-18") });
    expect(await checkAppSlug(db, a.id, "old-app", new Date(NOW.getTime() + 2 * DAY))).toMatchObject({ state: "held" });
    expect(await checkAppSlug(db, b.id, "old-app", later)).toEqual({ state: "free" });
  });
});
