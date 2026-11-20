import "server-only";
import type { PurgeDeps } from "@/lib/account/deletion";
import { deleteMemberApp } from "@/lib/agents/apps-client";
import { settleRun } from "@/lib/agents/scheduler";
import { getDb } from "@/lib/db";
import { deleteClerkUser } from "@/lib/auth/clerk-admin";
import { clerkEnabled } from "@/lib/env";
import { getGithubClient } from "@/lib/github/app";
import { purgeUploads } from "@/lib/media-purge";
import { storage } from "@/lib/storage";

/**
 * Real side effects for removing an account: object storage, the member apps and their saved source, the Cloudflare
 * cache and (with Clerk configured) the Clerk user. Used by the maintenance job and by an administrator deleting an account.
 */
export const accountPurgeDeps: PurgeDeps = {
  deleteObject: (key) => storage.del(key),
  deleteApp: (slug) => deleteMemberApp(slug),
  settleRun: async (runId) => settleRun(await getDb(), runId),
  purgeMedia: purgeUploads,
  uninstallGithub: async (installationId) => {
    const client = getGithubClient();
    if (!client) throw new Error("GitHub is not configured, so the installation stays queued for removal.");
    await client.uninstall(installationId);
  },
  // Already deleted (the member removed it in Clerk, or an earlier attempt got this far) counts as done.
  deleteIdentity: (identityId) => (clerkEnabled ? deleteClerkUser(identityId) : Promise.resolve()),
};
