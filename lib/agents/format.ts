/** Number and time formatting for the agent interface. Pure, locale-fixed so server and client render the same text. */

/** A step or tool time: "90ms", "1.8s", "12s", "1m 04s", "1h 02m". */
export function formatDuration(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1000) return `${Math.round(safe)}ms`;
  if (safe < 10_000) return `${(Math.floor(safe / 100) / 10).toFixed(1)}s`;
  const s = Math.round(safe / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** The label of a finished reasoning block, in whole seconds so it matches the live counter it replaces: "Thought for 12s". */
export function formatThought(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  if (s < 60) return `Thought for ${s}s`;
  return `Thought for ${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** Elapsed run time as a clock: "0:42", "12:05", "1:02:09". */
export function formatClock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  const m = Math.floor(s / 60);
  const sec = String(s % 60).padStart(2, "0");
  if (m < 60) return `${m}:${sec}`;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}:${sec}`;
}

const grouped = new Intl.NumberFormat("en-US");

/** A token count in full, grouped: "1,284,903". */
export function formatTokens(n: number): string {
  return grouped.format(Math.max(0, Math.round(n)));
}

/** A token count in a few characters: "840", "12.4k", "1.3M". */
export function formatCompactTokens(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 1_000_000) return `${trim(v / 1000)}k`;
  return `${trim(v / 1_000_000)}M`;
}

function trim(v: number): string {
  return (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10).toString();
}

/** A share of the month: whole numbers from 10 up, one decimal below ("6.4%", "0.8%"). */
export function formatPercent(n: number): string {
  const v = Math.max(0, n);
  if (v >= 10) return `${Math.round(v)}%`;
  return `${(Math.round(v * 10) / 10).toString()}%`;
}

/** An estimate range: "3 to 6%". Collapses to one number when both ends round the same. */
export function formatPercentRange(low: number, high: number): string {
  const a = formatPercent(low).replace("%", "");
  const b = formatPercent(high);
  return a === b.replace("%", "") ? b : `${a} to ${b}`;
}

const resetFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

/** The day a monthly allowance resets, in UTC so the server and the browser agree: "Dec 1". */
export function formatResetDate(iso: string | Date): string {
  return resetFormat.format(typeof iso === "string" ? new Date(iso) : iso);
}
