export type Finding = {
  path: string;
  line: number;
  start_line?: number;
  severity: "high" | "medium" | "low";
  title: string;
  body: string;
  suggestion?: string;
};

export type ChangedFile = { filename: string; status: string; patch?: string };

/** The new-file line numbers a review comment can attach to: added lines and the context around them. */
export function commentableLines(patch: string): Set<number> {
  const lines = new Set<number>();
  let next = 0;
  for (const row of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (hunk) {
      next = Number(hunk[1]);
      continue;
    }
    if (next === 0 || row.startsWith("\\")) continue;
    if (row.startsWith("-")) continue;
    lines.add(next);
    next += 1;
  }
  return lines;
}

/** Returns one message per finding that cannot be placed on the diff; an empty list means all of them can. */
export function anchorProblems(findings: Finding[], files: ChangedFile[]): string[] {
  const byPath = new Map(files.map((file) => [file.filename, file]));
  const problems: string[] = [];
  findings.forEach((finding, index) => {
    const label = `finding ${index + 1} (${finding.path}:${finding.line})`;
    const file = byPath.get(finding.path);
    if (!file) return void problems.push(`${label}: this file is not part of the pull request`);
    if (!file.patch) return void problems.push(`${label}: GitHub has no diff for this file (binary or too large)`);
    const lines = commentableLines(file.patch);
    if (!lines.has(finding.line)) return void problems.push(`${label}: line ${finding.line} is outside the changed hunks`);
    if (finding.start_line === undefined) return;
    if (finding.start_line >= finding.line) return void problems.push(`${label}: start_line must be less than line`);
    for (let l = finding.start_line; l <= finding.line; l++) {
      if (!lines.has(l)) return void problems.push(`${label}: start_line ${finding.start_line} is outside the changed hunks`);
    }
  });
  return problems;
}

/** A stable id for a finding that survives the line moving, so a later push does not post it again. */
export function fingerprint(finding: Pick<Finding, "path" | "title">): string {
  const text = `${finding.path}\n${finding.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

export const MARKER = "pn-review";

export function markerFor(finding: Pick<Finding, "path" | "title">): string {
  return `<!-- ${MARKER}:${fingerprint(finding)} -->`;
}

export function fingerprintsIn(body: string): string[] {
  return [...body.matchAll(new RegExp(`<!-- ${MARKER}:([a-z0-9]+) -->`, "g"))].map((match) => match[1]);
}

const LABELS = { high: "High", medium: "Medium", low: "Low" } as const;

export function commentBody(finding: Finding): string {
  const parts = [`**${LABELS[finding.severity]}: ${finding.title}**`, "", finding.body.trim()];
  if (finding.suggestion !== undefined) parts.push("", "```suggestion", finding.suggestion.replace(/\n$/, ""), "```");
  parts.push("", markerFor(finding));
  return parts.join("\n");
}
