import { toResult } from "@/lib/errors";

/**
 * Result shape for `useActionState` forms. `field` names the input an error belongs to so the form can place it
 * inline; errors without a field render at the form level.
 */
export type FormState<T = void> =
  | null
  | { ok: true; message?: string; data?: T }
  | { ok: false; error: string; field?: string };

/** Run a mutation and convert expected failures (UserError) into form state. Next.js redirects propagate. */
export async function runForm<T>(fn: () => Promise<T>, fieldFor: Record<string, string> = {}): Promise<FormState<T>> {
  const res = await toResult(fn);
  if (res.ok) return { ok: true, data: res.data };
  return { ok: false, error: res.error, field: res.code ? fieldFor[res.code] : undefined };
}

export const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === "string" ? v : "";
};
