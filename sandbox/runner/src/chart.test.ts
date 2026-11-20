import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { bucketCommits, chartSvg, CHART_SIZE, CHART_WEEKS, chartWindowStart, drawChart, hasEnoughHistory, isoWeekStart, readCommitDates } from "./chart";
import { runCommand, type CommandRunner } from "./exec";

const day = (iso: string) => new Date(`${iso}T12:00:00Z`);
const NOW = day("2026-11-18");

describe("isoWeekStart", () => {
  it("is the Monday of the ISO week, at midnight UTC", () => {
    expect(isoWeekStart(day("2026-11-18")).toISOString()).toBe("2026-11-16T00:00:00.000Z");
    expect(isoWeekStart(day("2026-11-16")).toISOString()).toBe("2026-11-16T00:00:00.000Z");
    expect(isoWeekStart(day("2026-11-22")).toISOString()).toBe("2026-11-16T00:00:00.000Z");
  });

  it("puts the first days of a year in the last ISO week of the year before", () => {
    expect(isoWeekStart(day("2026-01-01")).toISOString()).toBe("2025-12-29T00:00:00.000Z");
  });
});

describe("bucketCommits", () => {
  it("makes 26 weekly buckets that end with this week, oldest first", () => {
    const buckets = bucketCommits([], NOW);
    expect(buckets).toHaveLength(CHART_WEEKS);
    expect(buckets[25].start.toISOString()).toBe("2026-11-16T00:00:00.000Z");
    expect(buckets[24].start.toISOString()).toBe("2026-11-09T00:00:00.000Z");
    expect(buckets[0].start.toISOString()).toBe("2026-05-25T00:00:00.000Z");
  });

  it("counts a commit in the week it was made, and the edges of a week agree with ISO weeks", () => {
    const buckets = bucketCommits([day("2026-11-16"), day("2026-11-22"), new Date("2026-11-15T23:59:59Z"), day("2026-11-10")], NOW);
    expect(buckets[25].count).toBe(2);
    expect(buckets[24].count).toBe(2);
  });

  it("leaves out commits older than 26 weeks and commits in the future", () => {
    const buckets = bucketCommits([day("2026-05-24"), day("2026-05-25"), day("2025-01-01"), day("2026-12-01")], NOW);
    expect(buckets.reduce((sum, b) => sum + b.count, 0)).toBe(1);
    expect(buckets[0].count).toBe(1);
  });

  it("buckets across a new year", () => {
    const buckets = bucketCommits([day("2025-12-31"), day("2026-01-02"), day("2026-01-05")], day("2026-02-18"));
    const at = (iso: string) => buckets.find((b) => b.start.toISOString().startsWith(iso))!;
    expect(at("2025-12-29").count).toBe(2);
    expect(at("2026-01-05").count).toBe(1);
  });
});

describe("hasEnoughHistory", () => {
  const commits = (...days: string[]) => bucketCommits(days.map(day), NOW);

  it("wants ten commits in at least three different weeks", () => {
    expect(hasEnoughHistory(commits(...Array(4).fill("2026-11-17"), ...Array(3).fill("2026-11-10"), ...Array(3).fill("2026-11-03")))).toBe(true);
  });

  it("says no for ten commits in two weeks", () => {
    expect(hasEnoughHistory(commits(...Array(5).fill("2026-11-17"), ...Array(5).fill("2026-11-10")))).toBe(false);
  });

  it("says no for nine commits in three weeks", () => {
    expect(hasEnoughHistory(commits(...Array(3).fill("2026-11-17"), ...Array(3).fill("2026-11-10"), ...Array(3).fill("2026-11-03")))).toBe(false);
  });

  it("counts only the last 26 weeks", () => {
    expect(hasEnoughHistory(commits(...Array(12).fill("2024-03-04"), "2026-11-17", "2026-11-10"))).toBe(false);
  });
});

