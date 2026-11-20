import "server-only";
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, notInArray, sql } from "drizzle-orm";
import type { Db, DbOrTx, Tx } from "@/lib/db";
import { buildWeekends, entries, reserveGrants, signals, usageLedger, users, verifications, weekendAwards, weekendEntries, weekendMembers, weekendRooms, type BuildWeekend } from "@/lib/db/schema";
import { visibleEntries, visibleMembers, type FeedViewer } from "@/lib/feed/queries";
import { audit } from "@/lib/audit";
import { UserError } from "@/lib/errors";
import { notify } from "@/lib/notify";
import { ensureLedger, periodOf } from "./ledger";
import {
  BRIEF_MAX_CHARS,
  MAX_VOTING_DAYS,
  ROOM_MAX_MEMBERS,
  ROOM_NAME_MAX_CHARS,
  ROOM_NAME_MIN_CHARS,
  THEME_MAX_CHARS,
  THEME_MIN_CHARS,
  allocateBonuses,
  phaseOf,
  rankEntries,
  type WeekendPhase,
} from "./weekend-rules";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Who a weekend is judged as: nobody, so no block or private hiding bends the global result. */
const NO_VIEWER: FeedViewer = { id: "00000000-0000-0000-0000-000000000000", staff: false };
const VERIFIED = sql<boolean>`exists (select 1 from ${verifications} v where v.user_id = ${users.id})`;

export type WeekendInput = { theme: string; brief: string; startsAt: Date; endsAt: Date; votingEndsAt: Date };

/** An administrator schedules a weekend. Weekends may not overlap, so there is one theme at a time. */
export async function createWeekend(db: Db, actorId: string, input: WeekendInput, now = new Date()): Promise<BuildWeekend> {
  const theme = input.theme.trim();
  const brief = input.brief.trim();
  if (theme.length < THEME_MIN_CHARS || theme.length > THEME_MAX_CHARS) throw new UserError("The theme needs " + THEME_MIN_CHARS + " to " + THEME_MAX_CHARS + " characters.", "invalid");
  if (brief.length < 10 || brief.length > BRIEF_MAX_CHARS) throw new UserError("The brief needs 10 to " + BRIEF_MAX_CHARS + " characters.", "invalid");
  const { startsAt, endsAt, votingEndsAt } = input;
  if ([startsAt, endsAt, votingEndsAt].some((d) => Number.isNaN(d.getTime()))) throw new UserError("Enter all three times.", "invalid");
  if (endsAt <= startsAt) throw new UserError("Building has to end after it starts.", "invalid");
  if (votingEndsAt <= endsAt) throw new UserError("Voting has to end after building ends.", "invalid");
  if (votingEndsAt.getTime() - endsAt.getTime() > MAX_VOTING_DAYS * DAY_MS) throw new UserError("Voting can stay open for at most " + MAX_VOTING_DAYS + " days.", "invalid");
  if (votingEndsAt <= now) throw new UserError("That weekend would already be over.", "invalid");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('build_weekends:schedule'))`);
    const [clash] = await tx
      .select({ theme: buildWeekends.theme })
      .from(buildWeekends)
      .where(and(lt(buildWeekends.startsAt, votingEndsAt), gt(buildWeekends.votingEndsAt, startsAt)))
      .limit(1);
    if (clash) throw new UserError("That overlaps the weekend " + JSON.stringify(clash.theme) + ".", "conflict");
    const [row] = await tx.insert(buildWeekends).values({ theme, brief, startsAt, endsAt, votingEndsAt, createdBy: actorId }).returning();
    await audit(tx, actorId, "weekend.create", { type: "weekend", id: row.id }, { theme });
    return row;
  });
}

/** A weekend nobody has joined yet can be removed. */
export async function deleteWeekend(db: Db, actorId: string, weekendId: string): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWeekend(tx, weekendId);
    const [member] = await tx.select({ u: weekendMembers.userId }).from(weekendMembers).where(eq(weekendMembers.weekendId, weekendId)).limit(1);
    if (member) throw new UserError("Members have joined this weekend, so it stays on record.", "conflict");
    const removed = await tx.delete(buildWeekends).where(eq(buildWeekends.id, weekendId)).returning({ id: buildWeekends.id });
    if (removed.length) await audit(tx, actorId, "weekend.delete", { type: "weekend", id: weekendId });
  });
}

/** The weekend happening now, else the next one to start. Null when none is scheduled. */
export async function currentWeekend(db: DbOrTx, now = new Date()): Promise<BuildWeekend | null> {
  const [row] = await db.select().from(buildWeekends).where(gt(buildWeekends.votingEndsAt, now)).orderBy(asc(buildWeekends.startsAt)).limit(1);
  return row ?? null;
}

export async function listWeekends(db: DbOrTx, { past, limit = 20 }: { past: boolean; limit?: number }, now = new Date()): Promise<BuildWeekend[]> {
  return db
    .select()
    .from(buildWeekends)
    .where(past ? lte(buildWeekends.votingEndsAt, now) : gt(buildWeekends.votingEndsAt, now))
    .orderBy(past ? desc(buildWeekends.startsAt) : asc(buildWeekends.startsAt))
    .limit(limit);
}

const timesOf = (w: BuildWeekend) => ({ startsAt: w.startsAt, endsAt: w.endsAt, votingEndsAt: w.votingEndsAt });

/** Checks the member is active and holds their row, so an erasure waits for this transaction or is seen by it. Taken before the weekend lock, the order erasure uses. */
async function activeMember(tx: DbOrTx, userId: string) {
  const [row] = await tx.select({ status: users.status }).from(users).where(eq(users.id, userId)).for("share");
  if (row?.status !== "active") throw new UserError("Only active members can take part.", "forbidden");
}

/** Joins, departures, entries and account erasure take this first, so none of them reads a room or a place another is changing. */
export async function lockWeekend(tx: DbOrTx, weekendId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${weekendId}))`);
}

