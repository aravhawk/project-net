"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDownIcon, SpinnerGapIcon } from "@phosphor-icons/react";
import { haptic } from "@/lib/haptics";
import { PULL_SLOP, PULL_THRESHOLD, bumpRefreshEpoch, isInsideScrolledArea, pullDistance, type ScrollerLike } from "@/lib/pull-to-refresh";
import { cn } from "@/lib/utils";

/** Where the indicator rests while the page refreshes. */
const HOLD = 56;
/** The spinner stays at least this long, so a refresh that answers at once does not flash. */
const MIN_SPIN_MS = 600;
/** Touches that start in these belong to the control (text selection, a menu, a modal), not to the page. */
const IGNORED = "input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='dialog'], [role='menu'], [role='listbox'], [data-no-pull-refresh]";

type Phase = "idle" | "tracking" | "pulling" | "refreshing";

/**
 * Pull down from the top of any signed-in page to fetch the latest, on touch devices. It runs `router.refresh()`, which
 * re-renders the current page's server components in place: scroll position, open menus and drafts are kept.
 *
 * The first haptic (`selection`) plays when the pull passes the point where letting go will refresh, the second
 * (`tap`) when the member lets go, and `success` when the new page has arrived. The release is inside the gesture, so it
 * is the one that also works on iPhone. The browser's own pull to refresh is switched off while this is mounted (see the
 * `data-pull-refresh` rule in globals.css) so the page never refreshes twice.
 *
 * Moves go straight to the DOM, never through React state, so a pull causes no renders. The indicator is decorative;
 * the live region says what happened to assistive technology.
 */
export function PullToRefresh() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const chip = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLSpanElement>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [announce, setAnnounce] = useState("");
  const refreshRef = useRef({ startedAt: 0, active: false });
  const settle = useRef<number | undefined>(undefined);

  const show = useRef((distance: number, armed: boolean, animate: boolean) => {
    const el = chip.current;
    if (!el) return;
    el.style.transition = animate ? "transform 200ms ease-out, opacity 200ms ease-out" : "none";
    el.style.transform = `translateY(${distance - 44}px)`;
    el.style.opacity = String(Math.min(1, distance / 40));
    arrow.current?.style.setProperty("transform", armed ? "rotate(180deg)" : "rotate(0deg)");
  });

  useEffect(() => {
    const r = { phase: "idle" as Phase, startX: 0, startY: 0, armed: false, locked: false };
    const root = () => document.scrollingElement ?? document.documentElement;

    const reset = () => {
      r.phase = "idle";
      r.armed = false;
    };

    const onStart = (e: TouchEvent) => {
      if (r.phase === "refreshing" || refreshRef.current.active) return;
      reset();
      if (e.touches.length !== 1 || root().scrollTop > 0 || document.body.hasAttribute("data-scroll-locked")) return;
      const target = e.target as Element | null;
      if (target?.closest?.(IGNORED)) return;
      if (isInsideScrolledArea(target as unknown as ScrollerLike | null, (el) => getComputedStyle(el as unknown as Element).overflowY)) return;
      r.phase = "tracking";
      r.startX = e.touches[0].clientX;
      r.startY = e.touches[0].clientY;
    };

    const onMove = (e: TouchEvent) => {
      if (r.phase !== "tracking" && r.phase !== "pulling") return;
      const t = e.touches[0];
      const dy = t.clientY - r.startY;
      const dx = t.clientX - r.startX;
      if (e.touches.length !== 1 || root().scrollTop > 0) {
        if (r.phase === "pulling") show.current(0, false, true);
        reset();
        return;
      }
      if (r.phase === "tracking") {
        // Sideways or upward: this is a scroll or a swipe, not a pull.
        if (dy < -PULL_SLOP || (Math.abs(dx) > PULL_SLOP && Math.abs(dx) > Math.abs(dy))) return reset();
        if (dy <= PULL_SLOP) return;
        r.phase = "pulling";
      }
      if (e.cancelable) e.preventDefault();
      const distance = pullDistance(dy - PULL_SLOP);
      const armed = distance >= PULL_THRESHOLD;
      if (armed && !r.armed) haptic("selection");
      r.armed = armed;
      show.current(distance, armed, false);
    };

    const onEnd = () => {
      if (r.phase !== "pulling") return reset();
      const go = r.armed;
      reset();
      if (!go) return show.current(0, false, true);
      haptic("tap");
      r.phase = "idle";
      refreshRef.current = { startedAt: performance.now(), active: true };
      show.current(HOLD, true, true);
      setRefreshing(true);
      setAnnounce("Refreshing");
      start(() => router.refresh());
    };

    const onCancel = () => {
      if (r.phase === "pulling") show.current(0, false, true);
      reset();
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onCancel, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      window.clearTimeout(settle.current);
    };
  }, [router]);

  // The new page has arrived: keep the spinner for a beat, then tuck the indicator away.
  useEffect(() => {
    const run = refreshRef.current;
    if (pending || !run.active) return;
    bumpRefreshEpoch();
    const wait = Math.max(0, MIN_SPIN_MS - (performance.now() - run.startedAt));
    settle.current = window.setTimeout(() => {
      run.active = false;
      show.current(0, false, true);
      setAnnounce("Updated");
      haptic("success");
      settle.current = window.setTimeout(() => setRefreshing(false), 220);
    }, wait);
    return () => window.clearTimeout(settle.current);
  }, [pending]);

  return (
    <>
      <div
        data-pull-refresh
        aria-hidden
        className="pointer-events-none fixed inset-x-0 top-[calc(env(safe-area-inset-top)+3.5rem)] z-40 flex justify-center md:top-[env(safe-area-inset-top)]"
      >
        <div
          ref={chip}
          className="grid size-9 place-items-center rounded-[10px] border border-rule bg-paper text-ink-3 shadow-sm will-change-transform"
          style={{ transform: "translateY(-44px)", opacity: 0 }}
        >
          {refreshing ? (
            <SpinnerGapIcon className="size-5 animate-spin text-signal motion-reduce:animate-none" />
          ) : (
            <span ref={arrow} className={cn("grid place-items-center transition-transform duration-150")}>
              <ArrowDownIcon className="size-5" />
            </span>
          )}
        </div>
      </div>
      <span role="status" aria-live="polite" className="sr-only">
        {announce}
      </span>
    </>
  );
}
