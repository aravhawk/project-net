import Link from "next/link";
import { cn } from "@/lib/utils";
import { formatPercent } from "@/lib/agents/format";
import { RunStatusGlyph, type RunStatusKind } from "./run-status-glyph";

/**
 * One run in a history list: a live status glyph, the title, the app's first screenshot as a small thumbnail when it
 * has one, the share of the month it used and how long ago it ran. The caller formats the time ("2h").
 */
export function RunRow({
  title,
  status,
  usagePct,
  timeLabel,
  thumbnailUrl,
  href,
  className,
}: {
  title: string;
  status: RunStatusKind;
  usagePct?: number | null;
  timeLabel: string;
  thumbnailUrl?: string;
  href?: string;
  className?: string;
}) {
  const body = (
    <>
      <RunStatusGlyph status={status} />
      <span className="min-w-0 flex-1 truncate text-[15px] text-ink">{title}</span>
      {thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={thumbnailUrl} alt="" width={44} height={32} loading="lazy" className="h-8 w-11 shrink-0 rounded-sm border border-rule bg-paper-3 object-cover max-sm:hidden" />
      ) : null}
      <span className="w-12 shrink-0 text-right font-mono text-xs text-ink-2 tabular-nums">{usagePct === null || usagePct === undefined ? "" : formatPercent(usagePct)}</span>
      <span className="min-w-9 shrink-0 whitespace-nowrap text-right font-mono text-xs text-ink-3">{timeLabel}</span>
    </>
  );
  const base = "flex min-h-14 items-center gap-3 px-4 py-3 transition-colors sm:px-6";
  if (href) {
    return (
      <Link href={href} className={cn(base, "hover:bg-paper-2/60", className)}>
        {body}
      </Link>
    );
  }
  return <div className={cn(base, className)}>{body}</div>;
}
