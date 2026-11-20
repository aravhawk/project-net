import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { unifiedDiff } from "./diff";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function applies(before: string | null, after: string, patch: string): boolean {
  const dir = mkdtempSync(path.join(tmpdir(), "pn-diff-"));
  dirs.push(dir);
  if (before !== null) writeFileSync(path.join(dir, "f.txt"), before);
  writeFileSync(path.join(dir, "p.patch"), patch);
  execFileSync("git", ["apply", "--unsafe-paths", "-p1", "p.patch"], { cwd: dir });
  return readFileSync(path.join(dir, "f.txt"), "utf8") === after;
}

describe("unifiedDiff", () => {
  it("describes a new file as all additions", () => {
    const diff = unifiedDiff("f.txt", null, "a\nb\n");
    expect(diff.patch).toBe("--- /dev/null\n+++ b/f.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n");
    expect([diff.additions, diff.deletions]).toEqual([2, 0]);
    expect(applies(null, "a\nb\n", diff.patch)).toBe(true);
  });

  it("counts and applies a change with context", () => {
    const before = Array.from({ length: 20 }, (_, i) => `line ${i}`).join("\n") + "\n";
    const after = before.replace("line 4\n", "line four\nextra\n").replace("line 17\n", "");
    const diff = unifiedDiff("f.txt", before, after);
    expect([diff.additions, diff.deletions]).toEqual([2, 2]);
    expect(diff.patch.match(/^@@/gm)).toHaveLength(2);
    expect(applies(before, after, diff.patch)).toBe(true);
  });

  it("returns an empty patch for identical text", () => {
    expect(unifiedDiff("f.txt", "same\n", "same\n")).toEqual({ patch: "", additions: 0, deletions: 0 });
  });
});