/** Takes the weekend lock, then checks the phase against the clock read after the lock, so a request that queued behind another cannot act on a stale deadline. */
async function openWeekend(tx: DbOrTx, weekendId: string, now: Date | undefined, phases: WeekendPhase[], what: string): Promise<BuildWeekend> {
  await lockWeekend(tx, weekendId);
  const [w] = await tx.select().from(buildWeekends).where(eq(buildWeekends.id, weekendId));
  if (!w) throw new UserError("That weekend was not found.", "not_found");
  if (!phases.includes(phaseOf(timesOf(w), now ?? new Date()))) throw new UserError(what, "invalid");
  return w;
}

/** Joins a weekend alone, or in a team room with a free place. A member has one place, so leave before changing it. */
export async function joinWeekend(db: Db, userId: string, weekendId: string, roomId: string | null = null, now?: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await activeMember(tx, userId);
    await openWeekend(tx, weekendId, now, ["upcoming", "building"], "You can join until building ends.");
    const [existing] = await tx.select().from(weekendMembers).where(and(eq(weekendMembers.weekendId, weekendId), eq(weekendMembers.userId, userId)));
    if (existing) throw new UserError("You are already in this weekend. Leave it first to change how you take part.", "conflict");
    if (roomId) {
      const [room] = await tx.select().from(weekendRooms).where(and(eq(weekendRooms.id, roomId), eq(weekendRooms.weekendId, weekendId)));
      if (!room) throw new UserError("That room was not found.", "not_found");
      const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(weekendMembers).where(eq(weekendMembers.roomId, roomId));
      if (n >= ROOM_MAX_MEMBERS) throw new UserError("That room is full. Rooms hold " + ROOM_MAX_MEMBERS + " members.", "conflict");
    }
    await tx.insert(weekendMembers).values({ weekendId, userId, roomId });
  });
}

