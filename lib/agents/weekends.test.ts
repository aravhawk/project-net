import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import { auditLog, blocks, buildWeekends, entries, notifications, reserveGrants, signals, spaces, usageLedger, users, weekendAwards, weekendEntries, weekendMembers, weekendRooms } from "@/lib/db/schema";

vi.mock("@/lib/identity/screening", () => ({ screenText: () => ({ severity: "clean", matches: [] }) }));

import { deleteAccountNow } from "@/lib/account/deletion";
import { buildAccountExport } from "@/lib/account/export";
import { createEntry } from "@/lib/entries/service";
import { setSignal } from "@/lib/entries/social";
import { makeUser } from "@/test/membership";
import { periodOf } from "./ledger";
import {
  createRoom,
  createWeekend,
  currentWeekend,
  deleteWeekend,
  joinWeekend,
  leaveWeekend,
  loadArchive,
  loadWeekend,
  settleDueWeekends,
  settleWeekend,
  submitEntry,
  withdrawEntry,
} from "./weekends";

let db: Db;
let spaceId: string;
let adminId: string;
const HOUR = 60 * 60 * 1000;

async function mkUser(handle: string, status: "active" | "suspended" = "active") {
  const [u] = await db.insert(users).values({ email: handle + "@example.com", handle, legalName: handle.toUpperCase(), status, role: "member" }).returning({ id: users.id });
  return { id: u.id, role: "member" as const };
}

/** A weekend that is building now: it started a day ago, building ends in a day, voting ends in three. */
async function building() {
  const now = Date.now();
  const [w] = await db
    .insert(buildWeekends)
    .values({ theme: "Tools for tides", brief: "Build something small that helps a person.", startsAt: new Date(now - 24 * HOUR), endsAt: new Date(now + 24 * HOUR), votingEndsAt: new Date(now + 72 * HOUR), createdBy: adminId })
    .returning();
  return w;
}

async function publish(user: { id: string; role: "member" }, title: string) {
  const { id } = await createEntry(db, user, { kind: "project", spaceId, title, summary: "A small thing.", projectStatus: "building", body: "" });
  return id;
}

const after = (w: { votingEndsAt: Date }) => new Date(w.votingEndsAt.getTime() + HOUR);

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

beforeEach(async () => {
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (res.rows as { tablename: string }[]).map((r) => '"' + r.tablename + '"').join(", ");
  await db.execute(sql.raw("truncate table " + names + " restart identity cascade"));
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  spaceId = s.id;
  adminId = (await mkUser("root")).id;
});

