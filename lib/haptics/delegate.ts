import { isHapticKind, type HapticKind } from "./patterns";

/** Minimal slice of `Element`, so the lookup can be tested without a DOM. */
export type ElementLike = {
  closest: (selector: string) => ElementLike | null;
  getAttribute: (name: string) => string | null;
  matches: (selector: string) => boolean;
};

/**
 * The kind named by the nearest `data-haptic="<kind>"` at or above the click target, or null.
 * One lookup means one haptic however many nested elements carry the attribute, and a disabled control is silent.
 */
export function hapticKindFromTarget(target: unknown): HapticKind | null {
  const el = target as ElementLike | null | undefined;
  if (!el || typeof el.closest !== "function") return null;
  const host = el.closest("[data-haptic]");
  if (!host) return null;
  if (host.matches(":disabled, [aria-disabled='true']")) return null;
  const kind = host.getAttribute("data-haptic");
  return isHapticKind(kind) ? kind : null;
}
