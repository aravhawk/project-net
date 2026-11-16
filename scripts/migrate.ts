/**
 * Apply migrations to DATABASE_URL (Neon). Usage: pnpm db:migrate
 *
 * Also runs at the start of every Netlify production build (netlify.toml), so the database is never behind the code.
 * If the database was set up outside Drizzle's journal, what is already in place is recorded first (scripts/lib/baseline.ts).
 * Set PN_SKIP_MIGRATE=1 to skip (an escape hatch for the build, not for normal use).
 */
import { Pool } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { baselineJournal } from "./lib/baseline";

async function main() {
  if (process.env.PN_SKIP_MIGRATE === "1") {
    console.log("PN_SKIP_MIGRATE=1: skipping migrations.");
    return;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set. Local PGlite migrates automatically on first use.");
    process.exit(1);
  }
  const pool = new Pool({ connectionString: url });
  try {
    const baselined = await baselineJournal(async (q) => (await pool.query(q)).rows, "drizzle");
    if (baselined) console.log(`Database already had the schema through ${baselined}; recorded it in the migration journal.`);
    await migrate(drizzle({ client: pool }), { migrationsFolder: "drizzle" });
    console.log("Migrations applied.");
  } finally {
    await pool.end();
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
