import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";
import { blocks, entries, notificationPrefs, notifications, spaces, users, verifications } from "@/lib/db/schema";
import { loadMemberRefs } from "@/lib/members/refs";
import { listNotifications, markAllRead, markRead, unreadCount } from "./queries";
import { composeDigest, runDigest } from "./digest";
import { setSignal } from "@/lib/entries/social";
import { describeNotification, notificationHref, plainSentence } from "./text";

let db: Db;
let n = 0;
beforeAll(async () => {
  db = await createTestDb();
});
async function user(name: string, status: "active" | "banned" = "active") {
  n += 1;
  const [u] = await db.insert(users).values({ email: `n${n}@example.org`, handle: `nuser${n}`, legalName: name, status }).returning();
  return u;
}
async function entryBy(authorId: string, title: string, over: Partial<typeof entries.$inferInsert> = {}) {
  const [s] = await db.insert(spaces).values({ slug: `ns${n++}`, name: "S" }).returning();
  const [e] = await db.insert(entries).values({ kind: "project", authorId, spaceId: s.id, title, bodyMd: "", ...over }).returning();
  return e;
}

describe("text", () => {
  it("builds sentences and links without dashes", () => {
    const parts = describeNotification({ type: "comment", actorName: "Amara Okafor", entryTitle: "Low-cost spectrometer", data: {} });
    expect(plainSentence(parts)).toBe("Amara Okafor commented on Low-cost spectrometer");
    expect(plainSentence(describeNotification({ type: "follow", actorName: "Ada Li", entryTitle: null }))).toBe("Ada Li started following you");
    for (const t of ["comment", "reply", "mention", "signal", "follow", "invitee_joined", "project_update", "answer_accepted", "collaborator_added", "moderation"] as const) {
      expect(plainSentence(describeNotification({ type: t, actorName: "A B", entryTitle: "T" }))).not.toMatch(/[–—]/);
    }
    expect(notificationHref({ type: "follow", entryId: null, actorHandle: "ada" })).toBe("/u/ada");
    expect(notificationHref({ type: "comment", entryId: "e1", actorHandle: "ada" })).toBe("/e/e1#discussion");
    expect(notificationHref({ type: "reply", entryId: "e1", actorHandle: "ada", commentId: "c9" })).toBe("/e/e1#c-c9");
    expect(notificationHref({ type: "signal", entryId: "e1", actorHandle: "ada" })).toBe("/e/e1");
  });
});

