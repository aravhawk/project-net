"use client";

import { useState } from "react";
import { LightningIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";

/**
 * The look and motion of a Signal: the bolt strikes, a ring leaves it, and the count rolls.
 * Motion is feedback for the press, so it plays only when the state changes after the page is up, never on first
 * paint. It is plain CSS (keyframes in app/globals.css); with reduced motion the state simply changes.
 */
export function SignalFace({ active, count, large = false }: { active: boolean; count: number; large?: boolean }) {
  // Has this Signal changed since it first rendered? Until then nothing animates.
  const [seen, setSeen] = useState({ active, count });
  const [changed, setChanged] = useState(false);
  if (seen.active !== active || seen.count !== count) {
    setSeen({ active, count });
    setChanged(true);
  }
  // The count rises when you signal and falls when you take it back, so the roll follows `active`.
  const dir = active ? 1 : -1;
  return (
    <>
      <span className="relative inline-flex">
        <span key={String(active)} className={cn("inline-flex", changed && active && "pn-strike")}>
          <LightningIcon weight={active ? "fill" : "regular"} className={large ? "size-4" : "size-3.5"} />
        </span>
        {changed && active ? <span key="ring" aria-hidden className="pn-ring pointer-events-none absolute inset-0 rounded-full border border-signal" /> : null}
      </span>
      <span className={cn("relative inline-flex overflow-hidden", large ? "h-5" : "h-4")}>
        <span
          key={count}
          className={cn("inline-block self-center leading-none", changed && "pn-roll")}
          style={{ "--pn-roll-from": `${dir * 10}px` } as React.CSSProperties}
        >
          {count}
        </span>
      </span>
    </>
  );
}
