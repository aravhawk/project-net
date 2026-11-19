"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";
import { statusText, type RunView, type TimelineEntry } from "@/lib/agents/run-view";
import { DiffView } from "./diff-view";
import { ReasoningBlock } from "./reasoning-block";
import { StreamedText } from "./streamed-text";
import { ThinkingShimmer } from "./thinking-shimmer";
import { ReadGroupRow, ToolCallRow } from "./tool-call-row";

function entryKey(entry: TimelineEntry): string {
  return `${entry.type}:${entry.id}`;
}

/**
 * What the agent did, in order: reasoning blocks, tool rows (consecutive reads folded into one), streamed messages and
 * standalone diffs, then the live status line. Entries that join after the first render ease in; the ones already there
 * when a page opens mid run do not. Render it inside `AutoScrollArea` to follow the newest line.
 */
export function RunTimeline({ view, now, className }: { view: RunView; now?: number; className?: string }) {
  const [initial] = useState(() => new Set(view.timeline.map(entryKey)));
  const last = view.timeline[view.timeline.length - 1];
  const thinking = last?.type === "reasoning" && !last.done;

  return (
    <div className={cn("grid grid-cols-1 gap-0.5", className)}>
      {view.timeline.map((entry) => {
        const key = entryKey(entry);
        return (
          <div key={key} className={initial.has(key) ? undefined : "pn-enter"}>
            {entry.type === "reasoning" ? <ReasoningBlock text={entry.text} done={entry.done} ms={entry.ms} startedAt={entry.startedAt} now={now} /> : null}
            {entry.type === "tool" ? <ToolCallRow tool={entry} /> : null}
            {entry.type === "reads" ? <ReadGroupRow group={entry} /> : null}
            {entry.type === "message" ? (
              <div className="px-2 py-2">
                <StreamedText text={entry.text} streaming={!entry.done && view.status === "running"} />
              </div>
            ) : null}
            {entry.type === "file" ? (
              <div className="px-2 py-1">
                <DiffView path={entry.file.path} status={entry.file.status} additions={entry.file.additions} deletions={entry.file.deletions} patch={entry.file.patch} content={entry.file.content} />
              </div>
            ) : null}
          </div>
        );
      })}

      {view.status === "running" && !thinking ? (
        <div className="px-2 py-2">
          <ThinkingShimmer live>{statusText(view)}</ThinkingShimmer>
        </div>
      ) : null}
      {view.status === "idle" ? (
        <div className="px-2 py-2">
          <ThinkingShimmer live>{statusText(view)}</ThinkingShimmer>
        </div>
      ) : null}
      {view.terminal === "needs_input" && view.question ? (
        <div className="pn-enter mx-2 my-2 rounded-md border border-signal bg-signal-wash px-3 py-2.5 text-[14px] leading-snug text-ink">{view.question}</div>
      ) : null}
      {view.terminal === "error" && view.error ? (
        <div role="alert" className="pn-enter mx-2 my-2 rounded-md bg-danger-wash px-3 py-2.5 text-[14px] leading-snug text-danger">
          {view.error.message}
        </div>
      ) : null}
    </div>
  );
}
