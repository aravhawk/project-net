import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db";
import {
  auditLog,
  blocks,
  comments,
  entries,
  entryCollaborators,
  notifications,
  projectWatches,
  rateLimits,
  spaces,
  uploads,
  users,
} from "@/lib/db/schema";

const screen = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/lib/identity/screening", () => ({ screenText: (t: string) => screen.fn(t) }));

import { acceptAnswer, addCollaborator, createEntry, deleteEntry, findBacklinkIds, removeCollaborator, updateEntry } from "./service";
import { createComment } from "@/lib/comments/service";
import { setWatch } from "./watch";
import { FieldError } from "./validation";

let db: Db;
let ada: { id: string; role: "member" | "outreach" | "founder" | "moderator" };
let grace: typeof ada;
let linus: typeof ada;
let mod: typeof ada;
let spaceId: string;

async function mkUser(handle: string, role: "member" | "outreach" | "moderator" | "founder" = "member") {
  const [u] = await db
    .insert(users)
    .values({ email: `${handle}@example.com`, handle, legalName: handle.toUpperCase(), status: "active", role })
    .returning({ id: users.id, role: users.role });
  return u;
}

const project = (over: Record<string, unknown> = {}) => ({
  kind: "project",
  spaceId,
  title: "Tide table",
  summary: "A small tide predictor.",
  projectStatus: "building",
  body: "Hello **world**",
  ...over,
});

