import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Calm full-block message used by not-found and error boundaries.
 * No hooks, so it works in server and client components. Left aligned, serif title, hairline above the actions.
 */
export function StatusPanel({
  label,
  title,
  children,
  actions,
  reference,
  className,
}: {
  /** Short mono label, e.g. "404" or "Error". */
  label: string;
  title: string;
  /** One or two plain sentences. */
  children: ReactNode;
  actions?: ReactNode;
  /** Error digest, shown as a mono reference so a problem can be traced in the logs. */
  reference?: string;
  className?: string;
}) {
  return (
    <div className={cn("w-full max-w-[40rem]", className)}>
      <p className="type-meta">{label}</p>
      <h1 className="type-display mt-3 text-balance text-[2.25rem] leading-[1.08] text-ink sm:text-[3rem]">{title}</h1>
      <div className="mt-4 max-w-[34rem] text-base leading-relaxed text-ink-2 sm:text-[1.0625rem]">{children}</div>
      {actions ? <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-rule pt-6">{actions}</div> : null}
      {reference ? (
        <p className="type-meta mt-6 break-all">
          Reference <span className="text-ink-2">{reference}</span>
        </p>
      ) : null}
    </div>
  );
}
