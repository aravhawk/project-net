import "./load-env";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db/core";
import {
  comments,
  entries,
  follows,
  invites,
  notifications,
  projectWatches,
  users,
  verifications,
  type User,
} from "../lib/db/schema";
import { createComment } from "../lib/comments/service";
import { createEntry } from "../lib/entries/service";
import { setSignal } from "../lib/entries/social";
import { generateInviteCode, issueInvite } from "../lib/invites/service";
import { ensureLaunchSpaces, joinSpaces, readAdministratorSpecs, syncMemberNumbers, upsertAdministrator, type AdministratorSpec } from "./lib/provision";
import { ASKS, COMMENTS, MEMBERS, NOTES, PROJECTS, RESEARCH, SIGNALS, type SpaceSlug } from "./seed-data";

/**
 * Local development seed: three administrators, eight international members in an invitation tree (all verified, onboarded,
 * in spaces, following each other), then three weeks of realistic work posted through the real entry services.
 *
 *   pnpm seed:dev
 *
 * Refuses to run when DATABASE_URL is set. Run `PGLITE_DIR=/some/dir pnpm seed:dev` for a throwaway database.
 * `./load-env` lets `server-only` modules load outside Next.js.
 */

const DEFAULT_ADMINISTRATORS: AdministratorSpec[] = [
  { email: "founder.one@joinpn.com", name: "Administrator One", handle: "founderone", memberNo: 0 },
  { email: "founder.two@joinpn.com", name: "Administrator Two", handle: "foundertwo", memberNo: 1 },
  { email: "founder.three@joinpn.com", name: "Administrator Three", handle: "founderthree", memberNo: 2 },
];

const at = (daysAgo: number, hour = 10, minute = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  d.setHours(hour, minute, 0, 0);
  return d;
};

