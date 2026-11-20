"use client";

import { useEffect, useState } from "react";
import { haptic } from "@/lib/haptics";
import { cn } from "@/lib/utils";

/**
 * The restrained finish of a run: when `done` turns true the wrapped frame settles from 0.98 to 1, one signal ring
 * leaves its edge, and the success haptic plays. No confetti. Mounting already done does nothing; bump `replayKey` to
 * play it again. Under reduced motion the animations are off and only the haptic engine's own gating applies.
 */
export function CompletionMoment({ done, replayKey = 0, className, children }: { done: boolean; replayKey?: number; className?: string; children: React.ReactNode }) {
  const [seen, setSeen] = useState({ done, replayKey });
  const [plays, setPlays] = useState(0);
  if (seen.done !== done || seen.replayKey !== replayKey) {
    setSeen({ done, replayKey });
    if (done) setPlays(plays + 1);
  }

  useEffect(() => {
    if (plays > 0) haptic("success");
  }, [plays]);

  return (
    <div className={cn("relative", plays > 0 && (plays % 2 === 1 ? "pn-settle-a" : "pn-settle-b"), className)}>
      {children}
      {plays > 0 ? <span key={plays} aria-hidden className="pn-ring-frame pointer-events-none absolute -inset-px rounded-md border-2 border-signal" /> : null}
    </div>
  );
}
