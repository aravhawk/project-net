import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import type { Db } from "@/lib/db/core";

/**
 * Lists read their rows straight from an index in the order they are shown, which only works when the index's
 * column order, direction and null placement match the query's ORDER BY (a query's `desc` is NULLS FIRST). These
 * plans are checked with sorts and sequential scans priced out, so a mismatch shows up as a Sort node even on an
 * empty table.
 */
let db: Db;
const id = "00000000-0000-4000-8000-000000000000";

beforeAll(async () => {
  db = await createTestDb();
});

async function plan(query: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local enable_seqscan = off`);
    await tx.execute(sql`set local enable_sort = off`);
    await tx.execute(sql`set local enable_bitmapscan = off`);
    const res = await tx.execute<{ "QUERY PLAN": string }>(sql.raw(`explain ${query}`));
    return res.rows.map((r) => r["QUERY PLAN"]).join("\n");
  });
}

const ordered: [string, string][] = [
  ["entries_published_idx", `select id from entries order by published_at desc, id asc limit 21`],
  ["entries_author_idx", `select id from entries where author_id = '${id}' order by published_at desc, id asc limit 21`],
  ["entries_space_idx", `select id from entries where space_id = '${id}' order by published_at desc, id asc limit 21`],
  ["entries_parent_idx", `select id from entries where parent_id = '${id}' order by published_at desc, id asc limit 50`],
  ["notifications_user_idx", `select id from notifications where user_id = '${id}' order by created_at desc, id asc limit 41`],
  ["bookmarks_user_created_idx", `select entry_id from bookmarks where user_id = '${id}' order by created_at desc, entry_id asc limit 21`],
  ["collections_owner_idx", `select id from collections where owner_id = '${id}' order by updated_at desc, id desc`],
  ["audit_log_created_idx", `select id from audit_log order by created_at desc, id desc limit 50`],
  ["users_activated_idx", `select id from users where activated_at is not null order by activated_at desc, id asc limit 5`],
];

describe("index order", () => {
  it.each(ordered)("%s serves its list without a sort", async (index, query) => {
    const p = await plan(query);
    expect(p).toContain(index);
    expect(p).not.toMatch(/\bSort\b/);
  });

  it("counts unread notifications from the partial index", async () => {
    const p = await plan(`select count(*) from notifications where user_id = '${id}' and read_at is null`);
    expect(p).toContain("notifications_unread_idx");
  });
});
