"use client";

import { useEffect, useRef } from "react";
import { useSonner } from "sonner";
import { haptic, hapticedWithin, primeHaptics } from "@/lib/haptics";
import { hapticKindFromTarget } from "@/lib/haptics/delegate";

/** A success toast that arrives this long after a haptic at least as strong is that action's own confirmation, not a second event. */
const OUTCOME_DEDUPE_MS = 2500;

/**
 * Every toast is, by construction, the result of something the member just did, so each one gets the haptic for its
 * outcome: `error` for a failure, `warning` for a warning, `success` for a success. A success stays quiet when the action
 * already played its own `success` (or something stronger) at the moment it was committed.
 */
function useToastOutcomes() {
  const { toasts } = useSonner();
  const seen = useRef(new Set<string | number>());
  useEffect(() => {
    const live = new Set<string | number>();
    for (const t of toasts) {
      live.add(t.id);
      if (seen.current.has(t.id)) continue;
      if (t.type === "error") haptic("error");
      else if (t.type === "warning") haptic("warning");
      else if (t.type === "success" && !hapticedWithin("success", OUTCOME_DEDUPE_MS)) haptic("success");
    }
    seen.current = live;
  }, [toasts]);
}

/** An inline error that appears this soon after the member clicked, submitted or pressed Enter is the answer to it. */
const ERROR_WINDOW_MS = 6000;

/**
 * Inline errors (`role="alert"`, the pattern every form's `Field` uses) get an `error` haptic when they appear right after
 * a click, a submit or Enter, so a form needs no extra call to tell a thumb it was refused. Typing alone never counts, so
 * a live check such as "that handle is taken" stays quiet, and neither does an alert that was already on the page.
 */
function useInlineErrors() {
  useEffect(() => {
    let intent = Number.NEGATIVE_INFINITY;
    const mark = () => void (intent = performance.now());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") mark();
    };
    const observer = new MutationObserver((records) => {
      if (performance.now() - intent > ERROR_WINDOW_MS) return;
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element) || node.closest("[data-sonner-toaster]")) continue;
          if (node.matches('[role="alert"]') || node.querySelector('[role="alert"]')) return void haptic("error");
        }
      }
    });
    document.addEventListener("click", mark, true);
    document.addEventListener("submit", mark, true);
    document.addEventListener("keydown", onKey, true);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("click", mark, true);
      document.removeEventListener("submit", mark, true);
      document.removeEventListener("keydown", onKey, true);
      observer.disconnect();
    };
  }, []);
}

/**
 * Mounted once. Renders nothing.
 *
 * 1. A single delegated listener plays the kind named by `data-haptic="<kind>"` when that element is clicked, so
 *    static feedback is one attribute and works in server components too.
 * 2. The first user gesture creates the hidden iOS switch, so the first real haptic is not also its first render.
 * 3. Toasts play the haptic for their outcome, and inline form errors play `error`.
 */
export function HapticsProvider() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const kind = hapticKindFromTarget(e.target);
      if (kind) haptic(kind);
    };
    const prime = () => {
      primeHaptics();
      window.removeEventListener("pointerdown", prime, true);
      window.removeEventListener("keydown", prime, true);
    };
    document.addEventListener("click", onClick, true);
    window.addEventListener("pointerdown", prime, { capture: true, passive: true });
    window.addEventListener("keydown", prime, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("pointerdown", prime, true);
      window.removeEventListener("keydown", prime, true);
    };
  }, []);
  useToastOutcomes();
  useInlineErrors();
  return null;
}