/** One migrated database per file; each test starts from empty tables. */
async function resetTables() {
  const res = await db.execute(sql`select tablename from pg_tables where schemaname = 'public'`);
  const names = (res.rows as { tablename: string }[]).map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} restart identity cascade`));
}

beforeAll(async () => {
  db = await createTestDb();
}, 120_000);

beforeEach(async () => {
  await resetTables();
  screen.fn.mockReset().mockReturnValue({ severity: "clean", matches: [] });
  ada = await mkUser("ada");
  grace = await mkUser("grace");
  linus = await mkUser("linus");
  mod = await mkUser("modmod", "moderator");
  const [s] = await db.insert(spaces).values({ slug: "systems", name: "Systems" }).returning({ id: spaces.id });
  spaceId = s.id;
});

describe("createEntry", () => {
  it("creates a project, renders markdown and auto-watches it", async () => {
    const { id } = await createEntry(db, ada, project());
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.kind).toBe("project");
    expect(row.bodyHtml).toContain("<strong>world</strong>");
    expect(row.projectStatus).toBe("building");
    const watches = await db.select().from(projectWatches).where(eq(projectWatches.entryId, id));
    expect(watches.map((w) => w.userId)).toEqual([ada.id]);
  });

  it("validates per kind and reports field errors", async () => {
    await expect(createEntry(db, ada, project({ title: "" }))).rejects.toBeInstanceOf(FieldError);
    await expect(createEntry(db, ada, project({ summary: "x".repeat(281) }))).rejects.toThrow(/summary/i);
    await expect(createEntry(db, ada, project({ links: Array.from({ length: 7 }, (_, i) => ({ label: `l${i}`, url: "https://a.test" })) }))).rejects.toThrow(/at most 6/);
    await expect(createEntry(db, ada, project({ links: [{ label: "x", url: "http://a.test" }] }))).rejects.toThrow(/https/);
    await expect(createEntry(db, ada, project({ links: [{ label: "x", url: "javascript:alert(1)" }] }))).rejects.toThrow(/https/);
    await expect(createEntry(db, ada, project({ tags: ["a", "b", "c", "d", "e", "f"] }))).rejects.toThrow(/at most 5/);
    await expect(createEntry(db, ada, project({ tags: ["bad tag!"] }))).rejects.toThrow(/lowercase/);
    await expect(createEntry(db, ada, project({ spaceId: "nope" }))).rejects.toBeInstanceOf(FieldError);
  });

  it("normalizes tags", async () => {
    const { id } = await createEntry(db, ada, project({ tags: ["#Rust", "rust", "Machine Learning"] }));
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.tags).toEqual(["rust", "machine-learning"]);
  });

  it("requires a non-archived space", async () => {
    const [s] = await db.insert(spaces).values({ slug: "old", name: "Old", archivedAt: new Date() }).returning({ id: spaces.id });
    await expect(createEntry(db, ada, project({ spaceId: s.id }))).rejects.toThrow(/active space/);
  });

  it("creates research, ask and note entries", async () => {
    const r = await createEntry(db, ada, {
      kind: "research",
      spaceId,
      title: "On tides",
      summary: "Abstract.",
      links: [{ label: "arXiv", url: "https://arxiv.org/abs/1234.5678" }],
      body: "",
    });
    const a = await createEntry(db, ada, { kind: "ask", spaceId, title: "How do I?", body: "Details" });
    const n = await createEntry(db, ada, { kind: "note", spaceId, tags: ["tides"], body: "Short thought" });
    expect(new Set([r.id, a.id, n.id]).size).toBe(3);
  });

  it("enforces note limits", async () => {
    await expect(createEntry(db, ada, { kind: "note", spaceId, tags: [], body: "x" })).rejects.toThrow(/at least one tag/i);
    await expect(createEntry(db, ada, { kind: "note", spaceId, tags: ["a"], body: "x".repeat(501) })).rejects.toThrow(/500/);
  });

  it("requires ask and research fields", async () => {
    await expect(createEntry(db, ada, { kind: "ask", spaceId, title: "q", body: "" })).rejects.toBeInstanceOf(FieldError);
    await expect(createEntry(db, ada, { kind: "research", spaceId, title: "t", summary: "", body: "" })).rejects.toBeInstanceOf(FieldError);
  });

  it("rejects a cover that is not the author's own upload", async () => {
    const [up] = await db
      .insert(uploads)
      .values({ ownerId: grace.id, purpose: "cover", storageKey: "k", mime: "image/png", bytes: 1 })
      .returning({ id: uploads.id });
    await expect(createEntry(db, ada, project({ coverUploadId: up.id }))).rejects.toThrow(/cover/i);
    const [mine] = await db
      .insert(uploads)
      .values({ ownerId: ada.id, purpose: "cover", storageKey: "k2", mime: "image/png", bytes: 1 })
      .returning({ id: uploads.id });
    await expect(createEntry(db, ada, project({ coverUploadId: mine.id }))).resolves.toBeTruthy();
  });

  it("blocks severe text and publishes ambiguous text with an audit record", async () => {
    screen.fn.mockReturnValueOnce({ severity: "severe", matches: ["x"] });
    await expect(createEntry(db, ada, project())).rejects.toThrow(/community guidelines/);
    expect(await db.select().from(entries)).toHaveLength(0);

    screen.fn.mockReturnValueOnce({ severity: "review", matches: ["maybe"] });
    const { id } = await createEntry(db, ada, project());
    const log = await db.select().from(auditLog).where(eq(auditLog.action, "entry.screen_review"));
    expect(log).toHaveLength(1);
    expect(log[0].targetId).toBe(id);
  });

  it("rate limits at 10 entries per day", async () => {
    for (let i = 0; i < 10; i++) await createEntry(db, ada, { kind: "note", spaceId, tags: ["t"], body: `n${i}` });
    await expect(createEntry(db, ada, { kind: "note", spaceId, tags: ["t"], body: "n11" })).rejects.toThrow(/limit/i);
    expect((await db.select().from(rateLimits)).length).toBe(1);
  });

  it("notifies mentioned members and skips blocked ones and the author", async () => {
    await db.insert(blocks).values({ userId: linus.id, blockedId: ada.id });
    const { id } = await createEntry(db, ada, { kind: "note", spaceId, tags: ["t"], body: "cc @grace @linus @ada @nobodyhere" });
    const rows = await db.select().from(notifications).where(eq(notifications.entryId, id));
    expect(rows.map((r) => [r.userId, r.type])).toEqual([[grace.id, "mention"]]);
  });
});

describe("updates", () => {
  it("inherits the project's space and notifies watchers, once", async () => {
    const [other] = await db.insert(spaces).values({ slug: "bio", name: "Bio" }).returning({ id: spaces.id });
    const { id: pid } = await createEntry(db, ada, project({ spaceId: other.id }));
    await setWatch(db, grace.id, pid, true);
    await setWatch(db, linus.id, pid, true);
    const { id } = await createEntry(db, ada, { kind: "update", parentId: pid, spaceId, body: "Progress, cc @grace" });
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.spaceId).toBe(other.id);
    expect(row.parentId).toBe(pid);
    const notes = await db.select().from(notifications).where(eq(notifications.entryId, id));
    const byUser = Object.fromEntries(notes.map((n) => [n.userId, n.type]));
    expect(byUser).toEqual({ [grace.id]: "mention", [linus.id]: "project_update" });
  });

  it("only owners and collaborators may post updates", async () => {
    const { id: pid } = await createEntry(db, ada, project());
    await expect(createEntry(db, grace, { kind: "update", parentId: pid, body: "hi" })).rejects.toThrow(/owner and collaborators/);
    await addCollaborator(db, ada, pid, "@Grace");
    await expect(createEntry(db, grace, { kind: "update", parentId: pid, body: "hi" })).resolves.toBeTruthy();
  });

  it("requires a body and a project parent", async () => {
    const { id: pid } = await createEntry(db, ada, project());
    await expect(createEntry(db, ada, { kind: "update", parentId: pid, body: " " })).rejects.toBeInstanceOf(FieldError);
    const { id: nid } = await createEntry(db, ada, { kind: "note", spaceId, tags: ["t"], body: "x" });
    await expect(createEntry(db, ada, { kind: "update", parentId: nid, body: "hi" })).rejects.toThrow(/project/);
  });
});

describe("updateEntry and deleteEntry", () => {
  it("lets only the author edit, sets edited_at, keeps kind", async () => {
    const { id } = await createEntry(db, ada, project());
    await expect(updateEntry(db, grace, id, project({ title: "Hijack" }))).rejects.toThrow(/author/);
    await updateEntry(db, ada, id, { ...project({ title: "Renamed", body: "New @linus" }), kind: "note" });
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.title).toBe("Renamed");
    expect(row.kind).toBe("project");
    expect(row.editedAt).toBeInstanceOf(Date);
    expect(row.bodyHtml).toContain("/u/linus");
    const n = await db.select().from(notifications).where(and(eq(notifications.entryId, id), eq(notifications.userId, linus.id)));
    expect(n).toHaveLength(1);
    // Editing again does not re-notify an existing mention.
    await updateEntry(db, ada, id, project({ title: "Renamed again", body: "New @linus" }));
    expect(await db.select().from(notifications).where(and(eq(notifications.entryId, id), eq(notifications.userId, linus.id)))).toHaveLength(1);
  });

  it("moves child updates when a project changes space", async () => {
    const { id: pid } = await createEntry(db, ada, project());
    const { id: uid } = await createEntry(db, ada, { kind: "update", parentId: pid, body: "u" });
    const [other] = await db.insert(spaces).values({ slug: "bio", name: "Bio" }).returning({ id: spaces.id });
    await updateEntry(db, ada, pid, project({ spaceId: other.id }));
    const [child] = await db.select().from(entries).where(eq(entries.id, uid));
    expect(child.spaceId).toBe(other.id);
  });

  it("lets a moderator delete a member's work but not an administrator's or another moderator's, while anyone may delete their own (#10)", async () => {
    const root = await mkUser("root", "founder");
    const other = await mkUser("othermod", "moderator");
    const rootEntry = await createEntry(db, root, project());
    const otherEntry = await createEntry(db, other, project());
    await expect(deleteEntry(db, mod, rootEntry.id)).rejects.toThrow(/administrator/);
    await expect(deleteEntry(db, mod, otherEntry.id)).rejects.toThrow(/administrator/);
    expect((await db.select().from(entries).where(eq(entries.id, rootEntry.id)))[0].deletedAt).toBeNull();
    await deleteEntry(db, root, otherEntry.id);
    await deleteEntry(db, other, (await createEntry(db, other, project())).id);
    await deleteEntry(db, root, rootEntry.id);
  });

  it("soft deletes by the author or staff only", async () => {
    const { id } = await createEntry(db, ada, project());
    await expect(deleteEntry(db, grace, id)).rejects.toThrow(/author/);
    await deleteEntry(db, mod, id);
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "entry.delete_staff"))).length).toBe(1);
    await expect(deleteEntry(db, ada, id)).rejects.toThrow(/no longer available/);
    await expect(updateEntry(db, ada, id, project())).rejects.toThrow(/no longer available/);
  });
});

describe("collaborators", () => {
  it("adds, notifies, watches and removes", async () => {
    const { id } = await createEntry(db, ada, project());
    await expect(addCollaborator(db, grace, id, "linus")).rejects.toThrow(/owner/);
    await expect(addCollaborator(db, ada, id, "ada")).rejects.toThrow(/already own/);
    await expect(addCollaborator(db, ada, id, "ghost")).rejects.toThrow(/No active member/);
    await addCollaborator(db, ada, id, "grace");
    await expect(addCollaborator(db, ada, id, "grace")).rejects.toThrow(/already/);
    const n = await db.select().from(notifications).where(eq(notifications.userId, grace.id));
    expect(n.map((x) => x.type)).toEqual(["collaborator_added"]);
    expect(await db.select().from(projectWatches).where(eq(projectWatches.userId, grace.id))).toHaveLength(1);
    await expect(removeCollaborator(db, linus, id, grace.id)).rejects.toThrow(/owner/);
    await removeCollaborator(db, ada, id, grace.id);
    expect(await db.select().from(entryCollaborators)).toHaveLength(0);
  });

  it("does not let blocked members be added", async () => {
    const { id } = await createEntry(db, ada, project());
    await db.insert(blocks).values({ userId: grace.id, blockedId: ada.id });
    await expect(addCollaborator(db, ada, id, "grace")).rejects.toThrow(/No active member/);
  });
});

describe("acceptAnswer", () => {
  it("lets the asker accept someone else's comment and notifies them", async () => {
    const { id } = await createEntry(db, ada, { kind: "ask", spaceId, title: "How?", body: "Please" });
    const { id: cid } = await createComment(db, grace, { entryId: id, body: "Like this" });
    const { id: own } = await createComment(db, ada, { entryId: id, body: "Self" });
    await expect(acceptAnswer(db, grace, id, cid)).rejects.toThrow(/author/);
    await expect(acceptAnswer(db, ada, id, own)).rejects.toThrow(/own comment/);
    await acceptAnswer(db, ada, id, cid);
    const [row] = await db.select().from(entries).where(eq(entries.id, id));
    expect(row.acceptedCommentId).toBe(cid);
    expect((await db.select().from(notifications).where(eq(notifications.type, "answer_accepted"))).map((n) => n.userId)).toEqual([grace.id]);
    await acceptAnswer(db, ada, id, null);
    const [cleared] = await db.select().from(entries).where(eq(entries.id, id));
    expect(cleared.acceptedCommentId).toBeNull();
  });

  it("is only for ask entries", async () => {
    const { id } = await createEntry(db, ada, project());
    await expect(acceptAnswer(db, ada, id, null)).rejects.toThrow(/questions/);
  });

  it("clears when the accepted comment disappears", async () => {
    const { id } = await createEntry(db, ada, { kind: "ask", spaceId, title: "How?", body: "Please" });
    const { id: cid } = await createComment(db, grace, { entryId: id, body: "Like this" });
    await acceptAnswer(db, ada, id, cid);
    await db.update(comments).set({ deletedAt: new Date() }).where(eq(comments.id, cid));
    await expect(acceptAnswer(db, ada, id, cid)).rejects.toThrow(/no longer available/);
  });
});

describe("backlinks", () => {
  it("finds entries whose body links to the entry", async () => {
    const { id } = await createEntry(db, ada, project());
    const { id: n } = await createEntry(db, grace, { kind: "note", spaceId, tags: ["t"], body: `see /e/${id}` });
    await createEntry(db, grace, { kind: "note", spaceId, tags: ["t"], body: "unrelated" });
    expect(await findBacklinkIds(db, id)).toEqual([n]);
  });

  it("matches what a case-insensitive body search for /e/<id> matched: any case, full URLs, deeper paths", async () => {
    const { id } = await createEntry(db, ada, project());
    const { id: other } = await createEntry(db, ada, project({ title: "Other" }));
    const at = (h: number) => new Date(Date.now() - h * 3600_000);
    const note = async (body: string, h: number) => {
      const [row] = await db
        .insert(entries)
        .values({ kind: "note", authorId: grace.id, spaceId, bodyMd: body, publishedAt: at(h) })
        .returning({ id: entries.id });
      return row.id;
    };
    const upper = await note(`See /E/${id.toUpperCase()} for the design.`, 1);
    const url = await note(`[tide](https://theprojectnet.com/e/${id}/edit) and /e/${other}`, 2);
    await note(`Only /e/${other} and /e/not-a-uuid and e/${id} without the slash`, 3);
    await note(`/e/${id.slice(0, 35)}`, 4); // one character short
    await db.insert(entries).values({ kind: "note", authorId: grace.id, spaceId, bodyMd: `/e/${id}`, deletedAt: new Date() });
    expect(await findBacklinkIds(db, id)).toEqual([upper, url]);
    const viaBodySearch = await db.execute<{ id: string }>(
      sql`select id from entries where id <> ${id} and deleted_at is null and body_md ilike ${`%/e/${id}%`} order by published_at desc`,
    );
    expect(viaBodySearch.rows.map((r) => r.id)).toEqual([upper, url]);
    expect(await findBacklinkIds(db, id.toUpperCase())).toEqual([upper, url]);
    expect(await findBacklinkIds(db, other)).toContain(url);

    // Editing the body keeps the links current.
    await db.update(entries).set({ bodyMd: "No links any more" }).where(eq(entries.id, upper));
    expect(await findBacklinkIds(db, id)).toEqual([url]);
  });
});
