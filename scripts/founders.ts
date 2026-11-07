import "./load-env";
import { getDb } from "../lib/db/core";
import { ensureLaunchSpaces, findOrCreateClerkUser, joinSpaces, readFounderSpecs, upsertFounder } from "./lib/provision";

/**
 * Create or update the co-founders and the launch spaces. Safe to run again.
 *
 *   FOUNDER_1_EMAIL, FOUNDER_1_NAME, FOUNDER_1_HANDLE (optional)
 *   FOUNDER_2_EMAIL, FOUNDER_2_NAME, FOUNDER_2_HANDLE (optional)
 *
 * With Clerk configured (CLERK_SECRET_KEY) each founder's Clerk user is found or created and linked.
 * Without Clerk the development identity (`dev:<email>`) is used.
 *
 *   pnpm founders:create
 */
async function main() {
  const specs = readFounderSpecs(process.env);
  if (specs.length === 0) {
    console.error(
      "No founders configured. Set FOUNDER_1_EMAIL and FOUNDER_1_NAME (and optionally FOUNDER_2_*), then run again.",
    );
    process.exit(1);
  }
  const clerkSecret = process.env.CLERK_SECRET_KEY;
  const db = await getDb();

  const founders = [];
  for (const spec of specs) {
    const identityId = clerkSecret ? await findOrCreateClerkUser(clerkSecret, spec) : `dev:${spec.email}`;
    const { user, created } = await upsertFounder(db, spec, identityId);
    founders.push(user);
    console.log(`${created ? "Created" : "Updated"} founder ${user.legalName} (@${user.handle}, member ${String(user.memberNo).padStart(4, "0")}), identity ${identityId}`);
  }

  const launch = await ensureLaunchSpaces(db, founders[0].id);
  for (const f of founders) await joinSpaces(db, f.id, launch.map((s) => s.id));
  console.log(`Spaces ready: ${launch.map((s) => s.name).join(", ")}. Founders joined all.`);
  if (!clerkSecret) console.log("Clerk is not configured: sign in locally with the founder email on /sign-in.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
