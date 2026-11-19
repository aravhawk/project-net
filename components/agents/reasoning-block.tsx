"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { formatClock, formatThought } from "@/lib/agents/format";
import { ThinkingShimmer } from "./thinking-shimmer";
import { useNow } from "./use-now";

const MAX_LINES = 6;
const LINE_HEIGHT = 1.55;

/**
 * "Thought for 12s": the model's reasoning summary, folded away by default. While it thinks the row shimmers and its
 * elapsed time ticks. Open, the summary reads in ink-2 and shows at most six lines, fading at the edge that runs
 * out (the newest lines while thinking, the first lines when done). `now` replaces the clock when the caller keeps
 * its own (the dev lab replay); `startedAt` is when thinking began, in epoch milliseconds.
 */
export function ReasoningBlock({
  text,
  done,
  ms,
  startedAt,
  now,
  defaultOpen = false,
  className,
}: {
  text: string;
  done: boolean;
  ms?: number;
  startedAt?: number;
  now?: number;
  defaultOpen?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const panelId = useId();
  const [mountedAt] = useState(() => Date.now());
  const tick = useNow(!done && now === undefined, 1000);
  const clock = now ?? tick;
  const elapsed = !done && clock > 0 ? Math.max(0, clock - (startedAt ?? mountedAt)) : 0;

  const scroller = useRef<HTMLDivElement>(null);
  const wasDone = useRef(done);
  const inner = useRef<HTMLDivElement>(null);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const box = scroller.current;
    const content = inner.current;
    if (!open || !box || !content) return;
    const measure = () => {
      setOverflowing(box.scrollHeight > box.clientHeight + 1);
      if (!done) box.scrollTop = box.scrollHeight;
      else if (!wasDone.current) box.scrollTop = 0;
      wasDone.current = done;
    };
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [open, done]);

  return (
    <div className={cn("min-w-0", className)} data-state={done ? "done" : "thinking"}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        data-haptic="selection"
        className="flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] transition-colors hover:bg-paper-2 max-sm:min-h-10"
      >
        <CaretRightIcon weight="bold" aria-hidden className={cn("size-3 shrink-0 text-ink-3 transition-transform", open && "rotate-90")} />
        {done ? (
          <span className="text-ink-2">{ms !== undefined ? formatThought(ms) : "Thought"}</span>
        ) : (
          <>
            <ThinkingShimmer dots={false} live>
              Thinking
            </ThinkingShimmer>
            {elapsed > 0 ? <span className="type-meta">{formatClock(elapsed)}</span> : null}
          </>
        )}
      </button>
      {open ? (
        <div id={panelId} className="pn-enter mb-1 ml-[1.625rem] max-sm:ml-2">
          <div
            ref={scroller}
            tabIndex={0}
            role="region"
            aria-label="Reasoning summary"
            data-no-pull-refresh
            style={{ maxHeight: `${MAX_LINES * LINE_HEIGHT}em`, lineHeight: LINE_HEIGHT }}
            className={cn(
              "no-scrollbar overflow-y-auto border-l border-rule pl-3 text-[13px] text-ink-2",
              overflowing && (done ? "pn-fade-bottom" : "pn-fade-top"),
            )}
          >
            <div ref={inner} className="whitespace-pre-wrap">
              {text || "Working out what to do next."}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
