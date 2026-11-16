/**
 * The "Haptic feedback" setting. It is per device, not per member (a capability of this phone, not of the account),
 * so it lives in localStorage and never in the database.
 */
export const HAPTICS_STORAGE_KEY = "pn:haptics";

/** Minimal slice of `Storage`, so tests can pass a plain object. */
export type StorageLike = Pick<Storage, "getItem" | "setItem">;

/** Haptics are on unless the member turned them off. Anything unreadable counts as "on". */
export function parseHapticsPreference(raw: string | null | undefined): boolean {
  if (typeof raw !== "string") return true;
  const value = raw.trim().toLowerCase();
  return !(value === "off" || value === "0" || value === "false");
}

export function serializeHapticsPreference(enabled: boolean): string {
  return enabled ? "on" : "off";
}

/** Reads the stored choice. Storage can throw (blocked, private windows), which means the default. */
export function readHapticsPreference(storage: StorageLike | null | undefined): boolean {
  try {
    return parseHapticsPreference(storage?.getItem(HAPTICS_STORAGE_KEY));
  } catch {
    return true;
  }
}

/** Stores the choice. Returns false when storage refused, in which case the choice lasts for this page only. */
export function writeHapticsPreference(storage: StorageLike | null | undefined, enabled: boolean): boolean {
  try {
    if (!storage) return false;
    storage.setItem(HAPTICS_STORAGE_KEY, serializeHapticsPreference(enabled));
    return true;
  } catch {
    return false;
  }
}
