import { describe, expect, it } from "vitest";
import { anchorProblems, commentBody, commentableLines, fingerprint, fingerprintsIn } from "./diff.ts";
import type { Finding } from "./diff.ts";

const patch = [
  "@@ -1,4 +1,5 @@",
  " keep one",
  "-removed",
  "+added one",
  "+added two",
  " keep two",
  "@@ -20,2 +21,3 @@ function later()",
  " context",
  "+tail",
  "\\ No newline at end of file",
].join("\n");

const finding = (over: Partial<Finding> = {}): Finding => ({ path: "a.ts", line: 2, severity: "medium", title: "Missing check", body: "Why.", ...over });

describe("commentableLines", () => {
  it("counts added and context lines on the new side and skips removals", () => {
    expect([...commentableLines(patch)]).toEqual([1, 2, 3, 4, 21, 22]);
  });
});

describe("anchorProblems", () => {
  const files = [{ filename: "a.ts", status: "modified", patch }, { filename: "big.bin", status: "added" }];

  it("accepts lines inside a hunk and ranges that stay inside one", () => {
    expect(anchorProblems([finding(), finding({ line: 4, start_line: 2 })], files)).toEqual([]);
  });

  it("rejects unknown files, files without a diff, lines outside hunks and bad ranges", () => {
    const problems = anchorProblems(
      [finding({ path: "nope.ts" }), finding({ path: "big.bin" }), finding({ line: 10 }), finding({ line: 3, start_line: 3 }), finding({ line: 22, start_line: 4 })],
      files,
    );
    expect(problems).toHaveLength(5);
  });
});

describe("fingerprint", () => {
  it("ignores case and punctuation in the title and depends on the path", () => {
    expect(fingerprint({ path: "a.ts", title: "Missing check!" })).toBe(fingerprint({ path: "a.ts", title: "missing  check" }));
    expect(fingerprint({ path: "a.ts", title: "Missing check" })).not.toBe(fingerprint({ path: "b.ts", title: "Missing check" }));
  });

  it("round-trips through a comment body", () => {
    const body = commentBody(finding({ suggestion: "const x = 1;\n" }));
    expect(fingerprintsIn(body)).toEqual([fingerprint(finding())]);
    expect(body).toContain("```suggestion\nconst x = 1;\n```");
  });
});
