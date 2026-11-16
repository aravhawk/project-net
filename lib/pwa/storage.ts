/** localStorage is a per-viewer convenience here. It can be missing or throw (private windows, blocked site data), so every access is guarded. */

export const INSTALLED_KEY = "pn.pwa.installed";
export const UPDATE_DISMISSED_KEY = "pn.pwa.update-dismissed";

export function readNumber(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* storage unavailable: the preference lasts until the page closes */
  }
}
