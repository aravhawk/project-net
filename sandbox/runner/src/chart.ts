import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { memberEnv } from "./env";
import type { CommandRunner } from "./exec";
import type { ScreenshotFn } from "./screenshot";

export const CHART_WEEKS = 26;
export const CHART_SIZE = { width: 1280, height: 640 };
export const MIN_CHART_COMMITS = 10;
export const MIN_CHART_WEEKS = 3;

const PAPER = "#f4f4f0";
const INK = "#14161a";
const COBALT = "#1d4fd7";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const DAY = 24 * 60 * 60 * 1000;

export type WeekBucket = { start: Date; count: number };

/** Midnight UTC on the Monday of the ISO week that holds the date. */
export function isoWeekStart(date: Date): Date {
  const day = (date.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day));
}

/** Midnight UTC on the Monday of the oldest week the chart shows. Commits from this moment on are the whole history the chart needs. */
export const chartWindowStart = (now: Date, weeks = CHART_WEEKS): Date => new Date(isoWeekStart(now).getTime() - (weeks - 1) * 7 * DAY);

/** Commits per ISO week for the `weeks` weeks that end with the week of `now`, oldest first. Older commits are left out. */
export function bucketCommits(dates: readonly Date[], now: Date, weeks = CHART_WEEKS): WeekBucket[] {
  const last = isoWeekStart(now).getTime();
  const buckets = Array.from({ length: weeks }, (_, i) => ({ start: new Date(last - (weeks - 1 - i) * 7 * DAY), count: 0 }));
  for (const date of dates) {
    const index = Math.round((isoWeekStart(date).getTime() - buckets[0].start.getTime()) / (7 * DAY));
    if (index >= 0 && index < weeks) buckets[index].count += 1;
  }
  return buckets;
}

/** A chart is worth drawing from ten commits in at least three different weeks. */
export function hasEnoughHistory(buckets: readonly WeekBucket[]): boolean {
  const total = buckets.reduce((sum, b) => sum + b.count, 0);
  return total >= MIN_CHART_COMMITS && buckets.filter((b) => b.count > 0).length >= MIN_CHART_WEEKS;
}

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;

/** The chart as a plain SVG: paper, ink, cobalt bars and small mono labels. No model and no generated imagery. */
export function chartSvg(o: { repo: string; buckets: readonly WeekBucket[] }): string {
  const { width, height } = CHART_SIZE;
  const left = 96;
  const right = 64;
  const top = 132;
  const bottom = 96;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const max = Math.max(1, ...o.buckets.map((b) => b.count));
  const step = plotW / o.buckets.length;
  const barW = Math.max(4, step - 8);
  const y = (count: number) => top + plotH - (count / max) * plotH;
  const total = o.buckets.reduce((sum, b) => sum + b.count, 0);
  const label = (x: number, yy: number, text: string, anchor = "start", size = 14, opacity = 0.7) =>
    `<text x="${x}" y="${yy}" font-family="${MONO}" font-size="${size}" fill="${INK}" fill-opacity="${opacity}" text-anchor="${anchor}">${escapeXml(text)}</text>`;
  const grid = [0, 0.5, 1].map((f) => {
    const value = Math.round(max * f);
    const yy = y(max * f);
    return `<line x1="${left}" x2="${width - right}" y1="${yy}" y2="${yy}" stroke="${INK}" stroke-opacity="${f === 0 ? 0.6 : 0.12}"/>` + label(left - 12, yy + 5, String(value), "end");
  });
  const bars = o.buckets.map((b, i) => (b.count > 0 ? `<rect x="${(left + i * step + (step - barW) / 2).toFixed(1)}" y="${y(b.count).toFixed(1)}" width="${barW.toFixed(1)}" height="${(top + plotH - y(b.count)).toFixed(1)}" fill="${COBALT}"/>` : ""));
  const ticks = o.buckets
    .map((b, i) => ({ b, i }))
    .filter(({ i }) => i % 5 === 0 || i === o.buckets.length - 1)
    .map(({ b, i }) => label(left + i * step + step / 2, top + plotH + 32, shortDate(b.start), "middle"));
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="${PAPER}"/>`,
    label(left, 64, "Commits per week", "start", 22, 1),
    label(left, 92, `${o.repo}, last ${o.buckets.length} weeks, ${total} commits`, "start", 14, 0.6),
    ...grid,
    ...bars.filter(Boolean),
    ...ticks,
    "</svg>",
    "",
  ].join("\n");
}

/**
 * The author dates of the commits since `since`, one entry per commit. Git counts them per UTC day, so the answer is a few
 * lines however busy the repository is: a command result keeps only the last 32 KB of output, which a line per commit overflows.
 */
export async function readCommitDates(exec: CommandRunner, repoDir: string, since: Date): Promise<Date[]> {
  const command = `TZ=UTC git log --since=${since.toISOString()} --date=format-local:%Y-%m-%d --format=%ad | sort | uniq -c`;
  const result = await exec(command, { cwd: repoDir, env: memberEnv(), timeoutMs: 30_000 });
  if (result.code !== 0) return [];
  const dates: Date[] = [];
  for (const line of result.output.split("\n")) {
    const found = /^\s*(\d+)\s+(\d{4}-\d{2}-\d{2})$/.exec(line);
    if (!found) continue;
    const date = new Date(`${found[2]}T12:00:00Z`);
    if (Number.isNaN(date.getTime())) continue;
    for (let i = 0; i < Number(found[1]); i++) dates.push(date);
  }
  return dates;
}

export type ChartResult = { file: string; weeks: number; commits: number } | null;

/**
 * Draws the chart to `<dir>/chart.png` when the history is long enough, and answers null when it is not. The clone must
 * already hold every commit since `chartWindowStart(now)` (see `fetchChartHistory`), or the counts are a sample.
 */
export async function drawChart(o: { repo: string; repoDir: string; dir: string; exec: CommandRunner; screenshot: ScreenshotFn; now: Date }): Promise<ChartResult> {
  const buckets = bucketCommits(await readCommitDates(o.exec, o.repoDir, chartWindowStart(o.now)), o.now);
  if (!hasEnoughHistory(buckets)) return null;
  await mkdir(o.dir, { recursive: true });
  const svg = path.join(o.dir, "chart.svg");
  const file = path.join(o.dir, "chart.png");
  await writeFile(svg, chartSvg({ repo: o.repo, buckets }));
  await o.screenshot({ url: `file://${svg}`, file, ...CHART_SIZE });
  return { file, weeks: buckets.filter((b) => b.count > 0).length, commits: buckets.reduce((sum, b) => sum + b.count, 0) };
}
