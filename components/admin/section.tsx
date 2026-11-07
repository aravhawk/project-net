import { cn } from "@/lib/utils";

/** Section heading inside a console page: sans, quiet, with a one line explanation. */
export function ConsoleSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("pt-6", className)}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 px-4 pb-4 sm:px-6">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-ink">{title}</h2>
          {description ? <p className="mt-1 max-w-[62ch] text-[15px] leading-relaxed text-ink-2">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Small status word with a semantic dot. Never a pill. */
export function StatusMark({ tone, children }: { tone: "ok" | "warn" | "danger" | "quiet"; children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          tone === "ok" && "bg-signal",
          tone === "warn" && "bg-ink-3",
          tone === "danger" && "bg-danger",
          tone === "quiet" && "bg-rule-strong",
        )}
      />
      {children}
    </span>
  );
}

export function statusTone(status: string): "ok" | "warn" | "danger" | "quiet" {
  if (status === "active") return "ok";
  if (status === "suspended" || status === "pending_verification") return "warn";
  if (status === "banned") return "danger";
  return "quiet";
}
