import { describe, expect, it, beforeEach } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { auditLog, entries, notifications, slotGrants, spaces, users, verifications } from "@/lib/db/schema";
import { makeEntry, makeComment } from "@/test/mod-fixtures";
import type { Db } from "@/lib/db/core";
import type { User } from "@/lib/db/schema";
import { grantSlots, listMembers, listSlotGrants, lookupForGrant, setMemberRole } from "./members";
import { issueInvite } from "@/lib/invites/service";
import { createSpace, listAdminSpaces, setSpaceArchived, slugify, updateSpace } from "./spaces";
import { getInviteTree } from "./tree";
import { listAuditLog } from "./audit";
import { getSlotSummary } from "@/lib/invites/slots";
import { memberActionBlock } from "@/lib/moderation/authz";

describe("admin services", () => {
  let db: Db;
  let founder: User;
  let mod: User;
  let member: User;

  beforeEach(async () => {
    db = await createTestDb();
    founder = await makeUser(db, { role: "founder" });
    mod = await makeUser(db, { role: "moderator" });
    member = await makeUser(db, { invitedById: founder.id });
  });

  it("only administrators manage roles, and only member, outreach and moderator", async () => {
    await expect(setMemberRole(db, mod.id, member.id, "moderator")).rejects.toMatchObject({ code: "forbidden" });
    await setMemberRole(db, founder.id, member.id, "moderator");
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].role).toBe("moderator");
    await expect(setMemberRole(db, founder.id, founder.id, "member")).rejects.toMatchObject({ code: "forbidden" });
    const other = await makeUser(db, { role: "founder" });
    await expect(setMemberRole(db, founder.id, other.id, "member")).rejects.toMatchObject({ code: "forbidden" });
    // @ts-expect-error administrator is not assignable
    await expect(setMemberRole(db, founder.id, member.id, "founder")).rejects.toMatchObject({ code: "invalid" });
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "user.role"))).length).toBe(1);
  });

  it("tells a member when their role changes, in plain words, and stays quiet when nothing changed", async () => {
    const told = async () =>
      (await db.select().from(notifications).where(eq(notifications.userId, member.id))).map((n) => (n.data as { message: string }).message);
    await setMemberRole(db, founder.id, member.id, "moderator");
    await setMemberRole(db, founder.id, member.id, "moderator"); // no change, no second notice
    expect(await told()).toEqual(["You are now a moderator. You can review reports and flagged content in Moderation."]);
    await setMemberRole(db, founder.id, member.id, "outreach");
    await setMemberRole(db, founder.id, member.id, "member");
    const all = await db.select().from(notifications).where(eq(notifications.userId, member.id));
    expect(all).toHaveLength(3);
    expect(all.every((n) => n.type === "moderation" && n.actorId === null)).toBe(true);
    expect(await told()).toEqual(
      expect.arrayContaining([
        "You are no longer a moderator. You are now on outreach, with unlimited invitations.",
        expect.stringContaining("You are no longer on outreach."),
      ]),
    );
    // The administrator who made the change is not told about it.
    expect(await db.select().from(notifications).where(eq(notifications.userId, founder.id))).toHaveLength(0);
  });

  it("an administrator can put a member on outreach and back, and a moderator can still act on them", async () => {
    await setMemberRole(db, founder.id, member.id, "outreach");
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].role).toBe("outreach");
    expect((await getSlotSummary(db, member.id)).unlimited).toBe(true);
    const listed = await listMembers(db, { role: "outreach" });
    expect(listed.rows.map((r) => r.id)).toEqual([member.id]);
    expect(listed.rows[0].slots.cap).toBeNull();
    // Outreach is not staff: a moderator is not blocked from acting on them.
    expect(memberActionBlock(mod, { id: member.id, role: "outreach" })).toBeNull();
    // Slot grants make no sense for unlimited invitations.
    await expect(grantSlots(db, founder.id, member.id, 2, "should not apply")).rejects.toMatchObject({ code: "invalid" });
    await setMemberRole(db, founder.id, member.id, "member");
    expect((await getSlotSummary(db, member.id)).unlimited).toBe(false);
    // Leaving outreach resets the count shown in the member list too.
    await setMemberRole(db, founder.id, member.id, "outreach");
    await issueInvite(db, member.id);
    expect((await listMembers(db, { q: member.handle })).rows[0].slots).toEqual({ cap: null, used: 1 });
    await setMemberRole(db, founder.id, member.id, "member");
    expect((await listMembers(db, { q: member.handle })).rows[0].slots).toEqual({ cap: 10, used: 0 });
    // An outreach member can always be put back to member, even after being suspended or banned.
    await setMemberRole(db, founder.id, member.id, "outreach");
    await db.update(users).set({ status: "banned" }).where(eq(users.id, member.id));
    await expect(setMemberRole(db, founder.id, member.id, "member")).resolves.toEqual({ changed: true });
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].role).toBe("member");
    await db.update(users).set({ status: "active" }).where(eq(users.id, member.id));
    // Only active members can be given the role.
    const pending = await makeUser(db, { status: "pending_verification" });
    await expect(setMemberRole(db, founder.id, pending.id, "outreach")).rejects.toMatchObject({ code: "invalid" });
  });

  it("marks verified members in the member list, the inviter column, the invite tree and the slot log", async () => {
    await db.insert(verifications).values({ userId: member.id, provider: "github", externalId: "gh-1", handle: "member" });
    const child = await makeUser(db, { invitedById: member.id });
    const { rows } = await listMembers(db, {});
    const by = (id: string) => rows.find((r) => r.id === id)!;
    expect(by(member.id).verified).toBe(true);
    expect(by(mod.id).verified).toBe(false);
    expect(by(child.id).inviter).toMatchObject({ verified: true });
    expect(by(member.id).inviter).toMatchObject({ verified: false });

    const { roots } = await getInviteTree(db);
    const flat = (nodes: typeof roots): typeof roots => nodes.flatMap((n) => [n, ...flat(n.children)]);
    expect(flat(roots).find((n) => n.id === member.id)?.verified).toBe(true);
    expect(flat(roots).find((n) => n.id === founder.id)?.verified).toBe(false);

    await grantSlots(db, founder.id, member.id, 1, "Verified builder");
    const [grant] = await listSlotGrants(db);
    expect(grant.member?.verified).toBe(true);
    expect(grant.grantedBy?.verified).toBe(false);
    expect((await lookupForGrant(db, member.handle))?.verified).toBe(true);
  });

  it("grants slots with a reason, keeps extra_slots in step, and audits", async () => {
    await expect(grantSlots(db, mod.id, member.id, 2, "good builder")).rejects.toMatchObject({ code: "forbidden" });
    await expect(grantSlots(db, founder.id, member.id, 2, "")).rejects.toMatchObject({ code: "invalid" });
    await expect(grantSlots(db, founder.id, member.id, 0, "nothing")).rejects.toMatchObject({ code: "invalid" });
    await expect(grantSlots(db, founder.id, member.id, 99, "too many")).rejects.toMatchObject({ code: "invalid" });
    await grantSlots(db, founder.id, member.id, 3, "Runs the robotics lab");
    expect((await getSlotSummary(db, member.id)).cap).toBe(13);
    await grantSlots(db, founder.id, member.id, -2, "Correction");
    expect((await getSlotSummary(db, member.id)).cap).toBe(11);
    const grants = await db.select().from(slotGrants).where(eq(slotGrants.userId, member.id));
    expect(grants.reduce((s, g) => s + g.delta, 0)).toBe(1);
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].extraSlots).toBe(1);
  });

  it("counts each member's held slots in the member list", async () => {
    await issueInvite(db, founder.id, { email: null, note: "" });
    await issueInvite(db, founder.id, { email: "someone@example.org", note: "" });
    const rows = (await listMembers(db, {})).rows;
    expect(rows.find((r) => r.id === founder.id)?.slots).toEqual({ cap: null, used: 2 }) // administrators are uncapped;
    expect(rows.find((r) => r.id === member.id)?.slots).toEqual({ cap: 10, used: 0 });
  });

  it("lists, searches and filters members", async () => {
    const all = await listMembers(db, {});
    expect(all.total).toBe(3);
    const found = await listMembers(db, { q: member.handle.toUpperCase() });
    expect(found.rows.map((r) => r.id)).toEqual([member.id]);
    expect(found.rows[0].inviter?.handle).toBe(founder.handle);
    expect((await listMembers(db, { role: "moderator" })).rows).toHaveLength(1);
    expect((await listMembers(db, { q: "100%_" })).rows).toHaveLength(0);
  });

  it("builds the invite tree from the administrators down", async () => {
    const grandchild = await makeUser(db, { invitedById: member.id });
    const { roots, total } = await getInviteTree(db);
    expect(total).toBe(4);
    const f = roots.find((r) => r.id === founder.id)!;
    expect(roots[0].role).toBe("founder");
    expect(f.descendants).toBe(2);
    expect(f.children[0].children[0].id).toBe(grandchild.id);
  });

  it("creates, edits and archives spaces; slug never changes", async () => {
    expect(slugify("Art & Code")).toBe("art-and-code");
    await expect(createSpace(db, mod.id, { name: "Climate" })).rejects.toMatchObject({ code: "forbidden" });
    const a = await createSpace(db, founder.id, { name: "Climate" });
    const b = await createSpace(db, founder.id, { name: "Climate" });
    expect([a.slug, b.slug]).toEqual(["climate", "climate-2"]);
    await updateSpace(db, founder.id, a.id, { name: "Climate and Energy", description: "Grids.", position: 5 });
    const [after] = await db.select().from(spaces).where(eq(spaces.id, a.id));
    expect(after).toMatchObject({ slug: "climate", name: "Climate and Energy", position: 5 });
    await setSpaceArchived(db, founder.id, a.id, true);
    expect((await db.select().from(spaces).where(eq(spaces.id, a.id)))[0].archivedAt).not.toBeNull();
    await expect(createSpace(db, founder.id, { name: "x" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("counts each space's own live entries and members", async () => {
    const a = await createSpace(db, founder.id, { name: "Systems" });
    const b = await createSpace(db, founder.id, { name: "Biology" });
    const row = (spaceId: string, over: Partial<typeof entries.$inferInsert> = {}) =>
      ({ kind: "note", authorId: member.id, spaceId, bodyMd: "x", bodyHtml: "<p>x</p>", tags: ["x"], ...over }) as typeof entries.$inferInsert;
    await db.insert(entries).values([row(a.id), row(a.id), row(a.id, { deletedAt: new Date() }), row(b.id)]);
    const counts = Object.fromEntries((await listAdminSpaces(db)).map((s) => [s.slug, s.entries]));
    expect(counts[a.slug]).toBe(2);
    expect(counts[b.slug]).toBe(1);
  });

  it("pages and filters the audit log", async () => {
    await createSpace(db, founder.id, { name: "Systems" });
    await grantSlots(db, founder.id, member.id, 1, "welcome");
    const all = await listAuditLog(db, {});
    expect(all.total).toBe(2);
    expect((await listAuditLog(db, { action: "space.*" })).rows.map((r) => r.action)).toEqual(["space.create"]);
    expect((await listAuditLog(db, { action: "slots.grant" })).rows[0].actor?.handle).toBe(founder.handle);
    expect((await listAuditLog(db, { page: 99 })).page).toBe(1);
  });

  it("reads the requested page, and clamps one past the end to the last page", async () => {
    const at = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, i));
    await db.insert(auditLog).values(Array.from({ length: 45 }, (_, i) => ({ actorId: founder.id, action: `bulk.${i}`, createdAt: at(i) })));
    const second = await listAuditLog(db, { action: "bulk.*", page: 2 });
    expect(second).toMatchObject({ total: 45, page: 2, pages: 2 });
    expect(second.rows.map((r) => r.action)).toEqual(["bulk.4", "bulk.3", "bulk.2", "bulk.1", "bulk.0"]);
    const past = await listAuditLog(db, { action: "bulk.*", page: 7 });
    expect(past.page).toBe(2);
    expect(past.rows.map((r) => r.id)).toEqual(second.rows.map((r) => r.id));
    expect((await listAuditLog(db, { action: "bulk.*", page: 1 })).rows[0].action).toBe("bulk.44");
  });

  it("resolves audit targets to names and links instead of short ids", async () => {
    const entry = await makeEntry(db, member.id, { title: "Hydroponics rig" });
    const comment = await makeComment(db, entry.id, member.id);
    const space = await createSpace(db, founder.id, { name: "Systems" });
    await db.insert(auditLog).values([
      { actorId: mod.id, action: "entry.hide", targetType: "entry", targetId: entry.id },
      { actorId: mod.id, action: "comment.hide", targetType: "comment", targetId: comment.id },
      { actorId: mod.id, action: "user.warn", targetType: "user", targetId: member.id },
      { actorId: mod.id, action: "upload.reject", targetType: "upload", targetId: crypto.randomUUID() },
      { actorId: mod.id, action: "odd.thing", targetType: "mystery", targetId: "not-a-uuid" },
    ]);
    const { rows } = await listAuditLog(db, {});
    const by = (a: string) => rows.find((r) => r.action === a)!.target!;
    expect(by("entry.hide")).toMatchObject({ label: "Hydroponics rig", href: `/e/${entry.id}` });
    expect(by("comment.hide")).toMatchObject({ label: "Comment", href: `/e/${entry.id}` });
    expect(by("user.warn")).toMatchObject({ label: member.legalName, href: `/mod/members/${member.handle}` });
    expect(by("space.create")).toMatchObject({ label: "Systems", href: "/admin/spaces" });
    expect(by("upload.reject")).toMatchObject({ label: "Image", href: null });
    expect(by("odd.thing")).toMatchObject({ label: "mystery not-a-uu", href: null });
    expect(space.id).toBeTruthy();
  });

  it("shows deleted accounts as former members and blocks changes to them", async () => {
    const gone = await makeUser(db, { status: "deleted", invitedById: founder.id });
    const { rows } = await listMembers(db, { status: "deleted" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: gone.id, legalName: "Former member", email: "", status: "deleted" });
    expect((await getInviteTree(db)).roots.find((r) => r.id === founder.id)!.children.find((c) => c.id === gone.id)?.legalName).toBe("Former member");
    await expect(setMemberRole(db, founder.id, gone.id, "moderator")).rejects.toMatchObject({ code: "invalid" });
    await expect(grantSlots(db, founder.id, gone.id, 1, "welcome back")).rejects.toMatchObject({ code: "invalid" });
  });
});
