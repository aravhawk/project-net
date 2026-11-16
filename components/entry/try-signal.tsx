"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { SignalFace } from "./signal-face";

/** A Signal button with no entry behind it, so someone can feel the reaction before using it for real. */
export function TrySignal() {
  const [on, setOn] = useState(false);
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={on ? "Remove signal" : "Try a signal"}
      onClick={() => {
        haptic(on ? "selection" : "success");
        setOn((v) => !v);
      }}
      className={cn(
        "inline-flex h-10 items-center gap-1.5 rounded-md border px-3 font-mono text-sm tabular-nums transition-[color,background-color,border-color,transform] active:scale-[0.96]",
        on ? "border-signal/50 bg-signal-wash text-signal" : "border-rule-strong text-ink-2 hover:bg-paper-2 hover:text-ink",
      )}
    >
      <SignalFace active={on} count={on ? 13 : 12} large />
      <span className="font-sans">{on ? "Signaled" : "Signal"}</span>
    </button>
  );
}
