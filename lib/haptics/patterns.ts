/**
 * The haptic vocabulary. Call sites name an intent, never a duration.
 *
 * - `selection`: a very light tick for a state change you chose (tabs, options, radios, navigation).
 * - `tap`: a press that deserves a little weight. Use sparingly.
 * - `success`: an action was committed (signal given, saved, copied, published, invitation created).
 * - `warning`: something needs attention but did not fail.
 * - `error`: a validation or action failure.
 * - `heavy`: a destructive confirmation (delete, cancel an invitation, leave, block).
 */
export const HAPTIC_KINDS = ["selection", "tap", "success", "warning", "error", "heavy"] as const;
export type HapticKind = (typeof HAPTIC_KINDS)[number];

export function isHapticKind(value: unknown): value is HapticKind {
  return typeof value === "string" && (HAPTIC_KINDS as readonly string[]).includes(value);
}

/**
 * `navigator.vibrate` patterns in milliseconds (vibrate, pause, vibrate, ...). Phone motors barely register
 * anything under about 8 ms, and anything over about 40 ms stops feeling like feedback and starts feeling like a buzz.
 */
export const VIBRATE_PATTERNS: Readonly<Record<HapticKind, number | readonly number[]>> = {
  selection: 8,
  tap: 14,
  success: [10, 50, 18],
  warning: 26,
  error: [28, 60, 28],
  heavy: 40,
};

/**
 * iOS can only produce one fixed, light tick (toggling a hidden `<input switch>`), so intensity is expressed with
 * spacing instead: the offsets in milliseconds, from the call, at which a tick is made. The first is always 0 so it
 * happens inside the user gesture.
 */
export const IOS_TICK_OFFSETS: Readonly<Record<HapticKind, readonly number[]>> = {
  selection: [0],
  tap: [0],
  success: [0, 100],
  warning: [0, 150],
  error: [0, 60, 120],
  heavy: [0, 45],
};

/** When two haptics collide inside the rate limit window, only a stronger one gets through. */
export const HAPTIC_RANK: Readonly<Record<HapticKind, number>> = {
  selection: 0,
  tap: 1,
  success: 2,
  warning: 3,
  error: 4,
  heavy: 5,
};

/** No two haptics closer than this, unless the second is stronger than the first. */
export const MIN_GAP_MS = 40;
/** The same kind is not repeated within this window, so a held or hammered control cannot buzz continuously. */
export const REPEAT_GAP_MS = 100;
