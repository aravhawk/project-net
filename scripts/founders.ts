import "./load-env";
import { eq } from "drizzle-orm";
import { getDb } from "../lib/db/core";
import { users } from "../lib/db/schema";
import { ensureLaunchSpaces, findOrCreateClerkUser, joinSpaces, readAdministratorSpecs, syncMemberNumbers, upsertAdministrator } from "./lib/provision";

/**
 * Create or update the administrators (up to three) and the launch spaces. Safe to run again.
 * Founders are members No. 0000, 0001 and 0002, in the order FOUNDER_1, FOUNDER_2, FOUNDER_3.
 *
 *   FOUNDER_1_EMAIL, FOUNDER_1_NAME, FOUNDER_1_HANDLE (optional)
 *   FOUNDER_2_EMAIL, FOUNDER_2_NAME, FOUNDER_2_HANDLE (optional)
 *   FOUNDER_3_EMAIL, FOUNDER_3_NAME, FOUNDER_3_HANDLE (optional)
 *
 * With Clerk configured (CLERK_SECRET_KEY) each administrator's Clerk user is found or created and linked.
 * Without Clerk the development identity (`dev:<email>`) is used.
 *
 *   pnpm founders:create
 */
async function main() {
  const specs = readAdministratorSpecs(process.env);
  if (specs.length === 0) {
    console.error(
      "No administrators configured. Set FOUNDER_1_EMAIL and FOUNDER_1_NAME (and optionally FOUNDER_2_* and FOUNDER_3_*), then run again.",
    );
    process.exit(1);
  }
  const clerkSecret = process.env.CLERK_SECRET_KEY;
  if (process.env.DATABASE_URL && !clerkSecret) {
    // A real database must never get development identities: nobody could sign in as these administrators with Clerk.
    console.error("Refusing to create founders: DATABASE_URL is set but CLERK_SECRET_KEY is not. Set the Clerk secret key, or unset DATABASE_URL to use the local database.");
    process.exit(1);
  }
  const db = await getDb();

  const founders = [];
  for (const spec of specs) {
    // The row comes first so the Clerk `user.created` webhook for the account created below finds a pre-provisioned
    // administrator and does not treat it as an uninvited sign-up.
    const [signedIn] = await db.select({ identityId: users.identityId }).from(users).where(eq(users.email, spec.email)).limit(1);
    const trusted = signedIn?.identityId ? (clerkSecret ? await findOrCreateClerkUser(clerkSecret, spec) : `dev:${spec.email}`) : null;
    const { user: provisioned, created } = await upsertAdministrator(db, spec, trusted);
    const identityId = trusted ?? (clerkSecret ? await findOrCreateClerkUser(clerkSecret, spec) : `dev:${spec.email}`);
    const [user] = await db
      .update(users)
      .set({ identityId: provisioned.identityId?.startsWith("user_") && identityId.startsWith("dev:") ? provisioned.identityId : identityId })
      .where(eq(users.id, provisioned.id))
      .returning();
    founders.push(user);
    console.log(`${created ? "Created" : "Updated"} administrator ${user.legalName} (@${user.handle}, member ${String(user.memberNo).padStart(4, "0")}), identity ${identityId}`);
  }

  await syncMemberNumbers(db);

  const launch = await ensureLaunchSpaces(db, founders[0].id);
  for (const f of founders) await joinSpaces(db, f.id, launch.map((s) => s.id));
  console.log(`Spaces ready: ${launch.map((s) => s.name).join(", ")}. Founders joined all.`);
  if (!clerkSecret) console.log("Clerk is not configured: sign in locally with the administrator email on /sign-in.");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
