/**
 * Expected, user-facing failures thrown by services. Server actions convert these into
 * `{ ok: false, error }` results; anything else is a bug and should surface as a 500.
 */
export class UserError extends Error {
  constructor(
    message: string,
    public code: string = "invalid",
  ) {
    super(message);
    this.name = "UserError";
  }
}

export type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; error: string; code?: string };

export async function toResult<T>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof UserError) return { ok: false, error: err.message, code: err.code };
    // Let Next.js control-flow errors (redirect/notFound) propagate.
    if (err && typeof err === "object" && "digest" in err) throw err;
    console.error(err);
    return { ok: false, error: "Something went wrong. Try again." };
  }
}
