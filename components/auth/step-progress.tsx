import { cn } from "@/lib/utils";

/**
 * Three-part progress rule for onboarding. Done steps are ink, the current step is cobalt, upcoming steps are a hairline.
 * Server-safe. The list is real text so assistive tech reads "Step 2 of 3: Verify".
 */
export function StepProgress({ steps, current, className }: { steps: string[]; current: number; className?: string }) {
  return (
    <nav aria-label="Progress" className={className}>
      <ol className="grid list-none gap-3 p-0" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((label, i) => {
          const state = i < current ? "done" : i === current ? "current" : "todo";
          return (
            <li key={label} aria-current={state === "current" ? "step" : undefined} className="grid gap-2">
              <span
                aria-hidden
                className={cn(
                  "h-[3px] rounded-[1px]",
                  state === "done" && "bg-ink",
                  state === "current" && "bg-signal",
                  state === "todo" && "bg-rule-strong",
                )}
              />
              <span className={cn("type-meta flex items-baseline gap-2", state === "current" && "text-ink", state === "done" && "text-ink-2")}>
                <span aria-hidden>{String(i + 1).padStart(2, "0")}</span>
                <span className="text-[13px] font-sans tracking-normal">
                  <span className="sr-only">
                    Step {i + 1} of {steps.length}:{" "}
                  </span>
                  {label}
                  <span className="sr-only">{state === "done" ? " (done)" : state === "current" ? " (current)" : ""}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
