import "server-only";
import { toResult, type ActionResult } from "@/lib/errors";
import { FieldError } from "./validation";

/** Action result for forms: like ActionResult, plus per-field messages on validation failure. */
export type FormResult<T = undefined> = ActionResult<T> | { ok: false; error: string; code: "validation"; fields: Record<string, string> };

export async function toFormResult<T>(fn: () => Promise<T>): Promise<FormResult<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    if (err instanceof FieldError) return { ok: false, error: err.message, code: "validation", fields: err.fields };
    return toResult(async () => {
      throw err;
    });
  }
}
