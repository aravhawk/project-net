import { z } from "zod";

export const MARKER = "pn-review";

const finding = z.object({
  path: z.string().min(1),
  line: z.number().int().positive(),
  start_line: z.number().int().positive().optional(),
  severity: z.enum(["high", "medium", "low"]),
  title: z.string().min(1).max(120),
  body: z.string().min(1),
  suggestion: z.string().optional(),
});

const reviewOutput = z.object({ summary: z.string().min(1), findings: z.array(finding).max(30) });

export type Finding = z.infer<typeof finding>;
export type ReviewOutput = z.infer<typeof reviewOutput>;
export type ChangedFile = { filename: string; status: string; patch?: string };

/** Reads the reviewer's reply: a JSON object, usually in a code fence, possibly with prose around it. */
export function parseReview(text: string): { review: ReviewOutput } | { error: string } {
  const fences = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)].map((match) => match[1]);
  const braces = text.indexOf("{") >= 0 ? text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1) : "";
  const candidates = [...fences.reverse(), text.trim(), braces];
  for (const candidate of candidates) {
    let value: unknown;
    try {
      value = JSON.parse(candidate);
    } catch {
      continue;
    }
    const parsed = reviewOutput.safeParse(value);
    if (parsed.success) return { review: parsed.data };
    return { error: parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ") };
  }
  return { error: "the reply did not contain a JSON object" };
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The new-file line numbers a review comment can attach to: added lines and the context around them. */
export function commentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let next = 0;
  for (const row of patch.split("\n")) {
    const hunk = HUNK.exec(row);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (next === 0 || row.startsWith("\\") || row.startsWith("-")) continue;
    lines.add(next);
    next += 1;
  }
  return lines;
}

/** A patch with the new-file line number in front of every added and context line, so the model never counts hunk offsets. */
export function numberPatch(patch: string): string {
  let next = 0;
  return patch
    .split("\n")
    .map((row) => {
      const hunk = HUNK.exec(row);
      if (hunk) {
        next = Number(hunk[1]);
        return row;
      }
      if (next === 0 || row.startsWith("\\") || row.startsWith("-")) return row.startsWith("-") ? `      ${row}` : row;
      return `${String(next++).padStart(5)} ${row}`;
    })
    .join("\n");
}

/** One message per finding that cannot be placed on the diff. */
export function anchorProblems(findings: Finding[], files: ChangedFile[]): string[] {
  const byPath = new Map(files.map((file) => [file.filename, file]));
  const problems: string[] = [];
  findings.forEach((item, index) => {
    const label = `finding ${index + 1} (${item.path}:${item.line})`;
    const file = byPath.get(item.path);
    if (!file) return void problems.push(`${label}: this file is not part of the pull request`);
    if (!file.patch) return void problems.push(`${label}: GitHub has no diff for this file (binary or too large)`);
    const lines = commentableLines(file.patch);
    if (!lines.has(item.line)) return void problems.push(`${label}: line ${item.line} is outside the changed hunks`);
    if (item.start_line === undefined) return;
    if (item.start_line >= item.line) return void problems.push(`${label}: start_line must be less than line`);
    for (let l = item.start_line; l <= item.line; l++) {
      if (!lines.has(l)) return void problems.push(`${label}: start_line ${item.start_line} is outside the changed hunks`);
    }
  });
  return problems;
}

/** A stable id for a finding that survives the line moving, so a later push does not post it again. */
export function fingerprint(item: Pick<Finding, "path" | "title">): string {
  const text = `${item.path}\n${item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

export function fingerprintsIn(body: string): string[] {
  return [...body.matchAll(new RegExp(`<!-- ${MARKER}:([a-z0-9]+) -->`, "g"))].map((match) => match[1]);
}

const LABELS = { high: "High", medium: "Medium", low: "Low" } as const;

export function commentBody(item: Finding): string {
  const parts = [`**${LABELS[item.severity]}: ${item.title}**`, "", item.body.trim()];
  if (item.suggestion !== undefined) parts.push("", "```suggestion", item.suggestion.replace(/\n$/, ""), "```");
  parts.push("", `<!-- ${MARKER}:${fingerprint(item)} -->`);
  return parts.join("\n");
}
