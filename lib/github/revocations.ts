import "server-only";
import { eq, sql } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db";
import { githubInstallations, githubRevocations } from "@/lib/db/schema";
import { getGithubClient, type GithubClient } from "./app";

const lockInstallation = (tx: Tx, id: number) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`github-installation:${id}`}, 0))`);

/**
 * With the member's row already locked, lock the affected installations in ID order. A revoker can remove the stored
 * connection while we wait, so read it again once we hold its lock.
 */
export async function lockMemberInstallation(tx: Tx, userId: string, incomingId?: number): Promise<number | null> {
  const read = () => tx.select({ id: githubInstallations.installationId }).from(githubInstallations).where(eq(githubInstallations.userId, userId));
  const [before] = await read();
  const ids = [before?.id, incomingId].filter((id) => id !== undefined);
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) await lockInstallation(tx, id);
  if (!before) return null;
  const [after] = await read();
  return after?.id ?? null;
}

/** Records that an installation must be removed from GitHub. The caller holds its installation lock. */
export async function queueRevocation(tx: Tx, installationId: number): Promise<void> {
  await tx.insert(githubRevocations).values({ installationId }).onConflictDoNothing();
}

/**
 * Asks GitHub to remove a queued installation and forgets it only once GitHub confirms or says it is already gone. A
 * failure leaves it queued for the next pass. Answers whether it is gone.
 */
export async function settleRevocation(db: Db, installationId: number, uninstall: (id: number) => Promise<unknown>): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockInstallation(tx, installationId);
    const [queued] = await tx.select({ id: githubRevocations.installationId }).from(githubRevocations).where(eq(githubRevocations.installationId, installationId));
    if (!queued) return true;
    try {
      await uninstall(installationId);
    } catch {
      console.error("GitHub installation removal failed; will retry", installationId);
      return false;
    }
    await tx.delete(githubInstallations).where(eq(githubInstallations.installationId, installationId));
    await tx.delete(githubRevocations).where(eq(githubRevocations.installationId, installationId));
    return true;
  });
}

/** The maintenance pass: every queued installation is tried again. */
export async function retryRevocations(db: Db, client: GithubClient | null = getGithubClient()): Promise<{ confirmed: number; pending: number }> {
  const queued = await db.select({ installationId: githubRevocations.installationId }).from(githubRevocations);
  if (!client) return { confirmed: 0, pending: queued.length };
  let confirmed = 0;
  for (const { installationId } of queued) if (await settleRevocation(db, installationId, (id) => client.uninstall(id))) confirmed += 1;
  return { confirmed, pending: queued.length - confirmed };
}
