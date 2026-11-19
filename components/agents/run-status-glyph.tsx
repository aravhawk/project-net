import { CheckIcon, XIcon } from "@phosphor-icons/react/dist/ssr";
import { cn } from "@/lib/utils";

export type RunStatusKind = "queued" | "running" | "needs_input" | "done" | "failed" | "cancelled";

export const RUN_STATUS_LABEL: Record<RunStatusKind, string> = {
  queued: "Queued",
  running: "Running",
  needs_input: "Waiting for you",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * A 16px status mark for a run: a pulsing dot while it runs, a check when done, a cross when it failed, a hollow ring
 * while it waits in the queue. Each state differs in shape as well as color. Named for screen readers unless the row
 * beside it already says the status in words (`decorative`).
 */
export function RunStatusGlyph({ status, decorative = false, className }: { status: RunStatusKind; decorative?: boolean; className?: string }) {
  return (
    <span
      {...(decorative ? { "aria-hidden": true } : { role: "img", "aria-label": RUN_STATUS_LABEL[status] })}
      data-status={status}
      className={cn("inline-grid size-4 shrink-0 place-items-center", className)}
    >
      {status === "queued" ? <span className="size-2 rounded-full border-[1.5px] border-ink-3" /> : null}
      {status === "running" ? <span className="pn-ping relative size-2 rounded-full bg-signal text-signal" /> : null}
      {status === "needs_input" ? <span className="size-2 rounded-full border-2 border-signal bg-signal-wash" /> : null}
      {status === "done" ? <CheckIcon weight="bold" className="size-3.5 text-ink-2" /> : null}
      {status === "failed" ? <XIcon weight="bold" className="size-3 text-danger" /> : null}
      {status === "cancelled" ? <span className="h-px w-2 bg-ink-3" /> : null}
    </span>
  );
}
