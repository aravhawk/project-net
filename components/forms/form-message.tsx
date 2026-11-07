import { cn } from "@/lib/utils";
import type { FormState } from "@/lib/form-state";

/**
 * Form-level feedback. Errors that belong to a field are shown by that field; pass `field` to also show them here
 * when the form has no matching input. Success is a quiet status line, not a banner.
 */
export function FormMessage({ state, ownField, className }: { state: FormState<unknown>; ownField?: string; className?: string }) {
  if (!state) return null;
  if (state.ok) {
    return state.message ? (
      <p role="status" className={cn("text-[13px] leading-snug text-ink-2", className)}>
        {state.message}
      </p>
    ) : null;
  }
  if (state.field && state.field !== ownField) return null;
  return (
    <p role="alert" className={cn("text-[13px] leading-snug text-danger", className)}>
      {state.error}
    </p>
  );
}

/** The error for a named field, if the last submission failed on it. */
export function fieldError(state: FormState<unknown>, name: string): string | undefined {
  return state && !state.ok && state.field === name ? state.error : undefined;
}

/** The form-level error: failed without a field, or on a field this form does not render. */
export function formError(state: FormState<unknown>, fields: string[]): string | undefined {
  return state && !state.ok && (!state.field || !fields.includes(state.field)) ? state.error : undefined;
}
