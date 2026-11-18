/** How far the indicator has to travel, in pixels, before letting go refreshes the page. */
export const PULL_THRESHOLD = 72;
/** The indicator never travels further than this, however far the finger goes. */
export const PULL_MAX = 120;
/** The finger has to move this far down before a touch counts as a pull, so a tap or a small wobble never does. */
export const PULL_SLOP = 10;

/**
 * The indicator's travel for a finger that has moved `dy` pixels down past the slop. It resists like a rubber band: it
 * follows the finger closely at first, then slows toward `PULL_MAX`. The threshold takes about 100px of finger travel.
 */
export function pullDistance(dy: number): number {
  if (dy <= 0) return 0;
  return PULL_MAX * (1 - Math.exp(-dy / (PULL_MAX * 0.9)));
}

/** The slice of an element the check below reads, so it can be tested without a DOM. */
export type ScrollerLike = { scrollTop: number; scrollHeight: number; clientHeight: number; parentElement: ScrollerLike | null };

/**
 * Is the touch inside something that is itself scrolled down? A pull there belongs to that scroller (a modal body, a
 * code block, a list), not to the page. `overflowY` is read through a callback so the caller supplies getComputedStyle.
 */
export function isInsideScrolledArea(start: ScrollerLike | null, overflowY: (el: ScrollerLike) => string): boolean {
  for (let el = start; el; el = el.parentElement) {
    const scrollable = /auto|scroll|overlay/.test(overflowY(el)) && el.scrollHeight > el.clientHeight;
    if (scrollable && el.scrollTop > 0) return true;
  }
  return false;
}

let epoch = 0;
const listeners = new Set<() => void>();

/**
 * Counts completed pull-to-refresh runs. A server refresh hands a client component the same props when nothing at its
 * boundary changed (a feed's first-page cursor stays put when an older entry is edited), so a component that keeps
 * pages loaded on the client reads this to know its pages are stale and starts over.
 */
export function getRefreshEpoch(): number {
  return epoch;
}

export function bumpRefreshEpoch(): void {
  epoch += 1;
  listeners.forEach((l) => l());
}

export function subscribeRefreshEpoch(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
