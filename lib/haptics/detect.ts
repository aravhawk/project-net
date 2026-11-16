/**
 * What can this device do?
 *
 * - `vibrate`: the Vibration API. Chrome and Samsung Internet on Android (Firefox for Android is unreliable). Chrome
 *   on desktop also defines `navigator.vibrate` but it does nothing, so a coarse primary pointer (a touch device) is
 *   required before we claim support.
 * - `ios-switch`: iOS and iPadOS 17.4 and later, where toggling a native `<input type="checkbox" switch>` makes the
 *   system's light switch tick. It is the only haptic Safari exposes, in every iOS browser.
 * - `null`: nothing. Desktop, server rendering, older iOS. Every call is a silent no-op.
 */
export type HapticChannel = "vibrate" | "ios-switch";

export type DetectInput = {
  navigator?: {
    vibrate?: unknown;
    userAgent?: string;
    platform?: string;
    maxTouchPoints?: number;
  } | null;
  matchMedia?: ((query: string) => { matches: boolean }) | null;
};

/** The first iOS release with `<input switch>`. */
const SWITCH_MIN = { major: 17, minor: 4 } as const;

/** iPhone, iPad and iPod, plus iPadOS in "desktop site" mode, which reports itself as a Mac with a touch screen. */
export function isIos(nav: NonNullable<DetectInput["navigator"]>): boolean {
  const ua = nav.userAgent ?? "";
  if (/\b(iPhone|iPad|iPod)\b/.test(ua)) return true;
  return nav.platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1;
}

/** `{ major, minor }` of the iOS release (or the Safari version in desktop-site mode), or null if the UA hides it. */
export function parseIosVersion(ua: string): { major: number; minor: number } | null {
  const os = /\bOS (\d+)[_.](\d+)/.exec(ua);
  const safari = /\bVersion\/(\d+)\.(\d+)/.exec(ua);
  const match = /\b(iPhone|iPad|iPod)\b/.test(ua) ? (os ?? safari) : safari;
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

function atLeast(v: { major: number; minor: number }, min: { major: number; minor: number }): boolean {
  return v.major > min.major || (v.major === min.major && v.minor >= min.minor);
}

export function detectHapticChannel({ navigator: nav, matchMedia }: DetectInput): HapticChannel | null {
  if (!nav) return null;
  try {
    if (typeof nav.vibrate === "function") {
      const coarse = matchMedia?.("(pointer: coarse)").matches === true;
      return coarse ? "vibrate" : null;
    }
    if (isIos(nav)) {
      const version = parseIosVersion(nav.userAgent ?? "");
      // An unreadable version is given the benefit of the doubt: an old iOS just toggles an invisible checkbox.
      return !version || atLeast(version, SWITCH_MIN) ? "ios-switch" : null;
    }
  } catch {
    /* hostile or partial environments: no haptics */
  }
  return null;
}
