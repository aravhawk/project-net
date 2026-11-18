import { HAPTIC_RANK, IOS_TICK_OFFSETS, MIN_GAP_MS, REPEAT_GAP_MS, VIBRATE_PATTERNS, isHapticKind, type HapticKind } from "./patterns";
import type { HapticChannel } from "./detect";

/** Everything the engine needs from the outside world, so it can be tested without a browser. */
export type HapticsEnv = {
  now: () => number;
  /** Detected once; null where there is nothing to drive. */
  channel: () => HapticChannel | null;
  /** The member's own on/off choice. */
  enabled: () => boolean;
  reducedMotion: () => boolean;
  /** The tab is in the background. */
  hidden: () => boolean;
  /** The page has had a user gesture at some point (browsers ignore or warn about vibration before that). */
  userActive: () => boolean;
  vibrate: (pattern: number | readonly number[]) => void;
  /** One iOS switch tick. */
  tick: () => void;
  schedule: (fn: () => void, ms: number) => void;
};

export type Haptics = {
  /** Returns true when a haptic was produced. Never throws. */
  play: (kind: HapticKind) => boolean;
  /** Whether a haptic at least as strong as `kind` was produced within the last `ms` milliseconds. */
  playedWithin: (kind: HapticKind, ms: number) => boolean;
};

export function createHaptics(env: HapticsEnv): Haptics {
  let lastAt = Number.NEGATIVE_INFINITY;
  let lastKind: HapticKind | null = null;
  let run = 0;

  function play(kind: HapticKind): boolean {
    try {
      if (!isHapticKind(kind)) return false;
      const channel = env.channel();
      if (!channel) return false;
      if (!env.enabled() || env.reducedMotion() || env.hidden() || !env.userActive()) return false;

      const now = env.now();
      if (lastKind) {
        const since = now - lastAt;
        // Rapid repeats and pile-ups are dropped, except that a stronger haptic may cut in on a weaker one.
        if (since < MIN_GAP_MS && HAPTIC_RANK[kind] <= HAPTIC_RANK[lastKind]) return false;
        if (kind === lastKind && since < REPEAT_GAP_MS) return false;
      }
      lastAt = now;
      lastKind = kind;
      const mine = ++run;

      if (channel === "vibrate") {
        const pattern = VIBRATE_PATTERNS[kind];
        env.vibrate(typeof pattern === "number" ? pattern : [...pattern]);
        return true;
      }
      // iOS: the first tick runs now, inside the user gesture. A newer haptic cancels ticks still waiting.
      IOS_TICK_OFFSETS[kind].forEach((offset, i) => {
        if (i === 0) env.tick();
        else
          env.schedule(() => {
            if (run === mine && !env.hidden()) env.tick();
          }, offset);
      });
      return true;
    } catch {
      return false;
    }
  }

  function playedWithin(kind: HapticKind, ms: number): boolean {
    return lastKind !== null && HAPTIC_RANK[lastKind] >= HAPTIC_RANK[kind] && env.now() - lastAt <= ms;
  }

  return { play, playedWithin };
}
