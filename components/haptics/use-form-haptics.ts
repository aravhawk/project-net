"use client";

import { useEffect } from "react";
import { haptic } from "@/lib/haptics";
import type { FormState } from "@/lib/form-state";

/** Feedback for a form built on `useActionState`: `success` or `error` each time a submission settles. */
export function useFormHaptics(state: FormState<unknown>) {
  useEffect(() => {
    if (state) haptic(state.ok ? "success" : "error");
  }, [state]);
}