describe("queries", () => {
  it("lists newest first with actor and title, counts unread, marks read, and respects mutes and blocks", async () => {
    const me = await user("Me Member");
    const actor = await user("Amara Okafor");
    const blockedActor = await user("Blake Blocked");
    const e = await entryBy(me.id, "Low-cost spectrometer");
    const gone = await entryBy(me.id, "Deleted thing", { deletedAt: new Date() });
    await db.insert(blocks).values({ userId: me.id, blockedId: blockedActor.id });
    await db.insert(notifications).values([
      { userId: me.id, type: "comment", actorId: actor.id, entryId: e.id, createdAt: new Date(Date.now() - 1000) },
      { userId: me.id, type: "signal", actorId: actor.id, entryId: e.id, createdAt: new Date(Date.now() - 5000) },
      { userId: me.id, type: "signal", actorId: blockedActor.id, entryId: e.id },
      { userId: me.id, type: "mention", actorId: actor.id, entryId: gone.id, createdAt: new Date(Date.now() - 9000) },
      { userId: me.id, type: "follow", actorId: actor.id, createdAt: new Date(Date.now() - 20000) },
    ]);
    expect(await unreadCount(db, me.id)).toBe(4);

    const page = await listNotifications(db, me.id);
    expect(page.items.map((i) => i.type)).toEqual(["comment", "signal", "mention", "follow"]);
    expect(plainSentence(page.items[0].parts)).toBe("Amara Okafor commented on Low-cost spectrometer");
    expect(page.items[0].href).toBe(`/e/${e.id}#discussion`);
    expect(page.items[2].href).toBeNull(); // entry deleted
    expect(page.items[3].href).toBe(`/u/${actor.handle}`);

    await markRead(db, me.id, [page.items[0].id]);
    expect(await unreadCount(db, me.id)).toBe(3);

    await db.insert(notificationPrefs).values({ userId: me.id, muted: ["signal"] });
    expect(await unreadCount(db, me.id)).toBe(2);
    expect((await listNotifications(db, me.id)).items.map((i) => i.type)).toEqual(["comment", "mention", "follow"]);

    await markAllRead(db, me.id);
    expect(await unreadCount(db, me.id)).toBe(0);
  });

  it("does not let one member mark another's notifications read", async () => {
    const a = await user("Owner A");
    const b = await user("Other B");
    const [row] = await db.insert(notifications).values({ userId: a.id, type: "follow", actorId: b.id }).returning();
    await markRead(db, b.id, [row.id]);
    expect(await unreadCount(db, a.id)).toBe(1);
  });

  it("applies one member's mutes only to that member", async () => {
    const muter = await user("Mute Mel");
    const other = await user("Other Olive");
    const actor = await user("Actor Alex");
    await db.insert(notificationPrefs).values({ userId: muter.id, muted: ["signal"] });
    await db.insert(notifications).values([
      { userId: muter.id, type: "signal", actorId: actor.id },
      { userId: other.id, type: "signal", actorId: actor.id },
    ]);
    expect(await unreadCount(db, muter.id)).toBe(0);
    expect(await unreadCount(db, other.id)).toBe(1);
  });

  it("paginates with a cursor", async () => {
    const me = await user("Pager Person");
    const other = await user("Someone Else");
    for (let i = 0; i < 5; i++) {
      await db.insert(notifications).values({ userId: me.id, type: "follow", actorId: other.id, createdAt: new Date(Date.now() - i * 1000) });
    }
    const first = await listNotifications(db, me.id, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toBeTruthy();
    const second = await listNotifications(db, me.id, { limit: 2, cursor: first.nextCursor });
    const third = await listNotifications(db, me.id, { limit: 2, cursor: second.nextCursor });
    const ids = [...first.items, ...second.items, ...third.items].map((i) => i.id);
    expect(new Set(ids).size).toBe(5);
    expect(third.nextCursor).toBeNull();
  });
});

describe("digest", () => {
  it("composes plain text with links, a count, and no dashes", () => {
    const mail = composeDigest({
      name: "Amara Okafor",
      lines: [{ sentence: "Ada Li commented on <Kiln>", url: "/e/1#discussion" }],
      total: 3,
      frequency: "daily",
      baseUrl: "https://pn.test/",
    });
    expect(mail.subject).toBe("3 notifications waiting on The Project Network");
    expect(mail.text).toContain("Hello Amara,");
    expect(mail.text).toContain("https://pn.test/e/1#discussion");
    expect(mail.text).toContain("And 2 more.");
    expect(mail.html).toContain("&lt;Kiln&gt;");
    expect(mail.text + mail.html).not.toMatch(/[–—]/);
  });

  it("sends one digest per member per prefs and marks emailed_at, retrying failures", async () => {
    db = await createTestDb(); // isolate from rows created by other tests
    const daily = await user("Daily Dee");
    const off = await user("Off Olly");
    const weekly = await user("Weekly Wes");
    const read = await user("Read Rae");
    const banned = await user("Banned Bo", "banned");
    const actor = await user("Actor Al");
    await db.insert(notificationPrefs).values([
      { userId: off.id, emailDigest: "off" },
      { userId: weekly.id, emailDigest: "weekly" },
    ]);
    const e = await entryBy(daily.id, "Kiln controller");
    for (const u of [daily, off, weekly, read, banned]) {
      await db.insert(notifications).values({ userId: u.id, type: "comment", actorId: actor.id, entryId: e.id });
      await db.insert(notifications).values({ userId: u.id, type: "follow", actorId: actor.id });
    }
    await db.update(notifications).set({ readAt: new Date() }).where(eq(notifications.userId, read.id));

    const sent: { to: string; text: string; idempotencyKey?: string }[] = [];
    const send = vi.fn(async (m: { to: string; subject: string; text: string; html: string; idempotencyKey?: string }) => {
      sent.push(m);
    });
    const tuesday = new Date("2026-11-03T14:00:00Z");
    const res = await runDigest(db, send, tuesday);
    expect(res.sent).toBe(1);
    expect(sent.map((m) => m.to)).toEqual([daily.email]);
    expect(sent[0].text).toContain("Actor Al commented on Kiln controller");
    const [row] = await db.select().from(notifications).where(eq(notifications.userId, daily.id)).limit(1);
    expect(row.emailedAt).not.toBeNull();

    // second run the same day sends nothing
    expect((await runDigest(db, send, tuesday)).sent).toBe(0);

    // Monday: weekly member gets theirs
    const monday = new Date("2026-11-09T14:00:00Z");
    const res2 = await runDigest(db, send, monday);
    expect(res2.sent).toBe(1);
    expect(sent[1].to).toBe(weekly.email);

    // failures leave emailed_at null so the next run retries
    const later = await user("Retry Rita");
    await db.insert(notifications).values({ userId: later.id, type: "follow", actorId: actor.id });
    const failing = vi.fn<Parameters<typeof runDigest>[1]>(async () => {
      throw new Error("smtp down");
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res3 = await runDigest(db, failing, monday);
    errSpy.mockRestore();
    expect(res3.failed).toBe(1);
    const [pending] = await db.select().from(notifications).where(eq(notifications.userId, later.id));
    expect(pending.emailedAt).toBeNull();

    // the retry is the same digest, so it carries the same key and the provider delivers it once
    const failedKey = failing.mock.calls[0][0].idempotencyKey;
    expect(failedKey).toMatch(new RegExp(`^digest:${later.id}:[0-9a-f]{32}$`));
    const retried: (string | undefined)[] = [];
    await runDigest(db, async (m) => void retried.push(m.idempotencyKey), monday);
    expect(retried).toEqual([failedKey]);

    // a member with other notifications gets another digest, under another key
    expect(sent[0].idempotencyKey).toMatch(new RegExp(`^digest:${daily.id}:[0-9a-f]{32}$`));
    expect(sent[0].idempotencyKey).not.toBe(sent[1].idempotencyKey);
  });
});

describe("digest recipients (#37, #38)", () => {
  const monday = new Date("2026-11-09T14:00:00Z");
  const tuesday = new Date("2026-11-03T14:00:00Z");
  const mailer = () => {
    const sent: string[] = [];
    return { sent, send: vi.fn(async (m: { to: string }) => void sent.push(m.to)) as unknown as Parameters<typeof runDigest>[1] };
  };
  const pendingFor = async (ids: string[]) => {
    for (let i = 0; i < ids.length; i += 200) await db.insert(notifications).values(ids.slice(i, i + 200).map((userId) => ({ userId, type: "follow" as const })));
  };
  const members = async (count: number, prefs?: "weekly" | "off") => {
    const rows = await db
      .insert(users)
      .values(Array.from({ length: count }, () => ({ email: `d${++n}@example.org`, handle: `duser${n}`, legalName: "Digest Member", status: "active" as const })))
      .returning();
    if (prefs) await db.insert(notificationPrefs).values(rows.map((u) => ({ userId: u.id, emailDigest: prefs })));
    await pendingFor(rows.map((u) => u.id));
    return rows;
  };

  it("does not let opt-outs and weekly subscribers on another day fill the batch before an eligible member (#37)", async () => {
    db = await createTestDb();
    await members(120, "off");
    await members(120, "weekly");
    const [daily] = await members(1);
    const { sent, send } = mailer();
    const res = await runDigest(db, send, tuesday);
    expect(sent).toEqual([daily.email]);
    expect(res).toMatchObject({ considered: 1, sent: 1 });
  });

  it("sends past the first page of eligible members in one run, and a failing member does not stop the rest (#37)", async () => {
    db = await createTestDb();
    const rows = await members(230);
    const failing = rows[0].email;
    const sent: string[] = [];
    const send = vi.fn(async (m: { to: string }) => {
      if (m.to === failing) throw new Error("smtp down");
      sent.push(m.to);
    }) as unknown as Parameters<typeof runDigest>[1];
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await runDigest(db, send, monday);
    errSpy.mockRestore();
    expect(res).toMatchObject({ sent: 229, failed: 1 });
    expect(new Set(sent).size).toBe(229);
  });

  it("sends nothing to a member whose account deletion is pending (#38)", async () => {
    db = await createTestDb();
    const [leaving, staying] = await members(2);
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, leaving.id));
    const { sent, send } = mailer();
    await runDigest(db, send, tuesday);
    expect(sent).toEqual([staying.email]);
    expect((await db.select().from(notifications).where(eq(notifications.userId, leaving.id)))[0].emailedAt).toBeNull();
  });
});

describe("a project update's parent project title (#35)", () => {
  it("is replaced by a generic name in the list and the digest when the recipient may not see the project", async () => {
    db = await createTestDb();
    const recipient = await user("Watcher Wren");
    const author = await user("Project Pat");
    const project = await entryBy(author.id, "Secret kiln plans");
    const update = await entryBy(author.id, "", { kind: "update", parentId: project.id, title: null });
    await db.insert(notifications).values({ userId: recipient.id, type: "project_update", actorId: author.id, entryId: update.id });
    const sentence = async () => plainSentence((await listNotifications(db, recipient.id)).items[0].parts);
    expect(await sentence()).toBe("Project Pat posted an update to Secret kiln plans");

    const texts: string[] = [];
    const digest = async () => {
      await db.update(notifications).set({ emailedAt: null });
      await runDigest(db, (async (m: { text: string }) => void texts.push(m.text)) as unknown as Parameters<typeof runDigest>[1], new Date());
      return texts.at(-1) ?? "";
    };
    expect(await digest()).toContain("Secret kiln plans");

    for (const change of [{ hiddenAt: new Date() }, { deletedAt: new Date() }]) {
      await db.update(entries).set({ hiddenAt: null, deletedAt: null }).where(eq(entries.id, project.id));
      await db.update(entries).set(change).where(eq(entries.id, project.id));
      expect(await sentence()).toBe("Project Pat posted an update to a project you watch");
      expect(await digest()).not.toContain("Secret kiln plans");
    }
    await db.update(entries).set({ hiddenAt: null, deletedAt: null }).where(eq(entries.id, project.id));
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, author.id));
    expect(await sentence()).not.toContain("Secret kiln plans");
  });
});

