"use client";

import { LocalClock } from "@/components/ui/local-time";

/** One line for the build hub: whether builds cost the usual or twice as much right now, and until when, in the reader's time. */
export function OffPeakNote({ peak, until }: { peak: boolean; until: string }) {
  return (
    <p className="text-[14px] leading-relaxed text-ink-2">
      {peak ? "Peak hours until " : "Off-peak until "}
      <LocalClock date={until} className="font-mono text-[13px] text-ink" />. {peak ? "Builds use about twice as much of your month." : "Builds use about half as much."}
    </p>
  );
}