describe("createWeekend", () => {
  const times = (from: number) => ({ startsAt: new Date(from + 24 * HOUR), endsAt: new Date(from + 72 * HOUR), votingEndsAt: new Date(from + 120 * HOUR) });

  it("stores a weekend and refuses one that overlaps another", async () => {
    const now = new Date();
    const w = await createWeekend(db, adminId, { theme: "Maps", brief: "Build something with maps.", ...times(now.getTime()) }, now);
    expect((await currentWeekend(db, now))?.id).toBe(w.id);
    await expect(createWeekend(db, adminId, { theme: "More maps", brief: "Build something else with maps.", ...times(now.getTime() + 24 * HOUR) }, now)).rejects.toThrow(/overlaps/);
  });

  it("lets exactly one of two simultaneous requests for the same window through", async () => {
    const now = new Date();
    const make = (theme: string) => createWeekend(db, adminId, { theme, brief: "Build something with " + theme + ".", ...times(now.getTime()) }, now);
    const results = await Promise.allSettled([make("Maps"), make("Moons")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    expect(await db.select().from(buildWeekends)).toHaveLength(1);
  });

  it("rejects times in the wrong order and voting that lasts too long", async () => {
    const now = new Date();
    const t = times(now.getTime());
    await expect(createWeekend(db, adminId, { theme: "Maps", brief: "Build something with maps.", ...t, endsAt: t.startsAt }, now)).rejects.toThrow(/after it starts/);
    await expect(createWeekend(db, adminId, { theme: "Maps", brief: "Build something with maps.", ...t, votingEndsAt: new Date(t.endsAt.getTime() + 8 * 24 * HOUR) }, now)).rejects.toThrow(/at most 7 days/);
  });

  it("removes a weekend nobody joined and keeps one that has members", async () => {
    const now = new Date();
    const w = await createWeekend(db, adminId, { theme: "Maps", brief: "Build something with maps.", ...times(now.getTime()) }, now);
    const m = await mkUser("ada");
    await joinWeekend(db, m.id, w.id, null, now);
    await expect(deleteWeekend(db, adminId, w.id)).rejects.toThrow(/stays on record/);
    await leaveWeekend(db, m.id, w.id, now);
    await db.delete(weekendMembers);
    await deleteWeekend(db, adminId, w.id);
    expect(await db.select().from(buildWeekends)).toHaveLength(0);
  });
});

describe("joining", () => {
  it("gives a member one place and fills a room at four", async () => {
    const w = await building();
    const owner = await mkUser("owner");
    const { roomId } = await createRoom(db, owner.id, w.id, "Robotics team");
    await expect(joinWeekend(db, owner.id, w.id)).rejects.toThrow(/already in this weekend/);
    for (const h of ["b", "c", "d"]) await joinWeekend(db, (await mkUser(h)).id, w.id, roomId);
    const fifth = await mkUser("e");
    await expect(joinWeekend(db, fifth.id, w.id, roomId)).rejects.toThrow(/full/);
    await joinWeekend(db, fifth.id, w.id);
    const view = await loadWeekend(db, w.id, { id: owner.id, staff: false });
    expect(view?.rooms[0].members).toHaveLength(4);
    expect(view?.rooms[0].full).toBe(true);
    expect(view?.soloCount).toBe(1);
  });

  it("only lets active members take part and shuts the door when building ends", async () => {
    const w = await building();
    const off = await mkUser("off", "suspended");
    await expect(joinWeekend(db, off.id, w.id)).rejects.toThrow(/active members/);
    const late = await mkUser("late");
    await expect(joinWeekend(db, late.id, w.id, null, new Date(w.endsAt.getTime() + HOUR))).rejects.toThrow(/until building ends/);
  });

  it("removes an empty room and the entry when the last member leaves", async () => {
    const w = await building();
    const owner = await mkUser("owner");
    const { roomId } = await createRoom(db, owner.id, w.id, "Solo room");
    await submitEntry(db, owner.id, w.id, await publish(owner, "Tidal"));
    await leaveWeekend(db, owner.id, w.id);
    expect(await db.select().from(weekendRooms).where(eq(weekendRooms.id, roomId))).toHaveLength(0);
    expect(await db.select().from(weekendEntries)).toHaveLength(0);
  });
});

describe("weekend lock", () => {
  /** Records the SQL of every statement run through tx.execute in transactions the function opens. */
  async function withLockLog<T>(fn: () => Promise<T>): Promise<string[]> {
    const log: string[] = [];
    const original = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation(((cb: Parameters<Db["transaction"]>[0], cfg?: Parameters<Db["transaction"]>[1]) =>
      original(async (tx) => {
        const execute = tx.execute.bind(tx);
        tx.execute = ((q: SQLWrapper) => {
          log.push(JSON.stringify((q as SQL).queryChunks));
          return execute(q);
        }) as typeof tx.execute;
        return cb(tx);
      }, cfg)) as unknown as typeof db.transaction);
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return log;
  }

  it("is taken by leaving, entering and scheduling, as joining already does", async () => {
    const w = await building();
    const a = await mkUser("ada");
    await joinWeekend(db, a.id, w.id);
    const entryId = await publish(a, "Tidal");
    expect((await withLockLog(() => submitEntry(db, a.id, w.id, entryId))).some((q) => q.includes("pg_advisory_xact_lock"))).toBe(true);
    expect((await withLockLog(() => leaveWeekend(db, a.id, w.id))).some((q) => q.includes("pg_advisory_xact_lock"))).toBe(true);
    const now = new Date();
    const t = new Date(now.getTime() + 400 * HOUR);
    const log = await withLockLog(() => createWeekend(db, adminId, { theme: "Later", brief: "Build something later.", startsAt: t, endsAt: new Date(t.getTime() + 48 * HOUR), votingEndsAt: new Date(t.getTime() + 96 * HOUR) }, now));
    expect(log.some((q) => q.includes("pg_advisory_xact_lock"))).toBe(true);
  });
});

describe("entries", () => {
  it("accepts only the member's own projects made since building started, one per place", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const b = await mkUser("bob");
    await joinWeekend(db, a.id, w.id);
    await joinWeekend(db, b.id, w.id);
    const mine = await publish(a, "Tidal");
    const theirs = await publish(b, "Other");
    await expect(submitEntry(db, a.id, w.id, theirs)).rejects.toThrow(/your own/);
    await submitEntry(db, a.id, w.id, mine);
    await expect(submitEntry(db, b.id, w.id, mine)).rejects.toThrow(/your own/);
    const second = await publish(a, "Tidal two");
    await submitEntry(db, a.id, w.id, second);
    const rows = await db.select().from(weekendEntries);
    expect(rows.map((r) => r.entryId)).toEqual([second]);
    await withdrawEntry(db, a.id, w.id);
    expect(await db.select().from(weekendEntries)).toHaveLength(0);
  });

  it("needs a place in the weekend and an open building window", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const id = await publish(a, "Tidal");
    await expect(submitEntry(db, a.id, w.id, id)).rejects.toThrow(/Join the weekend first/);
    await joinWeekend(db, a.id, w.id);
    await expect(submitEntry(db, a.id, w.id, id, new Date(w.endsAt.getTime() + HOUR))).rejects.toThrow(/while building runs/);
  });

  it("lets a room enter one project for the whole team", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const b = await mkUser("bob");
    const { roomId } = await createRoom(db, a.id, w.id, "Team");
    await joinWeekend(db, b.id, w.id, roomId);
    await submitEntry(db, a.id, w.id, await publish(a, "First"));
    const swap = await publish(b, "Second");
    await submitEntry(db, b.id, w.id, swap);
    const rows = await db.select().from(weekendEntries);
    expect(rows).toHaveLength(1);
    expect(rows[0].entryId).toBe(swap);
    const view = await loadWeekend(db, w.id, { id: a.id, staff: false });
    expect(view?.mine?.entryId).toBe(swap);
    expect(view?.entries[0].team.map((m) => m.handle).sort()).toEqual(["ada", "bob"]);
  });
});

