import { createHaptics, type Haptics } from "./engine";
import { detectHapticChannel, type HapticChannel } from "./detect";
import { ensureSwitch, tickSwitch } from "./ios-switch";
import { HAPTICS_STORAGE_KEY, readHapticsPreference, writeHapticsPreference } from "./preference";
import type { HapticKind } from "./patterns";

export { HAPTIC_KINDS, type HapticKind } from "./patterns";
export { HAPTICS_STORAGE_KEY } from "./preference";

/**
 * Haptic feedback for direct user actions: `haptic("success")`.
 *
 * Client only and SSR safe: on the server, on desktop and on any unsupported browser every call is a silent no-op.
 * Respects the member's "Haptic feedback" setting (per device) and `prefers-reduced-motion`, does nothing in a
 * background tab, and rate limits itself. See docs/architecture.md, "Haptics".
 */
export function haptic(kind: HapticKind): void {
  if (typeof window === "undefined") return;
  engine().play(kind);
}

/**
 * Whether a haptic at least as strong as `kind` was just produced. Lets an outcome signal (a success toast) stay quiet
 * when the action that caused it already gave its own feedback.
 */
export function hapticedWithin(kind: HapticKind, ms: number): boolean {
  if (typeof window === "undefined") return false;
  return engine().playedWithin(kind, ms);
}

let channel: HapticChannel | null | undefined;
function getChannel(): HapticChannel | null {
  if (channel === undefined) {
    channel = typeof navigator === "undefined" ? null : detectHapticChannel({ navigator, matchMedia: window.matchMedia?.bind(window) });
  }
  return channel;
}

/** Can this device produce haptics at all? False on the server, so it is safe to use as a server snapshot. */
export function isHapticsSupported(): boolean {
  return typeof window !== "undefined" && getChannel() !== null;
}

let reduced: MediaQueryList | null | undefined;
export function prefersReducedMotion(): boolean {
  if (reduced === undefined) reduced = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  return reduced?.matches === true;
}

let instance: Haptics | undefined;
function engine(): Haptics {
  instance ??= createHaptics({
    now: () => performance.now(),
    channel: getChannel,
    enabled: getHapticsEnabled,
    reducedMotion: prefersReducedMotion,
    hidden: () => document.visibilityState === "hidden",
    userActive: () => navigator.userActivation?.hasBeenActive ?? true,
    vibrate: (pattern) => void navigator.vibrate(pattern as number | number[]),
    tick: tickSwitch,
    schedule: (fn, ms) => void window.setTimeout(fn, ms),
  });
  return instance;
}

/** Creates the hidden iOS switch ahead of the first haptic. Called on the first user gesture. */
export function primeHaptics(): void {
  if (getChannel() === "ios-switch") ensureSwitch();
}

// The member's choice. Read lazily, shared between tabs through the storage event.
let enabled: boolean | undefined;
const listeners = new Set<() => void>();
let watching = false;

export function getHapticsEnabled(): boolean {
  if (enabled === undefined) enabled = typeof window === "undefined" ? true : readHapticsPreference(window.localStorage ?? null);
  return enabled;
}

export function setHapticsEnabled(next: boolean): void {
  enabled = next;
  try {
    writeHapticsPreference(window.localStorage, next);
  } catch {
    /* storage is blocked: the choice lasts for this page only */
  }
  listeners.forEach((l) => l());
}

export function subscribeHaptics(listener: () => void): () => void {
  listeners.add(listener);
  if (!watching && typeof window !== "undefined") {
    watching = true;
    window.addEventListener("storage", (e) => {
      if (e.key !== HAPTICS_STORAGE_KEY && e.key !== null) return;
      enabled = undefined;
      listeners.forEach((l) => l());
    });
  }
  return () => void listeners.delete(listener);
}
