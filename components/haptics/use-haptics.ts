"use client";

import { useSyncExternalStore } from "react";
import { getHapticsEnabled, haptic, isHapticsSupported, setHapticsEnabled, subscribeHaptics } from "@/lib/haptics";

/**
 * `haptic(kind)` for event handlers, plus the device capability and the member's setting for UI that reflects them.
 * `supported` is false during server rendering and hydration, so markup that depends on it never mismatches.
 */
export function useHaptics() {
  const supported = useSyncExternalStore(subscribeHaptics, isHapticsSupported, () => false);
  const enabled = useSyncExternalStore(subscribeHaptics, getHapticsEnabled, () => true);
  return { haptic, supported, enabled, setEnabled: setHapticsEnabled } as const;
}