export async function createRoom(db: Db, userId: string, weekendId: string, nameInput: string, now?: Date): Promise<{ roomId: string }> {
  const name = nameInput.trim().replace(/\s+/g, " ");
  if (name.length < ROOM_NAME_MIN_CHARS || name.length > ROOM_NAME_MAX_CHARS) throw new UserError("Name the room with " + ROOM_NAME_MIN_CHARS + " to " + ROOM_NAME_MAX_CHARS + " characters.", "invalid");
  return db.transaction(async (tx) => {
    await activeMember(tx, userId);
    await openWeekend(tx, weekendId, now, ["upcoming", "building"], "You can start a room until building ends.");
    const [existing] = await tx.select().from(weekendMembers).where(and(eq(weekendMembers.weekendId, weekendId), eq(weekendMembers.userId, userId)));
    if (existing) throw new UserError("You are already in this weekend. Leave it first to start a room.", "conflict");
    const [room] = await tx.insert(weekendRooms).values({ weekendId, name, createdBy: userId }).returning({ id: weekendRooms.id });
    await tx.insert(weekendMembers).values({ weekendId, userId, roomId: room.id });
    return { roomId: room.id };
  });
}

/** Steps out of a weekend before building ends. The member's entry is withdrawn, and an empty room is removed. */
export async function leaveWeekend(db: Db, userId: string, weekendId: string, now?: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await openWeekend(tx, weekendId, now, ["upcoming", "building"], "You can leave until building ends.");
    const [member] = await tx.delete(weekendMembers).where(and(eq(weekendMembers.weekendId, weekendId), eq(weekendMembers.userId, userId))).returning();
    if (!member) return;
    if (member.roomId) {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(weekendMembers).where(eq(weekendMembers.roomId, member.roomId));
      if (n === 0) {
        await tx.delete(weekendEntries).where(eq(weekendEntries.roomId, member.roomId));
        await tx.delete(weekendRooms).where(eq(weekendRooms.id, member.roomId));
      }
      await tx.delete(weekendEntries).where(and(eq(weekendEntries.roomId, member.roomId), eq(weekendEntries.userId, userId)));
    } else {
      await tx.delete(weekendEntries).where(and(eq(weekendEntries.weekendId, weekendId), eq(weekendEntries.userId, userId), isNull(weekendEntries.roomId)));
    }
  });
}

/** The member's own published projects made since building started: what they may enter. */
export async function enterableProjects(db: DbOrTx, userId: string, weekend: BuildWeekend) {
  return db
    .select({ id: entries.id, title: entries.title, summary: entries.summary, publishedAt: entries.publishedAt })
    .from(entries)
    .where(and(eq(entries.authorId, userId), eq(entries.kind, "project"), isNull(entries.deletedAt), isNull(entries.hiddenAt), gte(entries.publishedAt, weekend.startsAt)))
    .orderBy(desc(entries.publishedAt));
}

/** Enters one of the member's projects, made during building, for the member or their room. Replaces an earlier entry from the same place. */
export async function submitEntry(db: Db, userId: string, weekendId: string, entryId: string, now?: Date): Promise<void> {
  await db.transaction(async (tx) => {
    const w = await openWeekend(tx, weekendId, now, ["building"], "Entries are open while building runs.");
    const [member] = await tx.select().from(weekendMembers).where(and(eq(weekendMembers.weekendId, weekendId), eq(weekendMembers.userId, userId)));
    if (!member) throw new UserError("Join the weekend first.", "forbidden");
    const [entry] = await tx.select().from(entries).where(and(eq(entries.id, entryId), eq(entries.authorId, userId), eq(entries.kind, "project"), isNull(entries.deletedAt), isNull(entries.hiddenAt)));
    if (!entry) throw new UserError("Choose one of your own published projects.", "invalid");
    if (entry.publishedAt < w.startsAt) throw new UserError("Only a project you posted since building started can be entered.", "invalid");
    const [taken] = await tx.select({ weekendId: weekendEntries.weekendId }).from(weekendEntries).where(eq(weekendEntries.entryId, entryId));
    if (taken) throw new UserError("That project is already entered in a weekend.", "conflict");
    const same = member.roomId ? eq(weekendEntries.roomId, member.roomId) : and(eq(weekendEntries.userId, userId), isNull(weekendEntries.roomId));
    await tx.delete(weekendEntries).where(and(eq(weekendEntries.weekendId, weekendId), same));
    await tx.insert(weekendEntries).values({ entryId, weekendId, userId, roomId: member.roomId });
  });
}

