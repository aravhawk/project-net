/**
 * Clean in-memory PGlite database with migrations applied, for service tests.
 *
 * Booting PGlite (a WASM Postgres) costs seconds, far more than the migrations, so a test file shares one instance
 * and every call resets it to the just-migrated state: all tables emptied and identity sequences restarted. Schema,
 * constraints and triggers are untouched (TRUNCATE does not fire row triggers). If the reset fails for any reason the
 * helper boots a fresh instance instead, so a broken test can never leak state into the next one.
 *
 * Vitest isolates modules per test file, so the cache below is never shared between files.
 */
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/lib/db/schema";
import type { Db } from "@/lib/db/core";

type Shared = { client: PGlite; db: Db; truncate: string };

let shared: Shared | null = null;

async function boot(): Promise<Shared> {
  // pg_trgm backs the substring search indexes (drizzle/0006); lib/db/core.ts loads it the same way.
  const client = new PGlite({ extensions: { pg_trgm } });
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: path.join(__dirname, "..", "drizzle") });
  // The migrations bookkeeping table lives in the `drizzle` schema, so `public` holds only application tables.
  const { rows } = await client.query<{ t: string }>(
    "select quote_ident(tablename) as t from pg_tables where schemaname = 'public' order by tablename",
  );
  return { client, db: db as unknown as Db, truncate: `truncate table ${rows.map((r) => r.t).join(", ")} restart identity cascade` };
}

export async function createTestDb(): Promise<Db> {
  if (shared) {
    try {
      await shared.client.exec(shared.truncate);
      return shared.db;
    } catch {
      await shared.client.close().catch(() => {});
      shared = null;
    }
  }
  shared = await boot();
  return shared.db;
}