async function main() {
  if (process.env.DATABASE_URL) {
    console.error("Refusing to seed: DATABASE_URL is set. This script only seeds the local development database.");
    process.exit(1);
  }
  const db = await getDb();

  const [already] = await db.select({ id: users.id }).from(users).where(eq(users.email, MEMBERS[0].email));
  if (already) {
    console.log("Seed data is already present. Delete .data/pglite to start fresh.");
    return;
  }

  // ---------------------------------------------------------------- administrators and spaces
  const envAdministrators = readAdministratorSpecs(process.env);
  const administratorSpecs = [...envAdministrators, ...DEFAULT_ADMINISTRATORS.slice(envAdministrators.length)].slice(0, 3);
  const people = new Map<string, User>();
  for (const [i, spec] of administratorSpecs.entries()) {
    const { user } = await upsertAdministrator(db, spec, `dev:${spec.email}`);
    people.set(`f${i + 1}`, user);
  }
  await syncMemberNumbers(db);
  const launch = await ensureLaunchSpaces(db, people.get("f1")!.id);
  const spaceId = (slug: SpaceSlug) => launch.find((s) => s.slug === slug)!.id;
  for (const f of ["f1", "f2", "f3"]) await joinSpaces(db, people.get(f)!.id, launch.map((s) => s.id));

  // ---------------------------------------------------------------- members in an invitation tree
  for (const m of MEMBERS) {
    const inviter = people.get(m.inviter);
    if (!inviter) throw new Error(`Seed order: ${m.inviter} must exist before ${m.key}`);
    const joinedAt = at(m.joinedDaysAgo, 9, 30);

    const [invite] = await db
      .insert(invites)
      .values({
        code: generateInviteCode(),
        issuerId: inviter.id,
        boundEmail: m.email,
        reservedEmail: m.email,
        reservedAt: at(m.joinedDaysAgo + 1, 18),
        status: "open",
        expiresAt: at(-14),
        createdAt: at(m.joinedDaysAgo + 2, 11),
      })
      .returning();
    const [user] = await db
      .insert(users)
      .values({
        identityId: `dev:${m.email}`,
        email: m.email,
        handle: m.handle,
        legalName: m.name,
        nameStatus: "auto_ok",
        bio: m.bio,
        location: m.location,
        pronouns: m.pronouns ?? null,
        links: m.links,
        status: "active",
        invitedById: inviter.id,
        inviteId: invite.id,
        cocAcceptedAt: joinedAt,
        activatedAt: joinedAt,
        onboardedAt: joinedAt,
        createdAt: joinedAt,
        lastSeenAt: at(Math.floor(Math.random() * 3)),
      })
      .returning();
    await db.update(invites).set({ status: "redeemed", redeemedById: user.id, redeemedAt: joinedAt }).where(eq(invites.id, invite.id));
    people.set(m.key, user);

    for (const v of m.verify) {
      await db.insert(verifications).values({
        userId: user.id,
        provider: v.provider,
        externalId: v.externalId,
        handle: v.handle,
        profileUrl: v.url,
        providerName: m.name,
        verifiedAt: joinedAt,
      });
    }
    await joinSpaces(db, user.id, m.spaces.map(spaceId));
    await db.insert(follows).values({ followerId: user.id, followeeId: inviter.id, createdAt: joinedAt }).onConflictDoNothing();
    await db.insert(notifications).values({
      userId: inviter.id,
      type: "invitee_joined",
      actorId: user.id,
      data: { handle: user.handle },
      readAt: at(m.joinedDaysAgo - 1),
      createdAt: joinedAt,
    });
  }
  for (const m of MEMBERS) {
    for (const target of m.follows) {
      await db
        .insert(follows)
        .values({ followerId: people.get(m.key)!.id, followeeId: people.get(target)!.id, createdAt: at(Math.max(1, m.joinedDaysAgo - 2)) })
        .onConflictDoNothing();
    }
  }
  for (const f of ["f1", "f2"]) {
    for (const m of MEMBERS.filter((x) => x.inviter === f)) {
      await db.insert(follows).values({ followerId: people.get(f)!.id, followeeId: people.get(m.key)!.id }).onConflictDoNothing();
    }
  }

  // ---------------------------------------------------------------- content, posted through the real services
  const actor = (key: string) => ({ id: people.get(key)!.id, role: people.get(key)!.role });
  const ids = new Map<string, string>();
  const stamp = async (id: string, when: Date) => {
    await db.update(entries).set({ publishedAt: when, createdAt: when }).where(eq(entries.id, id));
  };

  for (const p of PROJECTS) {
    const { id } = await createEntry(db, actor(p.author), {
      kind: "project",
      spaceId: spaceId(p.space),
      title: p.title,
      summary: p.summary,
      projectStatus: p.status,
      tags: p.tags,
      links: p.links ?? [],
      body: p.body,
    });
    await stamp(id, at(p.daysAgo, 10, 15));
    ids.set(`project:${p.key}`, id);
    if (p.featured) await db.update(users).set({ currentProjectId: id }).where(eq(users.id, people.get(p.author)!.id));
    for (const w of p.watchers ?? []) {
      await db.insert(projectWatches).values({ userId: people.get(w)!.id, entryId: id }).onConflictDoNothing();
    }
    for (const [i, u] of p.updates.entries()) {
      const upd = await createEntry(db, actor(p.author), { kind: "update", parentId: id, title: u.title ?? null, tags: u.tags ?? [], body: u.body });
      await stamp(upd.id, at(u.daysAgo, 16, 40));
      ids.set(`update:${p.key}:${i}`, upd.id);
    }
  }
  for (const [i, r] of RESEARCH.entries()) {
    const { id } = await createEntry(db, actor(r.author), {
      kind: "research",
      spaceId: spaceId(r.space),
      title: r.title,
      summary: r.summary,
      tags: r.tags,
      links: r.links ?? [],
      body: r.body,
    });
    await stamp(id, at(r.daysAgo, 13, 5));
    ids.set(`research:${i}`, id);
  }
  for (const [i, a] of ASKS.entries()) {
    const { id } = await createEntry(db, actor(a.author), { kind: "ask", spaceId: spaceId(a.space), title: a.title, tags: a.tags, body: a.body });
    await stamp(id, at(a.daysAgo, 8, 50));
    ids.set(`ask:${i}`, id);
  }
  for (const [i, n] of NOTES.entries()) {
    const { id } = await createEntry(db, actor(n.author), { kind: "note", spaceId: spaceId(n.space), tags: n.tags, body: n.body });
    await stamp(id, at(n.daysAgo, 19, 20));
    ids.set(`note:${i}`, id);
  }

  const commentIds = new Map<string, string>();
  for (const c of COMMENTS) {
    const entryId = ids.get(c.on);
    if (!entryId) throw new Error(`Seed comment targets unknown entry ${c.on}`);
    const created = await createComment(db, actor(c.author), {
      entryId,
      parentId: c.replyTo ? (commentIds.get(c.replyTo) ?? null) : null,
      body: c.body,
    });
    if (c.id) commentIds.set(c.id, created.id);
    await db.update(comments).set({ createdAt: at(c.daysAgo, c.hour ?? 11, 30) }).where(eq(comments.id, created.id));
  }

  let signalCount = 0;
  for (const [key, who] of Object.entries(SIGNALS)) {
    const entryId = ids.get(key);
    if (!entryId) continue;
    for (const member of who) {
      await setSignal(db, people.get(member)!.id, entryId, true);
      signalCount += 1;
    }
  }

  // ---------------------------------------------------------------- open invitations for trying the join flow
  const f1 = people.get("f1")!;
  const bound = await issueInvite(db, f1.id, { email: "invitee.one@example.org", note: "Seeded for testing the join flow" });
  const open = await issueInvite(db, f1.id, { note: "Seeded shareable link" });

  console.log(`Seeded ${people.size} members (${MEMBERS.length} plus 2 administrators), ${ids.size} entries, ${COMMENTS.length} comments, ${signalCount} signals.`);
  console.log(`Administrators: ${administratorSpecs.map((f) => f.email).join(", ")}`);
  console.log(`Sign in at /sign-in with any member email, for example ${MEMBERS[0].email}.`);
  console.log(`Try joining with: /join/${open.code} (any email), or /join/${bound.code} (invitee.one@example.org).`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
