/** Unified diff parsing for the diff view. Pure, so it is tested without a browser. */

export type DiffLineKind = "add" | "del" | "ctx" | "hunk";

export type DiffLine = {
  kind: DiffLineKind;
  /** The line without its leading +, - or space. For a hunk header, the whole "@@ ... @@" text. */
  text: string;
  /** Line number in the old file, null for an added line or a hunk header. */
  oldNo: number | null;
  /** Line number in the new file, null for a removed line or a hunk header. */
  newNo: number | null;
};

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Parses a unified diff. File headers (---, +++, diff, index) are skipped; lines before the first hunk are ignored. */
export function parseUnifiedDiff(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of patch.replace(/\r\n/g, "\n").split("\n")) {
    const hunk = HUNK.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: raw, oldNo: null, newNo: null });
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue;
    const mark = raw[0];
    if (mark === "+") lines.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++ });
    else if (mark === "-") lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null });
    else if (mark === " ") lines.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    else if (raw === "") {
      const last = lines[lines.length - 1];
      if (last && last.kind !== "hunk") lines.push({ kind: "ctx", text: "", oldNo: oldNo++, newNo: newNo++ });
    }
  }
  while (lines.length && lines[lines.length - 1].kind === "ctx" && lines[lines.length - 1].text === "") lines.pop();
  return lines;
}

/** A whole new file as diff lines: every line is an addition. */
export function contentToDiffLines(content: string): DiffLine[] {
  const rows = content.replace(/\r\n/g, "\n").split("\n");
  if (rows.length > 1 && rows[rows.length - 1] === "") rows.pop();
  return rows.map((text, i) => ({ kind: "add", text, oldNo: null, newNo: i + 1 }));
}

/** The diff lines of a file event: its patch when it has one, otherwise its full content, otherwise nothing. */
export function fileDiffLines(file: { patch?: string; content?: string }): DiffLine[] {
  if (file.patch) return parseUnifiedDiff(file.patch);
  if (file.content !== undefined) return contentToDiffLines(file.content);
  return [];
}

/** Counts added and removed lines in parsed diff lines. */
export function countDiffLines(lines: readonly DiffLine[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.kind === "add") additions++;
    else if (l.kind === "del") deletions++;
  }
  return { additions, deletions };
}

/** The highlighting languages the diff view loads. Anything else is shown as plain text. */
export const DIFF_LANGUAGES = ["ts", "tsx", "js", "json", "css", "html"] as const;
export type DiffLanguage = (typeof DIFF_LANGUAGES)[number];

const EXTENSION_LANGUAGE: Record<string, DiffLanguage> = {
  ts: "ts",
  mts: "ts",
  cts: "ts",
  tsx: "tsx",
  js: "js",
  jsx: "js",
  mjs: "js",
  cjs: "js",
  json: "json",
  css: "css",
  html: "html",
  htm: "html",
};

/** The language for a file path by its extension, or null when there is no grammar for it. */
export function languageForPath(path: string): DiffLanguage | null {
  const dot = path.lastIndexOf(".");
  if (dot < 0 || path.lastIndexOf("/") > dot) return null;
  return EXTENSION_LANGUAGE[path.slice(dot + 1).toLowerCase()] ?? null;
}
