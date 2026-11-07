/**
 * Postgres error helpers. Drizzle wraps driver errors (DrizzleQueryError.cause), so look through the chain.
 */
type PgLike = { code?: unknown; message?: unknown; constraint?: unknown; cause?: unknown };

function chain(err: unknown): PgLike[] {
  const out: PgLike[] = [];
  let cur: unknown = err;
  for (let i = 0; i < 4 && cur && typeof cur === "object"; i++) {
    out.push(cur as PgLike);
    cur = (cur as PgLike).cause;
  }
  return out;
}

export function pgCode(err: unknown): string | null {
  for (const e of chain(err)) if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
  return null;
}

export function pgMessage(err: unknown): string {
  return chain(err)
    .map((e) => (typeof e.message === "string" ? e.message : ""))
    .join(" | ");
}

export function pgConstraint(err: unknown): string | null {
  for (const e of chain(err)) if (typeof e.constraint === "string") return e.constraint;
  return null;
}

/** unique_violation */
export function isUniqueViolation(err: unknown, constraintHint?: string): boolean {
  if (pgCode(err) !== "23505") return false;
  if (!constraintHint) return true;
  const c = pgConstraint(err);
  return c ? c.includes(constraintHint) : pgMessage(err).includes(constraintHint);
}

/** Raised by the invites BEFORE INSERT trigger (drizzle/0001_invite_cap_trigger.sql). */
export function isInviteCapExceeded(err: unknown): boolean {
  return pgMessage(err).includes("invite_cap_exceeded");
}
