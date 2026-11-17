import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { Db } from "@/lib/db";
import { flags, users } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { rateLimit } from "@/lib/rate-limit";
import { isStaffRole } from "@/lib/roles";
import { assertCanActOnMember, loadActor } from "./authz";
import { FLAG_DETAIL_MAX, FLAG_REASONS, flaggerWeight, type FlagReason } from "./flags";
import { applySuspend, applyWarn, cleanReason } from "./members";

/**
 * Report a member. Unlike entries and comments, nothing is ever hidden or changed automatically: a report only
 * puts the member in the staff queue, grouped with any other reports about them. Shares the daily flag limit.
 */
export async function reportMember(
  db: Db,
  reporterId: string,
  input: { targetId: string; reason: FlagReason; detail?: string | null },
): Promise<void> {
  const detail = input.detail?.trim() || null;
  if (!FLAG_REASONS.includes(input.reason)) throw new UserError("Choose a reason.", "invalid");
  if (detail && detail.length > FLAG_DETAIL_MAX) throw new UserError(`Keep the note under ${FLAG_DETAIL_MAX} characters.`, "invalid");

  const [reporter] = await db.select().from(users).where(eq(users.id, reporterId)).limit(1);
  if (!reporter || reporter.status !== "active") throw new UserError("Your account can’t send reports right now.", "forbidden");
  if (reporter.id === input.targetId) throw new UserError("You can’t report yourself.", "forbidden");
  await rateLimit(db, "flag", reporter.id);

  await db.transaction(async (tx) => {
    const [subject] = await tx.select().from(users).where(eq(users.id, input.targetId)).for("share");
    if (!subject || subject.status === "deleted" || subject.status === "banned") {
      throw new UserError("That member is no longer on the network.", "not_found");
    }
    const weight = await flaggerWeight(tx, reporter, subject);
    const inserted = await tx
      .insert(flags)
      .values({ targetType: "user", targetId: subject.id, userId: reporter.id, reason: input.reason, detail, weight })
      .onConflictDoNothing()
      .returning({ id: flags.id });
    if (inserted.length === 0) throw new UserError("You’ve already reported this member.", "duplicate");
    await audit(tx, reporter.id, "flag.create", { type: "user", id: subject.id }, { reason: input.reason, weight });
  });
}

export type ReportResolution =
  | { kind: "dismiss" }
  /** Reports were right and the member is already dealt with (for example suspended or banned elsewhere). */
  | { kind: "resolve" }
  | { kind: "warn"; reason: string }
  | { kind: "suspend"; reason: string };

/**
 * Close every open report about one member. Dismiss closes them as unfounded. Warn and suspend act on the member and
 * close the reports as upheld, in one transaction. Moderators act on plain members only, administrators also on moderators;
 * administrators can be reported but never actioned, so another administrator can only dismiss or resolve those reports.
 */
export async function resolveUserReports(db: Db, actorId: string, targetId: string, resolution: ReportResolution) {
  const actor = await loadActor(db, actorId, "staff");
  const reason = resolution.kind === "warn" || resolution.kind === "suspend" ? cleanReason(resolution.reason) : null;

  return db.transaction(async (tx) => {
    const [target] = await tx.select().from(users).where(eq(users.id, targetId)).for("update");
    if (!target) throw new UserError("That member doesn’t exist.", "not_found");
    if (target.id === actor.id) throw new UserError("You can’t review reports about your own account.", "forbidden");

    if (resolution.kind === "warn" || resolution.kind === "suspend") {
      if (target.status === "deleted") throw new UserError("This account was deleted. Nothing can be changed.", "invalid");
      assertCanActOnMember(actor, target);
      if (resolution.kind === "warn") await applyWarn(tx, actor, target, reason!);
      else await applySuspend(tx, actor, target, reason!);
    } else if (actor.role === "moderator" && isStaffRole(target.role)) {
      throw new UserError("Only an administrator can review reports about a moderator or administrator.", "forbidden");
    }

    const outcome = resolution.kind === "dismiss" ? "dismissed" : "upheld";
    const resolved = await tx
      .update(flags)
      .set({ outcome, resolvedById: actor.id, resolvedAt: new Date() })
      .where(and(eq(flags.targetType, "user"), eq(flags.targetId, targetId), isNull(flags.resolvedAt)))
      .returning({ id: flags.id, userId: flags.userId });
    if (resolved.length === 0) throw new UserError("These reports were already resolved.", "conflict");

    await audit(tx, actor.id, outcome === "upheld" ? "flag.uphold" : "flag.dismiss", { type: "user", id: targetId }, {
      flags: resolved.length,
      flaggerIds: resolved.map((r) => r.userId),
      action: resolution.kind,
      ...(reason ? { reason } : {}),
    });
    return { resolved: resolved.length };
  });
}