describe("voting and settling", () => {
  async function scenario() {
    const w = await building();
    const people = await Promise.all(["ada", "bob", "cy", "di"].map((h) => mkUser(h)));
    const voters = await Promise.all(["v1", "v2", "v3", "v4"].map((h) => mkUser(h)));
    const [ada, bob, cy, di] = people;
    await joinWeekend(db, ada.id, w.id);
    const { roomId } = await createRoom(db, bob.id, w.id, "Team bob");
    await joinWeekend(db, cy.id, w.id, roomId);
    await joinWeekend(db, di.id, w.id);
    const eAda = await publish(ada, "Ada app");
    const eBob = await publish(bob, "Bob app");
    const eDi = await publish(di, "Di app");
    await submitEntry(db, ada.id, w.id, eAda);
    await submitEntry(db, bob.id, w.id, eBob);
    await submitEntry(db, di.id, w.id, eDi);
    const sig = (entryId: string, userId: string) => db.insert(signals).values({ entryId, userId });
    await sig(eBob, voters[0].id);
    await sig(eBob, voters[1].id);
    await sig(eBob, cy.id);
    await sig(eAda, voters[0].id);
    await sig(eAda, voters[1].id);
    await sig(eAda, voters[2].id);
    await sig(eDi, voters[3].id);
    return { w, ada, bob, cy, di, eAda, eBob, eDi };
  }

  it("hides counts until voting closes and ignores a team's own Signals", async () => {
    const { w, eAda, eBob } = await scenario();
    const during = await loadWeekend(db, w.id, null, new Date(w.endsAt.getTime() + HOUR));
    expect(during?.phase).toBe("voting");
    expect(during?.entries.every((e) => e.signals === null)).toBe(true);
    const done = await loadWeekend(db, w.id, null, after(w));
    expect(done?.entries.map((e) => [e.entryId, e.signals, e.rank])).toEqual([
      [eAda, 3, 1],
      [eBob, 2, 2],
      [expect.any(String), 1, 3],
    ]);
  });

  it("pays the top three teams once, tells every member and records the awards", async () => {
    const { w, ada, bob, cy, di } = await scenario();
    expect(await settleWeekend(db, w.id, new Date(w.endsAt.getTime() + HOUR))).toBeNull();
    const when = after(w);
    expect(await settleWeekend(db, w.id, when)).toEqual({ awarded: 3 });
    expect(await settleWeekend(db, w.id, when)).toBeNull();
    const awards = await db.select().from(weekendAwards).orderBy(weekendAwards.rank);
    expect(awards.map((a) => [a.rank, a.signals, a.bonusPct])).toEqual([
      [1, 3, 0.5],
      [2, 2, 0.3],
      [3, 1, 0.2],
    ]);
    const ledger = await db.select().from(usageLedger).where(eq(usageLedger.period, periodOf(when)));
    const bonus = (id: string) => ledger.find((l) => l.userId === id)?.bonusPct;
    expect([bonus(ada.id), bonus(bob.id), bonus(cy.id), bonus(di.id)]).toEqual([0.5, 0.3, 0.3, 0.2]);
    const notes = await db.select().from(notifications).where(eq(notifications.type, "weekend_win"));
    expect(notes.map((n) => n.userId).sort()).toEqual([ada.id, bob.id, cy.id, di.id].sort());
    expect((await db.select().from(buildWeekends))[0].rewardedAt).not.toBeNull();
    expect((await db.select().from(auditLog)).some((a) => a.action === "weekend.settle")).toBe(true);
  });

  it("stops at the monthly cap", async () => {
    const { w, ada } = await scenario();
    const when = after(w);
    await db.insert(usageLedger).values({ userId: ada.id, period: periodOf(when), grantedPct: 2.25, bonusPct: 4.9 });
    await db.insert(reserveGrants).values({ period: periodOf(when), grantedPct: 4.9 });
    await settleWeekend(db, w.id, when);
    const awards = await db.select().from(weekendAwards).orderBy(weekendAwards.rank);
    expect(awards[0].bonusPct).toBeCloseTo(0.1, 5);
    expect(awards[0].bonusPct).toBeLessThanOrEqual(0.1);
    expect(awards.slice(1).map((a) => a.bonusPct)).toEqual([0, 0]);
  });

  it("gives nothing when no entry got a Signal from another member", async () => {
    const w = await building();
    const a = await mkUser("ada");
    await joinWeekend(db, a.id, w.id);
    const id = await publish(a, "Alone");
    await submitEntry(db, a.id, w.id, id);
    await db.insert(signals).values({ entryId: id, userId: a.id });
    expect(await settleDueWeekends(db, after(w))).toEqual({ settled: 1 });
    expect(await db.select().from(weekendAwards)).toHaveLength(0);
    expect(await settleDueWeekends(db, after(w))).toEqual({ settled: 0 });
    const archive = await loadArchive(db, null, 10, after(w));
    expect(archive[0].winners).toEqual([]);
  });

  it("lists winners with their team in the archive", async () => {
    const { w } = await scenario();
    await settleWeekend(db, w.id, after(w));
    const [past] = await loadArchive(db, null, 10, after(w));
    expect(past.winners.map((x) => x.rank)).toEqual([1, 2, 3]);
    expect(past.winners[1].team.map((m) => m.handle).sort()).toEqual(["bob", "cy"]);
  });
});

