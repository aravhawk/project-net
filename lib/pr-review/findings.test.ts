import { describe, expect, it } from "vitest";
import { anchorProblems, commentBody, commentableLines, fingerprint, fingerprintsIn, numberPatch, parseReview } from "./findings";
import type { Finding } from "./findings";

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

describe("numberPatch", () => {
  it("numbers added and context lines by their new-file position and leaves removals and hunk headers alone", () => {
    expect(numberPatch(patch).split("\n")).toEqual([
      "@@ -1,4 +1,5 @@",
      "    1  keep one",
      "      -removed",
      "    2 +added one",
      "    3 +added two",
      "    4  keep two",
      "@@ -20,2 +21,3 @@ function later()",
      "   21  context",
      "   22 +tail",
      "\\ No newline at end of file",
    ]);
  });
});

describe("parseReview", () => {
  const json = '{"summary":"Looks fine.","findings":[{"path":"a.ts","line":2,"severity":"low","title":"T","body":"B"}]}';

  it("reads a bare object, a fenced object and one wrapped in prose", () => {
    for (const text of [json, "```json\n" + json + "\n```", "Here is my review:\n" + json + "\nDone."]) {
      const parsed = parseReview(text);
      expect("review" in parsed && parsed.review.findings).toHaveLength(1);
    }
  });

  it("takes the last fenced block when the reply holds several", () => {
    const parsed = parseReview('```json\n{"summary":"x","findings":[]}\n```\nSorry, corrected:\n```json\n' + json + "\n```");
    expect("review" in parsed && parsed.review.findings).toHaveLength(1);
  });

  it("explains what is wrong with a reply that cannot be used", () => {
    expect(parseReview("no json here")).toEqual({ error: "the reply did not contain a JSON object" });
    const bad = parseReview('{"summary":"x","findings":[{"path":"a.ts","line":0,"severity":"urgent","title":"T","body":"B"}]}');
    expect("error" in bad && bad.error).toMatch(/findings\.0\.line.*findings\.0\.severity/);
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
