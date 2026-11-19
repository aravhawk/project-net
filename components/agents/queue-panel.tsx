"use client";

import { Button } from "@/components/ui/button";
import { LocalClock } from "@/components/ui/local-time";
import { plural } from "@/lib/format";
import { RunStatusGlyph } from "./run-status-glyph";

export type QueueState = { position: number; estimatedStartAt: string; highLoad: boolean; scheduledFor: string | null };

/** A queued build: where it stands in line, when it should start, and a way to take it back. Shown in place of the run surface. */
export function QueuePanel({ queue, onCancel, cancelling }: { queue: QueueState | null; onCancel: () => void; cancelling: boolean }) {
  const waiting = queue?.scheduledFor;
  return (
    <div className="grid gap-4 rounded-md border border-rule p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <RunStatusGlyph status="queued" decorative />
        <p role="status" className="type-display text-[1.375rem] leading-tight text-ink">
          {waiting ? "Waiting for off-peak hours" : "In line"}
        </p>
      </div>
      <div className="grid gap-1.5 text-[15px] leading-relaxed text-ink-2">
        {waiting ? (
          <p>
            It starts around <LocalClock date={queue.scheduledFor!} className="font-mono text-[13px] text-ink" />, when builds cost about half as much of your month.
          </p>
        ) : queue ? (
          <p>
            {queue.position <= 1 ? "Yours is next." : `${queue.position - 1} ${plural(queue.position - 1, "build")} ahead of yours.`}
            {queue.highLoad ? " Many members are building right now, so it may take a few minutes." : ""}
          </p>
        ) : (
          <p>It starts as soon as there is room.</p>
        )}
        {!waiting && queue && queue.position > 1 ? (
          <p>
            It should start around <LocalClock date={queue.estimatedStartAt} className="font-mono text-[13px] text-ink" />.
          </p>
        ) : null}
        <p className="text-[14px] text-ink-3">You can leave this page. Your build keeps its place and shows up under Your builds.</p>
      </div>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={onCancel} disabled={cancelling} data-haptic="tap">
          Cancel build
        </Button>
      </div>
    </div>
  );
}

/** A build that ended before it did anything: stopped while waiting, or failed to start. A bare card instead of an empty run screen. */
export function StoppedPanel({ cancelled, message, onRetry, retrying }: { cancelled: boolean; message: string | null; onRetry: () => void; retrying: boolean }) {
  return (
    <div className="grid gap-4 rounded-md border border-rule p-5 sm:p-6">
      <div className="flex items-center gap-3">
        <RunStatusGlyph status={cancelled ? "cancelled" : "failed"} decorative />
        <p role="status" className="type-display text-[1.375rem] leading-tight text-ink">
          {cancelled ? "You stopped this build" : "The build did not start"}
        </p>
      </div>
      <p className="max-w-[56ch] text-[15px] leading-relaxed text-ink-2">{cancelled ? "It had not produced anything yet." : (message ?? "Something went wrong before it could begin.")}</p>
      <div>
        <Button type="button" variant="signal" size="sm" onClick={onRetry} disabled={retrying} data-haptic="tap">
          Try again
        </Button>
      </div>
    </div>
  );
}