describe("the tally at the deadline", () => {
  async function voted() {
    const w = await building();
    const [ada, bob] = await Promise.all([mkUser("ada"), mkUser("bob")]);
    const v = await Promise.all(["v1", "v2", "v3"].map((h) => mkUser(h)));
    await joinWeekend(db, ada.id, w.id);
    await joinWeekend(db, bob.id, w.id);
    const eAda = await publish(ada, "Ada app");
    const eBob = await publish(bob, "Bob app");
    await submitEntry(db, ada.id, w.id, eAda);
    await submitEntry(db, bob.id, w.id, eBob);
    for (const u of [v[0], v[1], v[2]]) await setSignal(db, u.id, eAda, true);
    for (const u of [v[0], v[1]]) await setSignal(db, u.id, eBob, true);
    return { w, v, eAda, eBob };
  }

  it("keeps an on-time Signal that is withdrawn after voting ends but before settlement", async () => {
    const { w, v, eAda, eBob } = await voted();
    await setSignal(db, v[0].id, eAda, false, after(w));
    await setSignal(db, v[1].id, eAda, false, after(w));
    await setSignal(db, v[0].id, eBob, false, after(w));
    expect((await db.select().from(buildWeekends))[0].rewardedAt).not.toBeNull();
    expect((await db.select().from(weekendAwards).orderBy(weekendAwards.rank)).map((a) => [a.entryId, a.signals])).toEqual([
      [eAda, 3],
      [eBob, 2],
    ]);
    const view = await loadWeekend(db, w.id, null, after(w));
    expect(view?.entries.map((e) => [e.entryId, e.signals, e.rank])).toEqual([
      [eAda, 3, 1],
      [eBob, 2, 2],
    ]);
  });

  it("still lets a Signal be withdrawn while voting runs, and ignores one given after it ends", async () => {
    const { w, v, eAda, eBob } = await voted();
    await setSignal(db, v[0].id, eAda, false, new Date(w.votingEndsAt.getTime() - HOUR));
    expect((await db.select().from(buildWeekends))[0].rewardedAt).toBeNull();
    await db.insert(signals).values({ entryId: eBob, userId: v[2].id, createdAt: after(w) });
    await settleWeekend(db, w.id, after(w));
    expect((await db.select().from(weekendAwards).orderBy(weekendAwards.rank)).map((a) => [a.entryId, a.signals])).toEqual([
      [eAda, 2],
      [eBob, 2],
    ]);
  });

  it("settles a closed weekend before erasing a voter whose Signal counts in it", async () => {
    const now = Date.now();
    const [w] = await db
      .insert(buildWeekends)
      .values({ theme: "Past", brief: "Build something small and old.", startsAt: new Date(now - 100 * HOUR), endsAt: new Date(now - 60 * HOUR), votingEndsAt: new Date(now - 2 * HOUR), createdBy: adminId })
      .returning();
    const ada = await mkUser("ada");
    const voter = await mkUser("v1");
    const other = await mkUser("v2");
    const eAda = await publish(ada, "Ada app");
    await db.insert(weekendMembers).values({ weekendId: w.id, userId: ada.id });
    await db.insert(weekendEntries).values({ entryId: eAda, weekendId: w.id, userId: ada.id });
    for (const u of [voter, other]) await db.insert(signals).values({ entryId: eAda, userId: u.id, createdAt: new Date(now - 5 * HOUR) });
    const founder = await makeUser(db, { role: "founder" });
    await deleteAccountNow(db, founder.id, voter.id, { deleteObject: async () => {}, deleteIdentity: async () => {}, deleteApp: async () => {} });
    expect((await db.select().from(buildWeekends))[0].rewardedAt).not.toBeNull();
    expect((await db.select().from(weekendAwards)).map((a) => [a.entryId, a.signals])).toEqual([[eAda, 2]]);
  });
});

