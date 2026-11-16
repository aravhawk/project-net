/**
 * Pure helpers for the install and update flow, kept free of browser globals so they are unit tested (install.test.ts).
 * The browser wiring is in lib/pwa/store.ts and lib/pwa/register.ts.
 */

/** What the interface should offer, if anything. */
export type InstallMode =
  /** The browser can show its own install dialog (Chromium: Android, desktop, ChromeOS). */
  | "prompt"
  /** iPhone and iPad have no prompt API: show the Add to Home Screen steps. */
  | "ios"
  | null;

/** iPhone, iPod and iPad, including iPadOS 13+ which reports itself as a Mac with a touch screen. */
export function isIosDevice(userAgent: string, platform: string, maxTouchPoints: number): boolean {
  if (/iPad|iPhone|iPod/.test(userAgent)) return true;
  return platform === "MacIntel" && maxTouchPoints > 1;
}

/** Running as an installed app: the display-mode media query, or Safari's own flag. */
export function isStandalone(displayModeMatches: boolean, navigatorStandalone: boolean | undefined): boolean {
  return displayModeMatches || navigatorStandalone === true;
}

export function installMode(state: { standalone: boolean; installed: boolean; hasPrompt: boolean; ios: boolean }): InstallMode {
  if (state.standalone || state.installed) return null;
  if (state.hasPrompt) return "prompt";
  if (state.ios) return "ios";
  return null;
}

/** How long a dismissed "new version" toast stays quiet. A new worker only waits for a visit, so this is about nagging, not safety. */
export const UPDATE_QUIET_MS = 6 * 60 * 60 * 1000;

export function shouldShowUpdatePrompt(dismissedAt: number | null, now: number): boolean {
  if (dismissedAt === null || !Number.isFinite(dismissedAt)) return true;
  return now - dismissedAt >= UPDATE_QUIET_MS || dismissedAt > now;
}

/** At most one update check per interval when the app returns to the foreground. */
export const UPDATE_CHECK_MS = 30 * 60 * 1000;

export function shouldCheckForUpdate(lastCheck: number, now: number): boolean {
  return now - lastCheck >= UPDATE_CHECK_MS || lastCheck > now;
}
