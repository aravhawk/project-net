import { describe, expect, it } from "vitest";
import { contentToDiffLines, countDiffLines, fileDiffLines, languageForPath, parseUnifiedDiff } from "./diff";
import { boundedUnifiedDiff } from "./replay/diff";

const PATCH = `--- a/src/App.tsx
+++ b/src/App.tsx
@@ -8,4 +8,4 @@
   const a = 1;
-  const b = 2;
+  const b = 3;
   return a + b;
@@ -30,2 +30,3 @@
 end
+extra
 tail
`;

describe("parseUnifiedDiff", () => {
  const lines = parseUnifiedDiff(PATCH);

  it("skips the file header and keeps hunk headers", () => {
    expect(lines[0]).toMatchObject({ kind: "hunk" });
    expect(lines.filter((l) => l.kind === "hunk")).toHaveLength(2);
  });
  it("numbers old and new lines separately", () => {
    expect(lines[1]).toMatchObject({ kind: "ctx", oldNo: 8, newNo: 8 });
    expect(lines[2]).toMatchObject({ kind: "del", text: "  const b = 2;", oldNo: 9, newNo: null });
    expect(lines[3]).toMatchObject({ kind: "add", text: "  const b = 3;", oldNo: null, newNo: 9 });
    expect(lines[4]).toMatchObject({ kind: "ctx", oldNo: 10, newNo: 10 });
  });
  it("restarts numbering at each hunk", () => {
    const second = lines.slice(lines.findLastIndex((l) => l.kind === "hunk") + 1);
    expect(second[0]).toMatchObject({ oldNo: 30, newNo: 30 });
    expect(second[1]).toMatchObject({ kind: "add", newNo: 31 });
  });
  it("counts additions and deletions", () => {
    expect(countDiffLines(lines)).toEqual({ additions: 2, deletions: 1 });
  });
  it("ignores text before the first hunk and returns nothing for an empty patch", () => {
    expect(parseUnifiedDiff("")).toEqual([]);
    expect(parseUnifiedDiff("--- a\n+++ b\n")).toEqual([]);
  });
});

describe("boundedUnifiedDiff", () => {
  it("omits patches before diffing when either input has too many lines or characters", () => {
    const long = "old line\n".repeat(1_800);
    expect(boundedUnifiedDiff("README.md", long, long + "new")).toBeNull();
    expect(boundedUnifiedDiff("README.md", "old", long)).toBeNull();
    expect(boundedUnifiedDiff("README.md", long, "new")).toBeNull();
    expect(boundedUnifiedDiff("README.md", null, "x".repeat(100_001))).toBeNull();
  });

  it("still gives a patch and counts for an ordinary edit", () => {
    expect(boundedUnifiedDiff("README.md", "old\n", "new\n")).toMatchObject({ patch: expect.stringContaining("-old\n+new\n"), additions: 1, deletions: 1 });
  });
});

describe("contentToDiffLines", () => {
  it("makes every line an addition and ignores the trailing newline", () => {
    const lines = contentToDiffLines("a\nb\n");
    expect(lines).toHaveLength(2);
    expect(lines.every((l) => l.kind === "add")).toBe(true);
    expect(lines[1]).toMatchObject({ text: "b", newNo: 2 });
  });
});

describe("fileDiffLines", () => {
  it("prefers the patch, then the content", () => {
    expect(fileDiffLines({ patch: PATCH, content: "x" })[0].kind).toBe("hunk");
    expect(fileDiffLines({ content: "x" })).toHaveLength(1);
    expect(fileDiffLines({})).toEqual([]);
  });
});

describe("languageForPath", () => {
  it("maps the supported extensions", () => {
    expect(languageForPath("src/App.tsx")).toBe("tsx");
    expect(languageForPath("lib/a.mjs")).toBe("js");
    expect(languageForPath("package.json")).toBe("json");
    expect(languageForPath("index.HTML")).toBe("html");
  });
  it("returns null for everything else", () => {
    expect(languageForPath("README.md")).toBeNull();
    expect(languageForPath("Makefile")).toBeNull();
    expect(languageForPath("dir.d/Makefile")).toBeNull();
  });
});