describe("eligibility", () => {
  async function ranked() {
    const w = await building();
    const names = ["ada", "bob", "cy"];
    const people = await Promise.all(names.map((h) => mkUser(h)));
    const voters = await Promise.all(["v1", "v2", "v3"].map((h) => mkUser(h)));
    const es: string[] = [];
    for (const u of people) {
      await joinWeekend(db, u.id, w.id);
      const e = await publish(u, u.id.slice(0, 4));
      await submitEntry(db, u.id, w.id, e);
      es.push(e);
    }
    const counts = [3, 2, 1];
    for (const [i, e] of es.entries()) for (const v of voters.slice(0, counts[i])) await db.insert(signals).values({ entryId: e, userId: v.id });
    return { w, people, es };
  }
  const awardsOf = async () => (await db.select().from(weekendAwards).orderBy(weekendAwards.rank)).map((a) => [a.rank, a.signals, a.bonusPct]);

  it("promotes the next team when a winner's project is hidden or deleted after entry", async () => {
    const { w, es } = await ranked();
    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, es[0]));
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, es[1]));
    await settleWeekend(db, w.id, after(w));
    expect(await awardsOf()).toEqual([[1, 1, 0.5]]);
    expect((await db.select().from(weekendAwards))[0].entryId).toBe(es[2]);
    const notes = await db.select().from(notifications).where(eq(notifications.type, "weekend_win"));
    expect(notes).toHaveLength(1);
  });

  it("skips projects of suspended authors and of members whose account is being deleted", async () => {
    const { w, people } = await ranked();
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, people[0].id));
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, people[1].id));
    await settleWeekend(db, w.id, after(w));
    expect(await awardsOf()).toEqual([[1, 1, 0.5]]);
  });

  it("does not let one viewer's block change who wins", async () => {
    const { w, people } = await ranked();
    await db.insert(blocks).values({ userId: people[2].id, blockedId: people[0].id });
    await settleWeekend(db, w.id, after(w));
    expect(await awardsOf()).toEqual([
      [1, 3, 0.5],
      [2, 2, 0.3],
      [3, 1, 0.2],
    ]);
  });
});

describe("visibility in the weekend page", () => {
  it("leaves out entries of blocked, blocking, suspended and deleting authors, and hidden or deleted ones", async () => {
    const w = await building();
    const [ada, bob, cy, di, ed, fay, viewer] = await Promise.all(["ada", "bob", "cy", "di", "ed", "fay", "viewer"].map((h) => mkUser(h)));
    const ids: Record<string, string> = {};
    for (const u of [ada, bob, cy, di, ed, fay]) {
      await joinWeekend(db, u.id, w.id);
      ids[u.id] = await publish(u, "Project " + u.id.slice(0, 4));
      await submitEntry(db, u.id, w.id, ids[u.id]);
    }
    await db.insert(blocks).values([
      { userId: viewer.id, blockedId: ada.id },
      { userId: bob.id, blockedId: viewer.id },
    ]);
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, cy.id));
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, di.id));
    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, ids[ed.id]));
    const seen = async (v: { id: string; staff: boolean } | null) => (await loadWeekend(db, w.id, v))?.entries.map((e) => e.entryId).sort();
    expect(await seen({ id: viewer.id, staff: false })).toEqual([ids[fay.id]]);
    expect(await seen(null)).toEqual([ids[ada.id], ids[bob.id], ids[fay.id]].sort());
    expect(await seen({ id: ed.id, staff: false })).toEqual([ids[ada.id], ids[bob.id], ids[ed.id], ids[fay.id]].sort());
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, ids[fay.id]));
    expect(await seen({ id: ed.id, staff: true })).toEqual([ids[ada.id], ids[bob.id], ids[ed.id]].sort());
  });

  it("drops hidden, deleted and blocked winners from the archive", async () => {
    const w = await building();
    const people = await Promise.all(["ada", "bob", "cy"].map((h) => mkUser(h)));
    const voters = await Promise.all(["v1", "v2", "v3"].map((h) => mkUser(h)));
    const viewer = await mkUser("viewer");
    const es: string[] = [];
    for (const [i, u] of people.entries()) {
      await joinWeekend(db, u.id, w.id);
      const e = await publish(u, "Winner " + i);
      await submitEntry(db, u.id, w.id, e);
      es.push(e);
      for (const v of voters.slice(0, 3 - i)) await db.insert(signals).values({ entryId: e, userId: v.id });
    }
    await settleWeekend(db, w.id, after(w));
    await db.update(entries).set({ hiddenAt: new Date() }).where(eq(entries.id, es[0]));
    await db.update(entries).set({ deletedAt: new Date() }).where(eq(entries.id, es[1]));
    const titles = async (v: { id: string; staff: boolean } | null) => (await loadArchive(db, v, 10, after(w)))[0].winners.map((x) => x.title);
    expect(await titles({ id: viewer.id, staff: false })).toEqual(["Winner 2"]);
    expect(await titles({ id: viewer.id, staff: true })).toEqual(["Winner 0", "Winner 2"]);
    await db.insert(blocks).values({ userId: viewer.id, blockedId: people[2].id });
    expect(await titles({ id: viewer.id, staff: false })).toEqual([]);
  });
});

