import { mkdirSync } from "node:fs";
import path from "node:path";
import type { NeonDatabase } from "drizzle-orm/neon-serverless";
import * as schema from "./schema";

/**
 * Database access.
 * - Production / preview: Neon Postgres via the WebSocket Pool (supports interactive transactions + row locks).
 * - Local development and tests: PGlite (in-process Postgres) persisted under .data/pglite when DATABASE_URL is unset.
 * Both expose the same Drizzle Postgres API; the type is normalised to the Neon flavour.
 */
export type Db = NeonDatabase<typeof schema>;
/** A transaction handle (same query API as Db). */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

const g = globalThis as unknown as { __pnDb?: Promise<Db> };

async function create(): Promise<Db> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const { Pool } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-serverless");
    return drizzle({ client: new Pool({ connectionString: url }), schema });
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const { migrate } = await import("drizzle-orm/pglite/migrator");
  const dataDir = process.env.PGLITE_DIR ?? path.join(process.cwd(), ".data", "pglite");
  if (dataDir !== "memory") mkdirSync(path.dirname(dataDir), { recursive: true });
  const client = dataDir === "memory" ? new PGlite() : new PGlite(dataDir);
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
