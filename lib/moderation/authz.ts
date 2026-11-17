import "server-only";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { users, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { isStaffRole } from "@/lib/roles";

type Role = User["role"];

/**
 * Re-load the acting member from the database on every privileged service call. Callers have already passed
 * requireStaff/requireAdministrator, but services never trust a role handed to them: a demoted or suspended
 * moderator loses power on the very next call.
 */
export async function loadActor(db: DbOrTx, actorId: string, need: "staff" | "founder"): Promise<User> {
  const [actor] = await db.select().from(users).where(eq(users.id, actorId)).limit(1);
  const ok =
    actor &&
    actor.status === "active" &&
    (need === "founder" ? actor.role === "founder" : actor.role === "founder" || actor.role === "moderator");
  if (!ok) throw new UserError("You don’t have permission to do that.", "forbidden");
  return actor;
}

/**
 * Member actions (warn, suspend, ban, name review). Nobody acts on themselves. Administrators are never touched through
 * the UI (changing an administrator requires the CLI). Moderators act on members and outreach members; administrators also on moderators.
 */
export function memberActionBlock(actor: Pick<User, "id" | "role">, target: Pick<User, "id" | "role">): string | null {
  if (actor.id === target.id) return "You can’t do that to your own account.";
  if (target.role === "founder") return "Administrators can’t be changed from the console.";
  if (actor.role === "moderator" && isStaffRole(target.role)) return "Only an administrator can act on a moderator.";
  return null;
}

export function assertCanActOnMember(actor: Pick<User, "id" | "role">, target: Pick<User, "id" | "role">) {
  const blocked = memberActionBlock(actor, target);
  if (blocked) throw new UserError(blocked, "forbidden");
}

/** Content actions: moderators act on members' content, administrators on anyone's (including their own). */
export function assertCanModerateContent(actor: Pick<User, "role">, authorRole: Role) {
  if (actor.role === "founder") return;
  if (isStaffRole(authorRole)) throw new UserError("Only an administrator can act on this content.", "forbidden");
}