describe("the monthly reserve", () => {
  it("does not hand out spent reserve again when a winner's account is erased", async () => {
    const w = await building();
    const [ada, bob] = await Promise.all([mkUser("ada"), mkUser("bob")]);
    const voter = await mkUser("v1");
    const when = after(w);
    await db.insert(usageLedger).values({ userId: voter.id, period: periodOf(when), grantedPct: 2.25, bonusPct: 4.5 });
    await db.insert(reserveGrants).values({ period: periodOf(when), grantedPct: 4.5 });
    await joinWeekend(db, ada.id, w.id);
    const eAda = await publish(ada, "Ada app");
    await submitEntry(db, ada.id, w.id, eAda);
    await db.insert(signals).values({ entryId: eAda, userId: voter.id });
    await settleWeekend(db, w.id, when);
    expect((await db.select().from(weekendAwards))[0].bonusPct).toBe(0.5);

    const founder = await makeUser(db, { role: "founder" });
    await deleteAccountNow(db, founder.id, ada.id, { deleteObject: async () => {}, deleteIdentity: async () => {}, deleteApp: async () => {} });
    expect(await db.select().from(weekendAwards)).toHaveLength(0);

    const [w2] = await db
      .insert(buildWeekends)
      .values({ theme: "Second", brief: "Build something second.", startsAt: new Date(Date.now() - 24 * HOUR), endsAt: new Date(Date.now() + 24 * HOUR), votingEndsAt: w.votingEndsAt, createdBy: adminId })
      .returning();
    await joinWeekend(db, bob.id, w2.id);
    const eBob = await publish(bob, "Bob app");
    await submitEntry(db, bob.id, w2.id, eBob);
    await db.insert(signals).values({ entryId: eBob, userId: voter.id });
    await settleWeekend(db, w2.id, when);
    expect((await db.select().from(weekendAwards).where(eq(weekendAwards.weekendId, w2.id)))[0].bonusPct).toBe(0);
    expect((await db.select().from(reserveGrants))[0].grantedPct).toBeCloseTo(5, 6);
  });
});

describe("erasing a leading author", () => {
  it.each([false, true])("settles the same whether or not they gave their own project a Signal (%s)", async (selfSignal) => {
    const now = Date.now();
    const [w] = await db
      .insert(buildWeekends)
      .values({ theme: "Past", brief: "Build something small and old.", startsAt: new Date(now - 100 * HOUR), endsAt: new Date(now - 60 * HOUR), votingEndsAt: new Date(now - 2 * HOUR), createdBy: adminId })
      .returning();
    const people = await Promise.all(["ada", "bob", "cy", "di"].map((h) => mkUser(h)));
    const voters = await Promise.all(["v1", "v2", "v3", "v4"].map((h) => mkUser(h)));
    for (const [i, u] of people.entries()) {
      const e = await publish(u, "Project " + i);
      await db.insert(weekendMembers).values({ weekendId: w.id, userId: u.id });
      await db.insert(weekendEntries).values({ entryId: e, weekendId: w.id, userId: u.id });
      for (const v of voters.slice(0, 4 - i)) await db.insert(signals).values({ entryId: e, userId: v.id, createdAt: new Date(now - 5 * HOUR) });
      if (i === 0 && selfSignal) await db.insert(signals).values({ entryId: e, userId: u.id, createdAt: new Date(now - 5 * HOUR) });
    }
    const founder = await makeUser(db, { role: "founder" });
    await deleteAccountNow(db, founder.id, people[0].id, { deleteObject: async () => {}, deleteIdentity: async () => {}, deleteApp: async () => {} });
    await settleDueWeekends(db, new Date());
    expect((await db.select().from(weekendAwards).orderBy(weekendAwards.rank)).map((a) => [a.rank, a.signals, a.bonusPct])).toEqual([
      [1, 3, 0.5],
      [2, 2, 0.3],
      [3, 1, 0.2],
    ]);
    expect((await db.select().from(reserveGrants))[0].grantedPct).toBeCloseTo(1, 6);
  });
});

