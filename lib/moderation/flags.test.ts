import { describe, expect, it, beforeEach } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeComment, makeEntry, makeUser } from "@/test/mod-fixtures";
import { auditLog, comments, entries, flags, notifications, rateLimits, users } from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { flagContent, resolveFlags, setContentHidden } from "./flags";

describe("flagging", () => {
  let db: Db;
  let author: User;
  let mod: User;
  let founder: User;
  let entryId: string;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    author = await makeUser(db);
    entryId = (await makeEntry(db, author.id)).id;
  });

  const flag = (userId: string, id = entryId, type: "entry" | "comment" = "entry") =>
    flagContent(db, userId, { targetType: type, targetId: id, reason: "spam" });
  const entry = async () => (await db.select().from(entries).where(eq(entries.id, entryId)))[0];

  it("hides at weighted threshold 3, notifies the author, and audits", async () => {
    const [a, b, c] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    expect((await flag(a.id)).hidden).toBe(false);
    expect((await flag(b.id)).hidden).toBe(false);
    expect((await entry()).hiddenAt).toBeNull();
    expect((await flag(c.id)).hidden).toBe(true);
    expect((await entry()).hiddenAt).not.toBeNull();

    const notes = await db.select().from(notifications).where(eq(notifications.userId, author.id));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ type: "moderation", entryId, data: { action: "hidden", targetType: "entry" } });
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "flag.auto_hide"));
    expect(log).toHaveLength(1);
    expect(log[0].actorId).toBeNull();
  });

  it("does not allow flagging your own content", async () => {
    await expect(flag(author.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("is unique per member and target", async () => {
    const a = await makeUser(db);
    await flag(a.id);
    await expect(flag(a.id)).rejects.toMatchObject({ code: "duplicate" });
  });

  it("counts lineage (direct inviter or invitee) as zero weight", async () => {
    const inviter = await makeUser(db);
    const invitee = await makeUser(db);
    await db.update(users).set({ invitedById: inviter.id }).where(eq(users.id, author.id));
    await db.update(users).set({ invitedById: author.id }).where(eq(users.id, invitee.id));
    await flag(inviter.id);
    await flag(invitee.id);
    const rows = await db.select().from(flags).where(eq(flags.targetId, entryId));
    expect(rows.map((r) => r.weight)).toEqual([0, 0]);
    const [x, y, z] = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    await flag(x.id);
    await flag(y.id);
    expect((await entry()).hiddenAt).toBeNull(); // lineage added nothing
    await flag(z.id);
    expect((await entry()).hiddenAt).not.toBeNull();
  });

  it("weights trusted flaggers (3+ upheld flags) at 1.5", async () => {
    const trusted = await makeUser(db);
    for (let i = 0; i < 3; i++) {
      const e = await makeEntry(db, (await makeUser(db)).id);
      await flag(trusted.id, e.id);
      await resolveFlags(db, mod.id, { targetType: "entry", targetId: e.id, outcome: "upheld" });
    }
    await flag(trusted.id);
    const [row] = await db.select().from(flags).where(and(eq(flags.targetId, entryId), eq(flags.userId, trusted.id)));
    expect(row.weight).toBe(1.5);
    await flag((await makeUser(db)).id); // 2.5
    expect((await entry()).hiddenAt).toBeNull();
    await flag((await makeUser(db)).id); // 3.5
    expect((await entry()).hiddenAt).not.toBeNull();
  });

  it("never auto-hides an administrator's content but keeps it queued", async () => {
    const e = await makeEntry(db, founder.id);
    for (let i = 0; i < 4; i++) await flag((await makeUser(db)).id, e.id);
    const [row] = await db.select().from(entries).where(eq(entries.id, e.id));
    expect(row.hiddenAt).toBeNull();
    const open = await db.select().from(flags).where(eq(flags.targetId, e.id));
    expect(open).toHaveLength(4);
    expect(open.every((f) => f.resolvedAt === null)).toBe(true);
  });

  it("hides comments the same way", async () => {
    const c = await makeComment(db, entryId, author.id);
    for (let i = 0; i < 3; i++) await flag((await makeUser(db)).id, c.id, "comment");
    const [row] = await db.select().from(comments).where(eq(comments.id, c.id));
    expect(row.hiddenAt).not.toBeNull();
    const [n] = await db.select().from(notifications).where(eq(notifications.userId, author.id));
    expect(n).toMatchObject({ commentId: c.id, entryId });
  });

  it("rate limits flags at 20 a day", async () => {
    const f = await makeUser(db);
    await db.insert(rateLimits).values({
      key: `flag:${f.id}`,
      windowStart: new Date(Math.floor(Date.now() / 1000 / 86400) * 86400 * 1000),
      count: 20,
    });
    await expect(flag(f.id)).rejects.toMatchObject({ code: "rate_limited" });
  });

  it("only active members can flag", async () => {
    const s = await makeUser(db, { status: "suspended" });
    await expect(flag(s.id)).rejects.toMatchObject({ code: "forbidden" });
  });

  it("upheld keeps the item hidden and stamps every flag", async () => {
    const users = await Promise.all([makeUser(db), makeUser(db), makeUser(db)]);
    for (const u of users) await flag(u.id);
    await resolveFlags(db, mod.id, { targetType: "entry", targetId: entryId, outcome: "upheld" });
    expect((await entry()).hiddenAt).not.toBeNull();
    const rows = await db.select().from(flags).where(eq(flags.targetId, entryId));
    expect(rows.every((r) => r.outcome === "upheld" && r.resolvedById === mod.id && r.resolvedAt)).toBe(true);
    await expect(resolveFlags(db, mod.id, { targetType: "entry", targetId: entryId, outcome: "upheld" })).rejects.toMatchObject({ code: "conflict" });
  });

  it("dismissed restores the item and notifies the author", async () => {
    for (const u of await Promise.all([makeUser(db), makeUser(db), makeUser(db)])) await flag(u.id);
    await resolveFlags(db, mod.id, { targetType: "entry", targetId: entryId, outcome: "dismissed" });
    expect((await entry()).hiddenAt).toBeNull();
    const acts = (await db.select().from(notifications).where(eq(notifications.userId, author.id))).map((n) => (n.data as { action: string }).action);
    expect(acts).toEqual(["hidden", "restored"]);
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "flag.dismiss"));
    expect(log).toHaveLength(1);
  });

  it("only staff resolve, and moderators cannot act on administrator content", async () => {
    const member = await makeUser(db);
    await flag(member.id);
    await expect(resolveFlags(db, member.id, { targetType: "entry", targetId: entryId, outcome: "upheld" })).rejects.toMatchObject({ code: "forbidden" });
    const fe = await makeEntry(db, founder.id);
    await flag(member.id, fe.id);
    await expect(resolveFlags(db, mod.id, { targetType: "entry", targetId: fe.id, outcome: "upheld" })).rejects.toMatchObject({ code: "forbidden" });
    await resolveFlags(db, founder.id, { targetType: "entry", targetId: fe.id, outcome: "upheld" });
    const [row] = await db.select().from(entries).where(eq(entries.id, fe.id));
    expect(row.hiddenAt).not.toBeNull();
  });

  it("manual hide and restore are audited", async () => {
    await setContentHidden(db, mod.id, { targetType: "entry", targetId: entryId, hidden: true });
    expect((await entry()).hiddenAt).not.toBeNull();
    expect((await setContentHidden(db, mod.id, { targetType: "entry", targetId: entryId, hidden: true })).changed).toBe(false);
    await setContentHidden(db, mod.id, { targetType: "entry", targetId: entryId, hidden: false });
    expect((await entry()).hiddenAt).toBeNull();
    const actions = (await db.select().from(auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["entry.hide", "entry.restore"]));
  });
});
