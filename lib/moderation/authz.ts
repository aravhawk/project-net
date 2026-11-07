import "server-only";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";
import { users, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";

type Role = User["role"];

/**
 * Re-load the acting member from the database on every privileged service call. Callers have already passed
 * requireStaff/requireFounder, but services never trust a role handed to them: a demoted or suspended
 * moderator loses power on the very next call.
 */
export async function loadActor(db: DbOrTx, actorId: string, need: "staff" | "founder"): Promise<User> {
  const [actor] = await db.select().from(users).where(eq(users.id, actorId)).limit(1);
  const ok =
    actor &&
    actor.status === "active" &&
    (need === "founder" ? actor.role === "founder" : actor.role === "founder" || actor.role === "moderator");
  if (!ok) throw new UserError("You don't have permission to do that.", "forbidden");
  return actor;
}

/**
 * Member actions (warn, suspend, ban, name review). Nobody acts on themselves. Founders are never touched through
 * the UI (changing a founder requires the CLI). Moderators act on plain members only; founders also on moderators.
 */
export function assertCanActOnMember(actor: Pick<User, "id" | "role">, target: Pick<User, "id" | "role">) {
  if (actor.id === target.id) throw new UserError("You can't do that to your own account.", "forbidden");
  if (target.role === "founder") throw new UserError("Founders can't be changed from the console.", "forbidden");
  if (actor.role === "moderator" && target.role !== "member") {
    throw new UserError("Only a founder can act on a moderator.", "forbidden");
  }
}

/** Content actions: moderators act on members' content, founders on anyone's (including their own). */
export function assertCanModerateContent(actor: Pick<User, "role">, authorRole: Role) {
  if (actor.role === "founder") return;
  if (authorRole !== "member") throw new UserError("Only a founder can act on this content.", "forbidden");
}