describe("serialized writes", () => {
  /** Runs `before` inside the first transaction a call opens, ahead of its callback: the moment another request could slip in. */
  async function beforeTransaction<T>(before: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => Promise<void>, fn: () => Promise<T>): Promise<T> {
    const original = db.transaction.bind(db);
    let fired = false;
    const spy = vi.spyOn(db, "transaction").mockImplementation(((cb: Parameters<Db["transaction"]>[0], cfg?: Parameters<Db["transaction"]>[1]) => {
      if (fired) return original(cb, cfg);
      fired = true;
      return original(async (tx) => {
        await before(tx);
        return cb(tx);
      }, cfg);
    }) as unknown as typeof db.transaction);
    try {
      return await fn();
    } finally {
      spy.mockRestore();
    }
  }

  async function lockLog<T>(fn: () => Promise<T>): Promise<string[]> {
    const log: string[] = [];
    const original = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation(((cb: Parameters<Db["transaction"]>[0], cfg?: Parameters<Db["transaction"]>[1]) =>
      original(async (tx) => {
        const execute = tx.execute.bind(tx);
        tx.execute = ((q: SQLWrapper) => {
          log.push(JSON.stringify((q as SQL).queryChunks));
          return execute(q);
        }) as typeof tx.execute;
        return cb(tx);
      }, cfg)) as unknown as typeof db.transaction);
    try {
      await fn();
    } finally {
      spy.mockRestore();
    }
    return log.filter((q) => q.includes("pg_advisory_xact_lock"));
  }

  it("refuses a join or a room from a member erased while the request waited", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const b = await mkUser("bob");
    const erase = (id: string) => async (tx: Parameters<Parameters<typeof beforeTransaction>[0]>[0]) => void (await tx.update(users).set({ status: "deleted" }).where(eq(users.id, id)));
    await expect(beforeTransaction(erase(a.id), () => createRoom(db, a.id, w.id, "Ghost room"))).rejects.toThrow(/active members/);
    await expect(beforeTransaction(erase(b.id), () => joinWeekend(db, b.id, w.id))).rejects.toThrow(/active members/);
    expect(await db.select().from(weekendRooms)).toHaveLength(0);
    expect(await db.select().from(weekendMembers)).toHaveLength(0);
  });

  it("checks for members while removing a weekend, so a join that lands first keeps it", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const join = async (tx: Parameters<Parameters<typeof beforeTransaction>[0]>[0]) => void (await tx.insert(weekendMembers).values({ weekendId: w.id, userId: a.id }));
    await expect(beforeTransaction(join, () => deleteWeekend(db, adminId, w.id))).rejects.toThrow(/stays on record/);
    expect(await db.select().from(buildWeekends)).toHaveLength(1);
  });

  it("locks the weekend for withdrawing an entry and for settling it", async () => {
    const w = await building();
    const a = await mkUser("ada");
    await joinWeekend(db, a.id, w.id);
    expect((await lockLog(() => withdrawEntry(db, a.id, w.id))).length).toBeGreaterThan(0);
    const log = await lockLog(() => settleWeekend(db, w.id, after(w)));
    expect(log[0]).toContain(w.id);
  });

  it("locks every weekend an erased member has a place, an entry or a Signal in", async () => {
    const w = await building();
    const [ada, voter] = [await mkUser("ada"), await mkUser("v1")];
    await joinWeekend(db, ada.id, w.id);
    const e = await publish(ada, "Ada app");
    await submitEntry(db, ada.id, w.id, e);
    await db.insert(signals).values({ entryId: e, userId: voter.id });
    const founder = await makeUser(db, { role: "founder" });
    const deps = { deleteObject: async () => {}, deleteIdentity: async () => {}, deleteApp: async () => {} };
    expect((await lockLog(() => deleteAccountNow(db, founder.id, voter.id, deps))).some((q) => q.includes(w.id))).toBe(true);
  });

  it("judges the deadline by the clock after the lock, not before it", async () => {
    const w = await building();
    const a = await mkUser("ada");
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(w.endsAt.getTime() - 1000));
      const original = db.transaction.bind(db);
      const spy = vi.spyOn(db, "transaction").mockImplementation(((cb: Parameters<Db["transaction"]>[0], cfg?: Parameters<Db["transaction"]>[1]) =>
        original(async (tx) => {
          const execute = tx.execute.bind(tx);
          tx.execute = (async (q: SQLWrapper) => {
            const res = await execute(q);
            vi.setSystemTime(new Date(w.endsAt.getTime() + 1000));
            return res;
          }) as typeof tx.execute;
          return cb(tx);
        }, cfg)) as unknown as typeof db.transaction);
      try {
        await expect(joinWeekend(db, a.id, w.id)).rejects.toThrow(/until building ends/);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
    }
    expect(await db.select().from(weekendMembers)).toHaveLength(0);
  });
});

