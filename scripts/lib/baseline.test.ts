import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { baselineJournal, type Sql } from "./baseline";

/** Migrations need pg_trgm, which PGlite loads only when asked (as lib/db/core.ts does). */
const newDb = () => new PGlite({ extensions: { pg_trgm } });
const sqlFor = (db: PGlite): Sql => async (q) => (await db.query(q)).rows as Record<string, unknown>[];
const FULL = path.resolve("drizzle");

/** A copy of the migrations folder cut off after `count` migrations, to stand in for an older database. */
function truncatedFolder(count: number): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pn-migrations-"));
  fs.mkdirSync(path.join(dir, "meta"));
  const journal = JSON.parse(fs.readFileSync(path.join(FULL, "meta", "_journal.json"), "utf8"));
  journal.entries = journal.entries.slice(0, count);
  fs.writeFileSync(path.join(dir, "meta", "_journal.json"), JSON.stringify(journal));
  for (const e of journal.entries) fs.copyFileSync(path.join(FULL, `${e.tag}.sql`), path.join(dir, `${e.tag}.sql`));
  return dir;
}

async function journalRows(db: PGlite) {
  return Number(((await db.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0] as { n: number }).n);
}

describe("baselineJournal", () => {
  it("does nothing on a fresh database", async () => {
    const db = newDb();
    expect(await baselineJournal(sqlFor(db), FULL)).toBeNull();
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    expect(await journalRows(db)).toBe(18);
  });

  it("does nothing when Drizzle already has a journal", async () => {
    const db = newDb();
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    expect(await baselineJournal(sqlFor(db), FULL)).toBeNull();
  });

  it("records a current schema that has no journal, so migrate only applies what is missing", async () => {
    const db = newDb();
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    await db.exec('drop table "drizzle"."__drizzle_migrations"');
    expect(await baselineJournal(sqlFor(db), FULL)).toBe("0017_sandbox_limits_verified");
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL }); // would throw on 0000 if replayed
    expect(await journalRows(db)).toBe(1); // only the baseline row: every migration was already in place
  });

  it("baselines an older schema at the newest migration present, and migrate brings it up to date", async () => {
    const db = newDb();
    await migrate(drizzle({ client: db }), { migrationsFolder: truncatedFolder(3) }); // through 0002
    await db.exec('drop table "drizzle"."__drizzle_migrations"');
    expect(await baselineJournal(sqlFor(db), FULL)).toBe("0002_completeness");
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    const fn = (await db.query("select prosrc from pg_proc where proname = 'pn_enforce_invite_cap'")).rows[0] as { prosrc: string };
    expect(fn.prosrc).toContain("founder"); // 0003 ran
    expect(await journalRows(db)).toBe(16); // baseline row, 0003 to 0017
  });

  it("does not count 0010 as applied from 0009's structure, so its cleanup still runs", async () => {
    const db = newDb();
    await migrate(drizzle({ client: db }), { migrationsFolder: truncatedFolder(10) }); // through 0009
    await db.exec(
      `insert into users (email, handle, legal_name, status, identity_id) values ('gone@example.org', 'gone_leaf', 'Gone Leaf', 'deleted', 'dev:gone')`,
    );
    await db.exec('drop table "drizzle"."__drizzle_migrations"');
    expect(await baselineJournal(sqlFor(db), FULL)).toBe("0009_invite_reset");
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    expect((await db.query("select id from users where handle = 'gone_leaf'")).rows).toHaveLength(0);
    expect(await journalRows(db)).toBe(9); // baseline row, 0010 to 0017
  });

  it("activates members left pending when 0004 runs", async () => {
    const db = newDb();
    await migrate(drizzle({ client: db }), { migrationsFolder: truncatedFolder(4) }); // through 0003
    await db.exec(
      `insert into users (email, handle, legal_name, status, identity_id) values ('p@example.org', 'pending_p', 'Pending P', 'pending_verification', 'dev:p')`,
    );
    await migrate(drizzle({ client: db }), { migrationsFolder: FULL });
    const row = (await db.query("select status, activated_at from users where handle = 'pending_p'")).rows[0] as { status: string; activated_at: unknown };
    expect(row.status).toBe("active");
    expect(row.activated_at).not.toBeNull();
  });
});
