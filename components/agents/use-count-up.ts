"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A number that eases to its target instead of jumping: the usage meter's count. Starts at the target (no animation on
 * first render), and moves in one frame under reduced motion.
 */
export function useCountUp(target: number, durationMs = 240): number {
  const [value, setValue] = useState(target);
  const shown = useRef(target);

  useEffect(() => {
    const from = shown.current;
    if (from === target) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const t = reduced ? 1 : Math.min(1, (now - start) / durationMs);
      const eased = 1 - Math.pow(1 - t, 4);
      shown.current = t === 1 ? target : from + (target - from) * eased;
      setValue(shown.current);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, durationMs]);

  return value;
}
