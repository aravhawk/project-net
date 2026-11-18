import "./load-env";
import { getDb } from "../lib/db/core";
import { pruneLeafTombstones } from "../lib/account/deletion";

/**
 * Remove "Former member" rows that nobody was invited by, left over from deletions made before those rows were erased.
 * Each one goes with the invitation it joined with, which returns its inviter's slot, and a tombstone above it goes too
 * once nobody is left below. Tombstones that still have members under them are kept. Safe to run again.
 *
 *   pnpm tombstones:prune
 */
async function main() {
  const removed = await pruneLeafTombstones(await getDb());
  console.log(`Removed ${removed} former member ${removed === 1 ? "row" : "rows"}.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
