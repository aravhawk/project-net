import { mkdirSync } from "node:fs";
import path from "node:path";
import type { NeonDatabase } from "drizzle-orm/neon-serverless";
import { isProductionRuntime } from "../env";
import * as schema from "./schema";

/**
 * Database access.
 * - Production / preview: Neon Postgres via the WebSocket Pool (supports interactive transactions + row locks).
 * - Local development and tests: PGlite (in-process Postgres) persisted under .data/pglite when DATABASE_URL is unset.
 * Both expose the same Drizzle Postgres API; the type is normalised to the Neon flavour.
 *
 * In production runtime (see isProductionRuntime in lib/env.ts) a missing DATABASE_URL is a hard error: the app must
 * never quietly fall back to an ephemeral local database on a serverless filesystem, where every member's data would
 * vanish with the instance. Local `next build` / CI without secrets is not production runtime and still works.
 */
export type Db = NeonDatabase<typeof schema>;
/** A transaction handle (same query API as Db). */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

const g = globalThis as unknown as { __pnDb?: Promise<Db> };

/**
 * Neon pool sizing for Netlify Functions.
 *
 * Netlify Functions run on AWS Lambda: one function instance serves one request at a time, and Netlify adds instances
 * for concurrency. This module-level pool (kept on globalThis, so it survives warm invocations and hot reloads) is
 * therefore used by one request at a time, and its size only bounds how many queries that request runs in parallel
 * (Promise.all over a page's data). The default of 5 covers the widest pages; total connections are roughly
 * instances x POOL_MAX, so use Neon's pooled connection string (the "-pooler" host, PgBouncer in transaction mode) and
 * let it share a small number of real Postgres connections. Interactive transactions and SELECT ... FOR UPDATE (invite
 * slots) pin a pooled connection for their duration, which this setup supports.
 *
 * - idleTimeoutMillis: an instance is frozen between requests. Short idle timeouts mean it holds few or no idle
 *   sockets when that happens, so a thawed instance rarely finds half-dead connections.
 * - maxLifetimeSeconds: recycles long-lived sockets so a server-side restart or a pooler rotation cannot leave
 *   stale connections in a warm instance forever.
 * - connectionTimeoutMillis: fail a request in a bounded time when Neon is unreachable or the pool is exhausted,
 *   instead of queueing until the function times out.
 * - An 'error' listener is required: without one, a connection that dies while idle emits an unhandled error event
 *   and crashes the whole instance, taking in-flight requests with it.
 */
const POOL_MAX = Math.min(Math.max(Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10) || 5, 1), 50);

async function create(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    const pool = new Pool({
      connectionString: url,
      max: POOL_MAX,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      maxLifetimeSeconds: 300,
    });
    pool.on("error", (err: Error) => {
      console.error("database pool: idle client error", err.message);
    });
    return drizzle({ client: pool, schema });
  }
  if (isProductionRuntime) {
    throw new Error(
      "DATABASE_URL is not set. Production never falls back to the local development database. " +
        "Set DATABASE_URL to the Neon pooled connection string and run `pnpm db:migrate`.",
    );
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { pg_trgm } = await import("@electric-sql/pglite/contrib/pg_trgm");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const dataDir = process.env.PGLITE_DIR ?? path.join(process.cwd(), ".data", "pglite");
  if (dataDir !== "memory") mkdirSync(path.dirname(dataDir), { recursive: true });
  // pg_trgm backs the substring search indexes (drizzle/0006); Neon has it built in.
  const extensions = { pg_trgm };
  const client = dataDir === "memory" ? new PGlite({ extensions }) : new PGlite(dataDir, { extensions });
  const db = drizzle({ client, schema });
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  return db as unknown as Db;
}

export function getDb(): Promise<Db> {
  g.__pnDb ??= create().catch((err) => {
    g.__pnDb = undefined;
    throw err;
  });
  return g.__pnDb;
}

export { schema };
