import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import { auditLog, buildWeekends, notifications, signals, spaces, usageLedger, users, weekendAwards, weekendEntries, weekendMembers, weekendRooms } from "@/lib/db/schema";

vi.mock("@/lib/identity/screening", () => ({ screenText: () => ({ severity: "clean", matches: [] }) }));

import { createEntry } from "@/lib/entries/service";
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
    const view = await loadWeekend(db, w.id, owner.id);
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
    const view = await loadWeekend(db, w.id, a.id);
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
    const archive = await loadArchive(db, 10, after(w));
    expect(archive[0].winners).toEqual([]);
  });

  it("lists winners with their team in the archive", async () => {
    const { w } = await scenario();
    await settleWeekend(db, w.id, after(w));
    const [past] = await loadArchive(db, 10, after(w));
    expect(past.winners.map((x) => x.rank)).toEqual([1, 2, 3]);
    expect(past.winners[1].team.map((m) => m.handle).sort()).toEqual(["bob", "cy"]);
  });
});
