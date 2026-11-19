"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

type Chunk = { text: string; fresh: boolean };

/**
 * Assistant text that arrives in pieces. Each new piece fades in over 120ms (opacity only, so nothing reflows or
 * jumps); text that was already there when the component mounted, and earlier pieces, are plain. A cursor in signal
 * follows the end while `streaming`.
 */
export function StreamedText({ text, streaming = false, className }: { text: string; streaming?: boolean; className?: string }) {
  const [chunks, setChunks] = useState<Chunk[]>(() => [{ text, fresh: false }]);
  const shown = chunks.map((c) => c.text).join("");
  if (text !== shown) {
    setChunks(text.startsWith(shown) ? [...chunks, { text: text.slice(shown.length), fresh: true }] : [{ text, fresh: false }]);
  }
  return (
    <p className={cn("text-[15px] leading-relaxed whitespace-pre-wrap text-ink", className)}>
      {chunks.map((c, i) => (
        <span key={i} className={c.fresh ? "pn-chunk" : undefined}>
          {c.text}
        </span>
      ))}
      {streaming ? <span aria-hidden className="pn-caret ml-0.5 inline-block h-4 w-[2px] translate-y-[3px] bg-signal" /> : null}
    </p>
  );
}
