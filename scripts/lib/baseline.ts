import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** Runs one SQL string and returns its rows. A `pg` Pool, a PGlite client or a Neon pool all fit with a one line wrapper. */
export type Sql = (query: string) => Promise<Record<string, unknown>[]>;

const TERMS_COLUMN =
  "select column_name as t from information_schema.columns where table_name = 'users' and column_name = 'terms_accepted_at'";

/**
 * Probes for what each migration leaves behind, in journal order. Used only when a database has our tables but no
 * Drizzle journal rows (it was set up outside `drizzle-kit migrate`). Add a probe when a migration adds structure that
 * later migrations rely on; data-only migrations need none.
 */
const PROBES: ((sql: Sql) => Promise<boolean>)[] = [
  async (sql) => exists(sql, "select to_regclass('public.users') as t"),
  async (sql) => exists(sql, "select to_regproc('pn_enforce_invite_cap') as t"),
  async (sql) => exists(sql, "select to_regclass('public.collections') as t"),
  async (sql) => {
    const rows = await sql("select prosrc from pg_proc where proname = 'pn_enforce_invite_cap'");
    return typeof rows[0]?.prosrc === "string" && (rows[0].prosrc as string).includes("founder");
  },
  // 0004 only changed data and left nothing to probe, so it counts as applied when its successor's structure is there.
  async (sql) => exists(sql, TERMS_COLUMN),
  async (sql) => exists(sql, TERMS_COLUMN),
  async (sql) => exists(sql, "select to_regproc('pn_entry_links') as t"),
  async (sql) => exists(sql, "select to_regclass('public.push_subscriptions') as t"),
  async (sql) =>
    exists(sql, "select e.enumlabel as t from pg_enum e join pg_type y on y.oid = e.enumtypid where y.typname = 'role' and e.enumlabel = 'outreach'"),
  async (sql) => exists(sql, "select column_name as t from information_schema.columns where table_name = 'users' and column_name = 'invite_reset_at'"),
  // 0010 only deleted rows and left no structure. Its predecessor's structure is no evidence that it ran, so it counts as
  // applied only when a later migration's structure is there; otherwise it runs, which is safe because it is idempotent.
  async (sql) => exists(sql, "select to_regclass('public.agent_runs') as t"),
  async (sql) => exists(sql, "select to_regclass('public.agent_runs') as t"),
  async (sql) => exists(sql, "select to_regclass('public.remixes') as t"),
  async (sql) => exists(sql, "select to_regclass('public.github_installations') as t"),
  async (sql) => exists(sql, "select to_regclass('public.build_weekends') as t"),
  async (sql) => exists(sql, "select to_regclass('public.reserve_grants') as t"),
  async (sql) => exists(sql, "select to_regclass('public.app_slugs') as t"),
  async (sql) => exists(sql, "select column_name as t from information_schema.columns where table_name = 'agent_sandboxes' and column_name = 'limits_verified'"),
  async (sql) => exists(sql, "select column_name as t from information_schema.columns where table_name = 'agent_runs' and column_name = 'deleting_at'"),
  async (sql) => exists(sql, "select to_regclass('public.agent_authorizations') as t"),
  async (sql) => exists(sql, "select column_name as t from information_schema.columns where table_name = 'agent_event_batches' and column_name = 'claim'"),
  async (sql) => exists(sql, "select column_name as t from information_schema.columns where table_name = 'users' and column_name = 'purge_failed_at'"),
];

async function exists(sql: Sql, query: string): Promise<boolean> {
  return (await sql(query))[0]?.t != null;
}

/**
 * If the database already has our schema but Drizzle has recorded no migrations, record the ones that are already in
 * place so `migrate` applies only what is missing instead of replaying `0000_init` into existing tables. Drizzle only
 * compares the newest recorded timestamp, so one journal row for the newest migration already present is enough.
 * Returns the tag it baselined at, or null when nothing was needed.
 */
export async function baselineJournal(sql: Sql, migrationsFolder: string): Promise<string | null> {
  const journalTable = await exists(sql, "select to_regclass('drizzle.__drizzle_migrations') as t");
  if (journalTable) {
    const [{ n }] = (await sql("select count(*)::int as n from drizzle.__drizzle_migrations")) as { n: number }[];
    if (n > 0) return null;
  }
  if (!(await exists(sql, "select to_regclass('public.users') as t"))) return null; // a fresh database

  let newest = -1;
  for (let i = 0; i < PROBES.length; i++) {
    if (!(await PROBES[i](sql))) break;
    newest = i;
  }
  if (newest < 0) return null;

  const journal = JSON.parse(fs.readFileSync(path.join(migrationsFolder, "meta", "_journal.json"), "utf8")) as {
    entries: { tag: string; when: number }[];
  };
  const entry = journal.entries[newest];
  const hash = crypto.createHash("sha256").update(fs.readFileSync(path.join(migrationsFolder, `${entry.tag}.sql`), "utf8")).digest("hex");
  await sql('create schema if not exists "drizzle"');
  await sql('create table if not exists "drizzle"."__drizzle_migrations" (id serial primary key, hash text not null, created_at bigint)');
  await sql(`insert into "drizzle"."__drizzle_migrations" (hash, created_at) values ('${hash}', ${entry.when})`);
  return entry.tag;
}