export async function withdrawEntry(db: Db, userId: string, weekendId: string, now?: Date): Promise<void> {
  await db.transaction(async (tx) => {
    await openWeekend(tx, weekendId, now, ["building"], "Entries can be withdrawn while building runs.");
    const [member] = await tx.select().from(weekendMembers).where(and(eq(weekendMembers.weekendId, weekendId), eq(weekendMembers.userId, userId)));
    if (!member) return;
    const same = member.roomId ? eq(weekendEntries.roomId, member.roomId) : and(eq(weekendEntries.userId, userId), isNull(weekendEntries.roomId));
    await tx.delete(weekendEntries).where(and(eq(weekendEntries.weekendId, weekendId), same));
  });
}

export type WeekendMemberView = { id: string; handle: string; legalName: string; verified: boolean };
export type WeekendEntryView = {
  entryId: string;
  title: string | null;
  summary: string | null;
  submittedAt: Date;
  room: { id: string; name: string } | null;
  team: WeekendMemberView[];
  /** Signals from other members while the weekend ran. Null until voting closes, so nobody votes to match a lead. */
  signals: number | null;
  rank: number | null;
};
export type WeekendView = {
  weekend: BuildWeekend;
  phase: WeekendPhase;
  rooms: { id: string; name: string; members: WeekendMemberView[]; full: boolean }[];
  soloCount: number;
  mine: { roomId: string | null; entryId: string | null } | null;
  entries: WeekendEntryView[];
};

const memberView = (u: { id: string; handle: string | null; legalName: string | null; verified?: boolean | null }): WeekendMemberView => ({ id: u.id, handle: u.handle ?? "", legalName: u.legalName ?? "Former member", verified: Boolean(u.verified) });

/**
 * Signals each entry got from members who are not on its team, between the start of building and the end of voting. Only
 * projects that are still published by an active author compete; this is the same for everyone, so a viewer's blocks
 * never change who wins. The count reads live Signals, which is why a withdrawal after the deadline settles the weekend
 * first (settleBeforeWithdrawal).
 */