describe("chartSvg", () => {
  const buckets = bucketCommits([...Array(4).fill("2026-11-17"), ...Array(3).fill("2026-11-10"), ...Array(3).fill("2026-11-03")].map(day), NOW);
  const svg = chartSvg({ repo: "ada/study-timer", buckets });

  it("is a plain 1280 by 640 SVG in the house colors with one bar per week that has commits", () => {
    expect(svg).toContain(`width="${CHART_SIZE.width}" height="${CHART_SIZE.height}"`);
    expect(svg).toContain('fill="#f4f4f0"');
    expect(svg).toContain('fill="#14161a"');
    expect(svg.match(/fill="#1d4fd7"/g)).toHaveLength(3);
    expect(svg).toContain("monospace");
    expect(svg).toContain("Commits per week");
    expect(svg).toContain("ada/study-timer, last 26 weeks, 10 commits");
    expect(svg).not.toMatch(/<image|<filter|gradient/i);
  });

  it("makes the tallest bar the full plot height and the others in proportion", () => {
    const heights = [...svg.matchAll(/<rect x="[\d.]+" y="[\d.]+" width="[\d.]+" height="([\d.]+)" fill="#1d4fd7"/g)].map((m) => Number(m[1]));
    expect(heights).toHaveLength(3);
    const [a, b] = [Math.max(...heights), Math.min(...heights)];
    expect(a / b).toBeCloseTo(4 / 3, 1);
  });

  it("escapes text that would break the markup and uses no characters the copy rules forbid", () => {
    const hostile = chartSvg({ repo: 'a<b>&"c/d', buckets });
    expect(hostile).toContain("a&lt;b&gt;&amp;&quot;c/d");
    expect(svg).not.toMatch(/[\u2013\u2014!]/);
  });
});

describe("readCommitDates and drawChart", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "pn-chart-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const log = (lines: string[]): CommandRunner => async (command) => {
    expect(command).toContain("git log --since=2026-05-25T00:00:00.000Z");
    const counts = new Map<string, number>();
    for (const line of lines) counts.set(line.slice(0, 10), (counts.get(line.slice(0, 10)) ?? 0) + 1);
    return { code: 0, output: [...counts].map(([d, n]) => `${String(n).padStart(7)} ${d}`).join("\n"), timedOut: false };
  };
  const lines = [...Array(4).fill("2026-11-17T10:00:00+00:00"), ...Array(3).fill("2026-11-10T10:00:00-05:00"), ...Array(3).fill("2026-11-03T10:00:00Z")];

  it("reads one date per commit from per-day counts and skips anything that is not a count", async () => {
    expect(await readCommitDates(log(["2026-11-17T10:00:00+00:00", "2026-11-17T11:00:00+00:00", "2026-11-16T10:00:00Z"]), dir, chartWindowStart(NOW))).toHaveLength(3);
    expect(await readCommitDates(async () => ({ code: 0, output: "warning\n  2 2026-11-17\nnot a date", timedOut: false }), dir, NOW)).toHaveLength(2);
    expect(await readCommitDates(async () => ({ code: 128, output: "fatal", timedOut: false }), dir, NOW)).toEqual([]);
  });

  it("counts every commit of a real repository with more than a screenful of history, bucketed by author day in UTC", async () => {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
    const total = 1500;
    const stream = Array.from({ length: total }, (_, i) => {
      const when = `${Math.floor((NOW.getTime() - (i % 70) * 24 * 3600_000 - 3600_000 * (i % 5)) / 1000)} +0000`;
      return `commit refs/heads/main\nauthor t <t@t> ${when}\ncommitter t <t@t> ${when}\ndata 2\nc\n\n`;
    }).join("");
    execFileSync("git", ["fast-import", "--quiet", "--date-format=raw"], { cwd: dir, input: stream });
    const dates = await readCommitDates(runCommand, dir, chartWindowStart(NOW));
    expect(dates).toHaveLength(total);
    expect(bucketCommits(dates, NOW).reduce((sum, b) => sum + b.count, 0)).toBe(total);
  });

  it("draws the chart to chart.png through the screenshot function when the history is long enough", async () => {
    const shots: Array<{ url: string; file: string; width: number; height: number; svg: string }> = [];
    const result = await drawChart({
      repo: "ada/study-timer",
      repoDir: dir,
      dir,
      exec: log(lines),
      now: NOW,
      screenshot: async (request) => {
        shots.push({ ...request, svg: readFileSync(new URL(request.url), "utf8") });
        writeFileSync(request.file, "png");
        return { width: request.width, height: request.height };
      },
    });
    expect(result).toEqual({ file: path.join(dir, "chart.png"), weeks: 3, commits: 10 });
    expect(shots).toHaveLength(1);
    expect(shots[0]).toMatchObject({ width: 1280, height: 640, file: path.join(dir, "chart.png") });
    expect(shots[0].svg).toContain("#1d4fd7");
  });

  it("draws nothing, and does not call the screenshot function, when there are too few commits or weeks", async () => {
    let called = false;
    const screenshot = async () => {
      called = true;
      return { width: 1, height: 1 };
    };
    expect(await drawChart({ repo: "a/b", repoDir: dir, dir, exec: log(lines.slice(0, 9)), now: NOW, screenshot })).toBeNull();
    expect(await drawChart({ repo: "a/b", repoDir: dir, dir, exec: log([...Array(10).fill("2026-11-17T10:00:00Z")]), now: NOW, screenshot })).toBeNull();
    expect(called).toBe(false);
  });
});
