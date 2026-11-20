import "server-only";
import { asc, eq, inArray } from "drizzle-orm";
import type { Db } from "@/lib/db";
import {
  agentEvents,
  agentRequests,
  agentRuns,
  auditLog,
  blocks,
  bookmarks,
  collectionItems,
  collections,
  comments,
  entries,
  entryCollaborators,
  flags,
  follows,
  invites,
  mutes,
  notificationPrefs,
  projectWatches,
  signals,
  spaceMembers,
  spaces,
  tagFollows,
  uploads,
  githubInstallations,
  buildWeekends,
  weekendEntries,
  weekendMembers,
  weekendRooms,
  usageLedger,
  users,
  verifications,
} from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { listPushDevices } from "@/lib/push/subscriptions";

/**
 * "Download your data" (SPEC §9, §11): everything the member made or holds, as one JSON document.
 * Other members appear only as the public profile fields every member can already see (handle, name, member number).
 * Media files are not inlined; uploads are listed with their metadata.
 */
export const EXPORT_FORMAT_VERSION = 1;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function buildAccountExport(db: Db, userId: string, now = new Date()) {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user || user.status === "deleted") throw new UserError("Account not found.", "not_found");

  const [ownEntries, ownComments, ownSignals, ownBookmarks, ownCollections, ownFollows, ownWatches, ownSpaces] = await Promise.all([
    db.select().from(entries).where(eq(entries.authorId, userId)).orderBy(asc(entries.publishedAt)),
    db.select().from(comments).where(eq(comments.authorId, userId)).orderBy(asc(comments.createdAt)),
    db.select().from(signals).where(eq(signals.userId, userId)).orderBy(asc(signals.createdAt)),
    db.select().from(bookmarks).where(eq(bookmarks.userId, userId)).orderBy(asc(bookmarks.createdAt)),
    db.select().from(collections).where(eq(collections.ownerId, userId)).orderBy(asc(collections.createdAt)),
    db.select().from(follows).where(eq(follows.followerId, userId)),
    db.select().from(projectWatches).where(eq(projectWatches.userId, userId)),
    db
      .select({ slug: spaces.slug, name: spaces.name, role: spaceMembers.role, joinedAt: spaceMembers.joinedAt })
      .from(spaceMembers)
      .innerJoin(spaces, eq(spaces.id, spaceMembers.spaceId))
      .where(eq(spaceMembers.userId, userId)),
  ]);

  const collectionIds = ownCollections.map((c) => c.id);
  const [items, issued, verified, ownUploads, prefs, tags, blockRows, muteRows, flagRows, collabs, pushDevices] = await Promise.all([
    collectionIds.length
      ? db.select().from(collectionItems).where(inArray(collectionItems.collectionId, collectionIds))
      : Promise.resolve([]),
    db.select().from(invites).where(eq(invites.issuerId, userId)).orderBy(asc(invites.createdAt)),
    db.select().from(verifications).where(eq(verifications.userId, userId)).orderBy(asc(verifications.verifiedAt)),
    db.select().from(uploads).where(eq(uploads.ownerId, userId)).orderBy(asc(uploads.createdAt)),
    db.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId)).limit(1),
    db.select().from(tagFollows).where(eq(tagFollows.userId, userId)),
    db.select().from(blocks).where(eq(blocks.userId, userId)),
    db.select().from(mutes).where(eq(mutes.userId, userId)),
    db.select().from(flags).where(eq(flags.userId, userId)).orderBy(asc(flags.createdAt)),
    db.select().from(entryCollaborators).where(eq(entryCollaborators.userId, userId)),
    listPushDevices(db, userId),
  ]);

  const [weekendRows, weekendEntryRows, ownRoomRows, ownWeekendRows] = await Promise.all([
    db.select().from(weekendMembers).where(eq(weekendMembers.userId, userId)).orderBy(asc(weekendMembers.joinedAt)),
    db.select().from(weekendEntries).where(eq(weekendEntries.userId, userId)).orderBy(asc(weekendEntries.createdAt)),
    db.select().from(weekendRooms).where(eq(weekendRooms.createdBy, userId)).orderBy(asc(weekendRooms.createdAt)),
    db.select().from(buildWeekends).where(eq(buildWeekends.createdBy, userId)).orderBy(asc(buildWeekends.createdAt)),
  ]);
  const [agentRunRows, ledgerRows, agentCallRows, githubRow] = await Promise.all([
    db.select().from(agentRuns).where(eq(agentRuns.userId, userId)).orderBy(asc(agentRuns.createdAt)),
    db.select().from(usageLedger).where(eq(usageLedger.userId, userId)).orderBy(asc(usageLedger.period)),
    db.select().from(agentRequests).where(eq(agentRequests.userId, userId)).orderBy(asc(agentRequests.createdAt)),
    db.select().from(githubInstallations).where(eq(githubInstallations.userId, userId)).limit(1),
  ]);
  const agentEventRows = agentRunRows.length
    ? await db
        .select()
        .from(agentEvents)
        .where(inArray(agentEvents.runId, agentRunRows.map((r) => r.id)))
        .orderBy(asc(agentEvents.runId), asc(agentEvents.seq))
    : [];
  const eventsByRun = Map.groupBy(agentEventRows, (e) => e.runId);
  const callsByRun = Map.groupBy(agentCallRows, (c) => c.runId);

  // Public identity of the other members mentioned above.
  const otherIds = [
    ...new Set([
      ...(user.invitedById ? [user.invitedById] : []),
      ...ownFollows.map((f) => f.followeeId),
      ...blockRows.map((b) => b.blockedId),
      ...muteRows.filter((m) => m.targetType === "user").map((m) => m.target),
      ...issued.flatMap((i) => (i.redeemedById ? [i.redeemedById] : [])),
    ]),
  ];
  const people = otherIds.length
    ? await db
        .select({ id: users.id, handle: users.handle, legalName: users.legalName, memberNo: users.memberNo })
        .from(users)
        .where(inArray(users.id, otherIds))
    : [];
  const who = new Map(people.map((p) => [p.id, { memberNo: p.memberNo, handle: p.handle, name: p.legalName }]));
  const person = (id: string | null) => (id ? (who.get(id) ?? null) : null);

  const spaceRows = await db.select({ id: spaces.id, slug: spaces.slug }).from(spaces);
  const spaceSlug = new Map(spaceRows.map((s) => [s.id, s.slug]));

  const audits = await db
    .select({ action: auditLog.action, createdAt: auditLog.createdAt })
    .from(auditLog)
    .where(eq(auditLog.actorId, userId))
    .orderBy(asc(auditLog.createdAt))
    .limit(1000);

  return {
    format: `the-project-network-export/${EXPORT_FORMAT_VERSION}`,
    exportedAt: now.toISOString(),
    profile: {
      id: user.id,
      memberNo: user.memberNo,
      handle: user.handle,
      legalName: user.legalName,
      email: user.email,
      bio: user.bio,
      location: user.location,
      pronouns: user.pronouns,
      links: user.links,
      role: user.role,
      status: user.status,
      nameStatus: user.nameStatus,
      invitedBy: person(user.invitedById),
      avatarUploadId: user.avatarUploadId,
      currentProjectId: user.currentProjectId,
      codeOfConductAcceptedAt: iso(user.cocAcceptedAt),
      activatedAt: iso(user.activatedAt),
      onboardedAt: iso(user.onboardedAt),
      joinedAt: iso(user.createdAt),
      deletionRequestedAt: iso(user.deletionRequestedAt),
    },
    verifications: verified.map((v) => ({
      provider: v.provider,
      externalId: v.externalId,
      handle: v.handle,
      profileUrl: v.profileUrl,
      providerName: v.providerName,
      verifiedAt: iso(v.verifiedAt),
    })),
    entries: ownEntries.map((e) => ({
      id: e.id,
      kind: e.kind,
      space: spaceSlug.get(e.spaceId) ?? null,
      parentId: e.parentId,
      title: e.title,
      summary: e.summary,
      body: e.bodyMd,
      projectStatus: e.projectStatus,
      tags: e.tags,
      links: e.links,
      coverUploadId: e.coverUploadId,
      signalCount: e.signalCount,
      commentCount: e.commentCount,
      publishedAt: iso(e.publishedAt),
      editedAt: iso(e.editedAt),
      deletedAt: iso(e.deletedAt),
      hiddenAt: iso(e.hiddenAt),
    })),
    builderAgents: {
      lifetimeTokens: user.lifetimeTokens,
      hideLifetimeTokens: user.hideLifetimeTokens,
      githubAccount: githubRow[0]?.accountLogin ?? null,
      buildWeekends: {
        joined: weekendRows.map((w) => ({ weekendId: w.weekendId, roomId: w.roomId, joinedAt: iso(w.joinedAt) })),
        entries: weekendEntryRows.map((e) => ({ weekendId: e.weekendId, entryId: e.entryId, roomId: e.roomId, enteredAt: iso(e.createdAt) })),
        // What the member wrote, whether or not they are still in the room or weekend.
        roomsCreated: ownRoomRows.map((r) => ({ id: r.id, weekendId: r.weekendId, name: r.name, createdAt: iso(r.createdAt) })),
        weekendsScheduled: ownWeekendRows.map((w) => ({
          id: w.id,
          theme: w.theme,
          brief: w.brief,
          startsAt: iso(w.startsAt),
          endsAt: iso(w.endsAt),
          votingEndsAt: iso(w.votingEndsAt),
          createdAt: iso(w.createdAt),
        })),
      },
      usage: ledgerRows.map((l) => ({ period: l.period, grantedPct: l.grantedPct, bonusPct: l.bonusPct, usedPct: l.usedPct })),
      runs: agentRunRows.map((r) => ({
        id: r.id,
        agent: r.agent,
        status: r.status,
        title: r.title,
        prompt: r.prompt,
        plan: r.plan,
        error: r.error,
        parentRunId: r.parentRunId,
        entryId: r.entryId,
        liveUrl: r.liveUrl,
        repoUrl: r.repoUrl,
        pullRequestUrl: r.prUrl,
        usagePct: r.usagePct,
        tokens: { in: r.tokensIn, out: r.tokensOut, cacheRead: r.tokensCacheRead, cacheWrite: r.tokensCacheWrite },
        createdAt: iso(r.createdAt),
        finishedAt: iso(r.finishedAt),
        // The agent's stored work in order: its progress, conversation, tool calls and every file it wrote.
        events: (eventsByRun.get(r.id) ?? []).map((e) => ({ ...e.payload, seq: e.seq, kind: e.kind, at: iso(e.createdAt) })),
        // One entry per model call. Model names are left out: members are never shown them.
        modelCalls: (callsByRun.get(r.id) ?? []).map((c) => ({
          at: iso(c.createdAt),
          role: c.role,
          usagePct: c.usagePct,
          usageReported: !c.unreported,
          status: c.status,
          tokens: { in: c.tokensIn, out: c.tokensOut, cacheRead: c.tokensCacheRead, cacheWrite: c.tokensCacheWrite },
          latencyMs: c.latencyMs,
        })),
      })),
    },
    comments: ownComments.map((c) => ({
      id: c.id,
      entryId: c.entryId,
      parentId: c.parentId,
      body: c.bodyMd,
      createdAt: iso(c.createdAt),
      editedAt: iso(c.editedAt),
      deletedAt: iso(c.deletedAt),
    })),
    signals: ownSignals.map((s) => ({ entryId: s.entryId, createdAt: iso(s.createdAt) })),
    bookmarks: ownBookmarks.map((b) => ({ entryId: b.entryId, createdAt: iso(b.createdAt) })),
    collections: ownCollections.map((c) => ({
      id: c.id,
      name: c.name,
      description: c.description,
      visibility: c.visibility,
      createdAt: iso(c.createdAt),
      entries: items.filter((i) => i.collectionId === c.id).map((i) => ({ entryId: i.entryId, addedAt: iso(i.addedAt) })),
    })),
    follows: {
      members: ownFollows.map((f) => ({ ...(person(f.followeeId) ?? { memberNo: null, handle: null, name: null }), since: iso(f.createdAt) })),
      tags: tags.map((t) => ({ tag: t.tag, since: iso(t.createdAt) })),
      watchedProjects: ownWatches.map((w) => ({ entryId: w.entryId, since: iso(w.createdAt) })),
      spaces: ownSpaces.map((s) => ({ slug: s.slug, name: s.name, role: s.role, joinedAt: iso(s.joinedAt) })),
      collaborations: collabs.map((c) => ({ entryId: c.entryId, addedAt: iso(c.addedAt) })),
    },
    blocksAndMutes: {
      blockedMembers: blockRows.map((b) => ({ ...(person(b.blockedId) ?? { memberNo: null, handle: null, name: null }), since: iso(b.createdAt) })),
      mutedMembers: muteRows
        .filter((m) => m.targetType === "user")
        .map((m) => ({ ...(person(m.target) ?? { memberNo: null, handle: null, name: null }), since: iso(m.createdAt) })),
      mutedTags: muteRows.filter((m) => m.targetType === "tag").map((m) => ({ tag: m.target, since: iso(m.createdAt) })),
    },
    invitesIssued: issued.map((i) => ({
      code: i.code,
      status: i.status,
      boundEmail: i.boundEmail,
      note: i.note,
      createdAt: iso(i.createdAt),
      expiresAt: iso(i.expiresAt),
      redeemedAt: iso(i.redeemedAt),
      redeemedBy: person(i.redeemedById),
    })),
    flagsRaised: flagRows.map((f) => ({
      targetType: f.targetType,
      targetId: f.targetId,
      reason: f.reason,
      detail: f.detail,
      outcome: f.outcome,
      createdAt: iso(f.createdAt),
    })),
    notificationPreferences: prefs[0] ? { emailDigest: prefs[0].emailDigest, mutedTypes: prefs[0].muted } : null,
    // Devices with push notifications on: a coarse name and dates. The push address and keys are left out.
    pushDevices: pushDevices.map((d) => ({ device: d.label, turnedOnAt: iso(d.createdAt), lastDeliveredAt: iso(d.lastSuccessAt) })),
    uploads: ownUploads.map((u) => ({
      id: u.id,
      purpose: u.purpose,
      mime: u.mime,
      bytes: u.bytes,
      width: u.width,
      height: u.height,
      status: u.status,
      createdAt: iso(u.createdAt),
    })),
    activity: audits.map((a) => ({ action: a.action, at: iso(a.createdAt) })),
  };
}

export function exportFilename(handle: string, now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `the-project-network-${handle.replace(/[^a-z0-9_]/gi, "")}-${day}.json`;
}