describe("rosters and the reward month", () => {
  it("hides members who are deleting, blocked or suspended from rooms and credits, but still counts their places", async () => {
    const w = await building();
    const [ada, bob, cy, di, viewer] = await Promise.all(["ada", "bob", "cy", "di", "viewer"].map((h) => mkUser(h)));
    const { roomId } = await createRoom(db, ada.id, w.id, "Full room");
    for (const u of [bob, cy, di]) await joinWeekend(db, u.id, w.id, roomId);
    const e = await publish(ada, "Room app");
    await submitEntry(db, ada.id, w.id, e);
    await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, bob.id));
    await db.update(users).set({ status: "suspended" }).where(eq(users.id, cy.id));
    await db.insert(blocks).values({ userId: viewer.id, blockedId: di.id });
    const view = await loadWeekend(db, w.id, { id: viewer.id, staff: false });
    expect(view?.rooms[0].members.map((m) => m.handle)).toEqual(["ada"]);
    expect(view?.rooms[0].full).toBe(true);
    expect(view?.entries[0].team.map((m) => m.handle)).toEqual(["ada"]);
    for (const v of [await mkUser("v1")]) await db.insert(signals).values({ entryId: e, userId: v.id });
    await settleWeekend(db, w.id, after(w));
    const [past] = await loadArchive(db, { id: viewer.id, staff: false }, 10, after(w));
    expect(past.winners[0].team.map((m) => m.handle)).toEqual(["ada"]);
  });

  it("pays from the month voting closed in when the job runs after the month changes", async () => {
    const [w] = await db
      .insert(buildWeekends)
      .values({ theme: "Edge", brief: "Build something at the edge.", startsAt: new Date("2026-11-27T12:00:00Z"), endsAt: new Date("2026-11-29T12:00:00Z"), votingEndsAt: new Date("2026-11-30T23:59:00Z"), createdBy: adminId })
      .returning();
    const ada = await mkUser("ada");
    const voter = await mkUser("v1");
    const e = await publish(ada, "Edge app");
    await db.insert(weekendMembers).values({ weekendId: w.id, userId: ada.id });
    await db.insert(weekendEntries).values({ entryId: e, weekendId: w.id, userId: ada.id });
    await db.insert(signals).values({ entryId: e, userId: voter.id, createdAt: new Date("2026-11-30T20:00:00Z") });
    await db.insert(reserveGrants).values({ period: "2026-11", grantedPct: 5 });
    await settleWeekend(db, w.id, new Date("2026-12-01T00:05:00Z"));
    expect((await db.select().from(weekendAwards))[0].bonusPct).toBe(0);
    expect((await db.select().from(reserveGrants).where(eq(reserveGrants.period, "2026-12"))).length).toBe(0);
  });
});

describe("account export of weekends", () => {
  it("includes a room name the member wrote after they left it, and the weekends an administrator scheduled", async () => {
    const w = await building();
    const a = await mkUser("ada");
    const b = await mkUser("bob");
    const { roomId } = await createRoom(db, a.id, w.id, "Tide watchers");
    await joinWeekend(db, b.id, w.id, roomId);
    await leaveWeekend(db, a.id, w.id);
    const mine = await buildAccountExport(db, a.id);
    expect(mine.builderAgents.buildWeekends.joined).toEqual([]);
    expect(mine.builderAgents.buildWeekends.roomsCreated).toMatchObject([{ id: roomId, weekendId: w.id, name: "Tide watchers" }]);
    const admin = await buildAccountExport(db, adminId);
    expect(admin.builderAgents.buildWeekends.weekendsScheduled).toMatchObject([{ id: w.id, theme: "Tools for tides", brief: "Build something small that helps a person." }]);
  });
});
