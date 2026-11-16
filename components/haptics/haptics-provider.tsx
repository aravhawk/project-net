"use client";

import { useEffect, useRef } from "react";
import { useSonner } from "sonner";
import { haptic, primeHaptics } from "@/lib/haptics";
import { hapticKindFromTarget } from "@/lib/haptics/delegate";

/** Every failure toast is, by construction, the result of something the member just did: one `error` for each. */
function useErrorToasts() {
  const { toasts } = useSonner();
  const seen = useRef(new Set<string | number>());
  useEffect(() => {
    const live = new Set<string | number>();
    for (const t of toasts) {
      live.add(t.id);
      if (t.type === "error" && !seen.current.has(t.id)) haptic("error");
    }
    seen.current = live;
  }, [toasts]);
}

/**
 * Mounted once. Renders nothing.
 *
 * 1. A single delegated listener plays the kind named by `data-haptic="<kind>"` when that element is clicked, so
 *    static feedback is one attribute and works in server components too.
 * 2. The first user gesture creates the hidden iOS switch, so the first real haptic is not also its first render.
 * 3. Failure toasts get an `error` haptic.
 */
export function HapticsProvider() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const kind = hapticKindFromTarget(e.target);
      if (kind) haptic(kind);
    };
    const prime = () => {
      primeHaptics();
      window.removeEventListener("pointerdown", prime, true);
      window.removeEventListener("keydown", prime, true);
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("pointerdown", prime, { capture: true, passive: true });
    window.addEventListener("keydown", prime, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("pointerdown", prime, true);
      window.removeEventListener("keydown", prime, true);
    };
  }, []);
  useErrorToasts();
  return null;
}