export async function countVotes(db: DbOrTx, w: BuildWeekend): Promise<Map<string, { signals: number; submittedAt: Date }>> {
  const rows = await db
    .select({ entryId: weekendEntries.entryId, roomId: weekendEntries.roomId, userId: weekendEntries.userId, createdAt: weekendEntries.createdAt })
    .from(weekendEntries)
    .innerJoin(entries, and(eq(entries.id, weekendEntries.entryId), visibleEntries(NO_VIEWER)))
    .where(eq(weekendEntries.weekendId, w.id));
  const out = new Map<string, { signals: number; submittedAt: Date }>();
  if (rows.length === 0) return out;
  const teams = await db.select({ roomId: weekendMembers.roomId, userId: weekendMembers.userId }).from(weekendMembers).where(eq(weekendMembers.weekendId, w.id));
  for (const row of rows) {
    const team = new Set([row.userId, ...teams.filter((t) => row.roomId && t.roomId === row.roomId).map((t) => t.userId)]);
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)`.mapWith(Number) })
      .from(signals)
      .where(and(eq(signals.entryId, row.entryId), gte(signals.createdAt, w.startsAt), lte(signals.createdAt, w.votingEndsAt), notInArray(signals.userId, [...team])));
    out.set(row.entryId, { signals: n, submittedAt: row.createdAt });
  }
  return out;
}

export async function loadWeekend(db: DbOrTx, weekendId: string, viewer: FeedViewer | null, now = new Date()): Promise<WeekendView | null> {
  const viewerId = viewer?.id ?? null;
  const [weekend] = await db.select().from(buildWeekends).where(eq(buildWeekends.id, weekendId));
  if (!weekend) return null;
  const phase = phaseOf(timesOf(weekend), now);
  const memberRows = await db
    .select({ roomId: weekendMembers.roomId, id: users.id, handle: users.handle, legalName: users.legalName, verified: VERIFIED, userId: weekendMembers.userId })
    .from(weekendMembers)
    .leftJoin(users, eq(users.id, weekendMembers.userId))
    .where(eq(weekendMembers.weekendId, weekendId))
    .orderBy(asc(weekendMembers.joinedAt));
  const rooms = await db.select().from(weekendRooms).where(eq(weekendRooms.weekendId, weekendId)).orderBy(asc(weekendRooms.createdAt));
  const mineRow = viewerId ? memberRows.find((m) => m.userId === viewerId) : undefined;
  // Occupancy and judging use every place; what is shown follows the same visibility rule as member lists, and a member always sees themselves.
  const shown = new Set(
    (memberRows.length
      ? await db.select({ id: users.id }).from(users).where(and(inArray(users.id, memberRows.map((m) => m.userId)), visibleMembers(viewer ?? NO_VIEWER)))
      : []
    ).map((u) => u.id),
  );
  if (viewerId) shown.add(viewerId);
  const displayed = memberRows.filter((m) => shown.has(m.userId));
  const entryRows = await db
    .select({ entryId: weekendEntries.entryId, roomId: weekendEntries.roomId, userId: weekendEntries.userId, title: entries.title, summary: entries.summary, submittedAt: weekendEntries.createdAt })
    .from(weekendEntries)
    .innerJoin(entries, and(eq(entries.id, weekendEntries.entryId), visibleEntries(viewer ?? NO_VIEWER)))
    .where(eq(weekendEntries.weekendId, weekendId))
    .orderBy(asc(weekendEntries.createdAt));
  const votes = phase === "closed" ? await countVotes(db, weekend) : null;
  let ranked: { entryId: string; rank: number }[] = votes ? rankEntries([...votes].map(([entryId, v]) => ({ entryId, ...v }))) : [];
  if (votes && weekend.rewardedAt) {
    // A settled weekend shows what was awarded, not a recount of Signals that may have changed since.
    const awards = await db.select().from(weekendAwards).where(eq(weekendAwards.weekendId, weekendId));
    ranked = awards.map((a) => ({ entryId: a.entryId, rank: a.rank }));
    for (const a of awards) votes.set(a.entryId, { signals: a.signals, submittedAt: weekend.votingEndsAt });
  }
  const views: WeekendEntryView[] = entryRows.map((e) => ({
    entryId: e.entryId,
    title: e.title,
    summary: e.summary,
    submittedAt: e.submittedAt,
    room: e.roomId ? { id: e.roomId, name: rooms.find((r) => r.id === e.roomId)?.name ?? "Team" } : null,
    team: displayed.filter((m) => (e.roomId ? m.roomId === e.roomId : m.userId === e.userId)).map((m) => memberView({ id: m.userId, handle: m.handle, legalName: m.legalName, verified: m.verified })),
    signals: votes ? (votes.get(e.entryId)?.signals ?? 0) : null,
    rank: ranked.find((r) => r.entryId === e.entryId)?.rank ?? null,
  }));
  if (votes) views.sort((a, b) => (a.rank ?? 99) - (b.rank ?? 99) || (b.signals ?? 0) - (a.signals ?? 0));
  return {
    weekend,
    phase,
    rooms: rooms.map((r) => {
      const members = displayed.filter((m) => m.roomId === r.id).map((m) => memberView({ id: m.userId, handle: m.handle, legalName: m.legalName, verified: m.verified }));
      return { id: r.id, name: r.name, members, full: memberRows.filter((m) => m.roomId === r.id).length >= ROOM_MAX_MEMBERS };
    }),
    soloCount: memberRows.filter((m) => !m.roomId).length,
    mine: mineRow
      ? { roomId: mineRow.roomId, entryId: entryRows.find((e) => (mineRow.roomId ? e.roomId === mineRow.roomId : e.userId === mineRow.userId && !e.roomId))?.entryId ?? null }
      : null,
    entries: views,
  };
}

/**
 * Closes a finished weekend once: ranks the entries by Signals from other members, hands the top three teams extra usage
 * from the reserve within the month's cap, records the awards and tells the winners. Safe to call again; only the first call
 * after voting ends does anything. Called by the maintenance job.
 */
export async function settleWeekend(db: DbOrTx, weekendId: string, nowInput?: Date): Promise<{ awarded: number } | null> {
  return db.transaction(async (tx) => {
    // The same lock as joins, entries and erasure, taken before anything is read: an erasure either finishes first and
    // settlement sees it, or waits and then removes what settlement wrote.
    await lockWeekend(tx, weekendId);
    const now = nowInput ?? new Date();
    const [w] = await tx.select().from(buildWeekends).where(eq(buildWeekends.id, weekendId)).for("update");
    if (!w || w.rewardedAt || phaseOf(timesOf(w), now) !== "closed") return null;
    const votes = await countVotes(tx, w);
    const ranked = rankEntries([...votes].map(([entryId, v]) => ({ entryId, ...v })));
    const rows = ranked.length ? await tx.select().from(weekendEntries).where(inArray(weekendEntries.entryId, ranked.map((r) => r.entryId))) : [];
    const teams = await Promise.all(
      ranked.map(async (r) => {
        const row = rows.find((x) => x.entryId === r.entryId)!;
        const ids = row.roomId ? (await tx.select({ id: weekendMembers.userId }).from(weekendMembers).where(eq(weekendMembers.roomId, row.roomId))).map((m) => m.id) : [row.userId];
        const active = ids.length ? await tx.select({ id: users.id }).from(users).where(and(inArray(users.id, ids), eq(users.status, "active"), isNull(users.deletionRequestedAt))) : [];
        return active.map((a) => a.id);
      }),
    );
    // The reward belongs to the month voting closed in, however late the maintenance job runs.
    const period = periodOf(w.votingEndsAt);
    await tx.insert(reserveGrants).values({ period }).onConflictDoNothing();
    const [{ granted }] = await tx.select({ granted: reserveGrants.grantedPct }).from(reserveGrants).where(eq(reserveGrants.period, period)).for("update");
    const bonuses = allocateBonuses(teams.map((t) => Math.max(1, t.length)), granted);
    const paid = Math.round(bonuses.reduce((sum, b, i) => sum + b * teams[i].length, 0) * 1e6) / 1e6;
    if (paid > 0) await tx.update(reserveGrants).set({ grantedPct: sql`${reserveGrants.grantedPct} + ${paid}` }).where(eq(reserveGrants.period, period));
    for (const [i, r] of ranked.entries()) {
      await tx.insert(weekendAwards).values({ weekendId, rank: r.rank, entryId: r.entryId, signals: r.signals, bonusPct: bonuses[i] });
      for (const userId of teams[i]) {
        if (bonuses[i] > 0) {
          await ensureLedger(tx, userId, w.votingEndsAt);
          await tx
            .update(usageLedger)
            .set({ bonusPct: sql`${usageLedger.bonusPct} + ${bonuses[i]}` })
            .where(and(eq(usageLedger.userId, userId), eq(usageLedger.period, period)));
        }
        await notify(tx, { userId, type: "weekend_win", entryId: r.entryId, data: { rank: r.rank, theme: w.theme, bonusPct: bonuses[i] } });
      }
    }
    await tx.update(buildWeekends).set({ rewardedAt: now }).where(eq(buildWeekends.id, weekendId));
    await audit(tx, null, "weekend.settle", { type: "weekend", id: weekendId }, { awarded: ranked.length });
    return { awarded: ranked.length };
  });
}

/**
 * Signals are deleted when withdrawn, so the tally at the deadline can only be read while they still exist. A withdrawal
 * after voting ends therefore settles the entry's weekend first, in the same transaction, and the award keeps the result.
 */
export async function settleBeforeWithdrawal(tx: Tx, entryId: string, now = new Date()): Promise<void> {
  const [w] = await tx.select({ id: buildWeekends.id }).from(weekendEntries).innerJoin(buildWeekends, eq(buildWeekends.id, weekendEntries.weekendId)).where(and(eq(weekendEntries.entryId, entryId), isNull(buildWeekends.rewardedAt), lte(buildWeekends.votingEndsAt, now)));
  if (w) await settleWeekend(tx, w.id, now);
}

/** Erasing a voter deletes their Signals, so every closed weekend they voted in is settled first. */
export async function settleBeforeErasure(tx: Tx, userId: string, now = new Date()): Promise<void> {
  const due = await tx
    .selectDistinct({ id: buildWeekends.id })
    .from(signals)
    .innerJoin(weekendEntries, eq(weekendEntries.entryId, signals.entryId))
    .innerJoin(buildWeekends, eq(buildWeekends.id, weekendEntries.weekendId))
    .where(and(eq(signals.userId, userId), isNull(buildWeekends.rewardedAt), lte(buildWeekends.votingEndsAt, now)))
    .orderBy(buildWeekends.id);
  for (const { id } of due) await settleWeekend(tx, id, now);
}

/** Takes the weekend lock, in a fixed order, for every weekend the member has a place, an entry or a Signal in, before anything of theirs is erased. */
export async function lockWeekendsOf(tx: Tx, userId: string): Promise<void> {
  const places = tx.select({ id: weekendMembers.weekendId }).from(weekendMembers).where(eq(weekendMembers.userId, userId));
  const entered = tx.select({ id: weekendEntries.weekendId }).from(weekendEntries).where(eq(weekendEntries.userId, userId));
  const voted = tx.select({ id: weekendEntries.weekendId }).from(signals).innerJoin(weekendEntries, eq(weekendEntries.entryId, signals.entryId)).where(eq(signals.userId, userId));
  const mine = await places.union(entered).union(voted).orderBy(sql`1`);
  for (const { id } of mine) await lockWeekend(tx, id);
}

/** Settles every weekend whose voting has ended and was not settled yet. */
export async function settleDueWeekends(db: Db, now = new Date()): Promise<{ settled: number }> {
  const due = await db.select({ id: buildWeekends.id }).from(buildWeekends).where(and(lte(buildWeekends.votingEndsAt, now), isNull(buildWeekends.rewardedAt)));
  let settled = 0;
  for (const { id } of due) if (await settleWeekend(db, id, now)) settled += 1;
  return { settled };
}

export type PastWeekend = { weekend: BuildWeekend; winners: { rank: number; entryId: string; title: string | null; signals: number; team: WeekendMemberView[] }[] };

/** Closed weekends with their winners, newest first. */
export async function loadArchive(db: DbOrTx, viewer: FeedViewer | null, limit = 10, now = new Date()): Promise<PastWeekend[]> {
  const past = await listWeekends(db, { past: true, limit }, now);
  const out: PastWeekend[] = [];
  for (const weekend of past) {
    const awards = await db
      .select({ rank: weekendAwards.rank, entryId: weekendAwards.entryId, signals: weekendAwards.signals, title: entries.title, roomId: weekendEntries.roomId, userId: weekendEntries.userId })
      .from(weekendAwards)
      .innerJoin(entries, and(eq(entries.id, weekendAwards.entryId), visibleEntries(viewer ?? NO_VIEWER)))
      .leftJoin(weekendEntries, eq(weekendEntries.entryId, weekendAwards.entryId))
      .where(eq(weekendAwards.weekendId, weekend.id))
      .orderBy(asc(weekendAwards.rank));
    const winners = [];
    for (const a of awards) {
      const team = await db
        .select({ id: users.id, handle: users.handle, legalName: users.legalName, verified: VERIFIED })
        .from(weekendMembers)
        .innerJoin(users, eq(users.id, weekendMembers.userId))
        .where(and(visibleMembers(viewer ?? NO_VIEWER), eq(weekendMembers.weekendId, weekend.id), a.roomId ? eq(weekendMembers.roomId, a.roomId) : and(eq(weekendMembers.userId, a.userId!), isNull(weekendMembers.roomId))));
      winners.push({ rank: a.rank, entryId: a.entryId, title: a.title, signals: a.signals, team: team.map(memberView) });
    }
    out.push({ weekend, winners });
  }
  return out;
}