describe("notification actors", () => {
  it("joins the actor's display ref, and an actor with no row reads as a former member", async () => {
    const me = await user("Me Again");
    const actor = await user("Vera Verified");
    await db.insert(verifications).values({ userId: actor.id, provider: "github", externalId: `n${actor.id}` });
    await db.insert(notifications).values([
      { userId: me.id, type: "follow", actorId: actor.id, createdAt: new Date(Date.now() - 1000) },
      { userId: me.id, type: "follow", actorId: crypto.randomUUID(), createdAt: new Date(Date.now() - 2000) },
      { userId: me.id, type: "moderation", createdAt: new Date(Date.now() - 3000) },
    ]);
    const { items } = await listNotifications(db, me.id);
    expect(items[0].actor).toEqual((await loadMemberRefs(db, [actor.id])).get(actor.id));
    expect(items[0].actor?.verified).toBe(true);
    expect(items[1].actor).toBeNull();
    expect(plainSentence(items[1].parts)).toMatch(/^A former member/);
    expect(items[1].href).toBe("/invites");
    expect(items[2].actor).toBeNull();
  });
});

describe("signals", () => {
  it("keeps one notification per member however often they toggle a signal", async () => {
    const author = await user("Author Member");
    const a = await user("Signal A");
    const b = await user("Signal B");
    const e = await entryBy(author.id, "Toggled entry");
    for (const who of [a, b]) {
      await setSignal(db, who.id, e.id, true);
      await setSignal(db, who.id, e.id, false);
      await setSignal(db, who.id, e.id, true);
    }
    await setSignal(db, b.id, e.id, false);
    const rows = await db.select().from(notifications).where(eq(notifications.userId, author.id));
    expect(rows.map((r) => r.actorId)).toEqual([a.id]);
  });
});
