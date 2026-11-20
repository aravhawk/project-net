/**
 * Unified diffs for the recordings, so the `patch` of a `file` event is a real patch (it applies with `git apply`) and
 * its counts are computed, not typed in. Line based, quadratic, meant for files of a few hundred lines.
 */

export type FileDiff = { patch: string; additions: number; deletions: number };

const CONTEXT = 3;
const MAX_PREVIEW_CHARS = 100_000;
const MAX_PREVIEW_LINES = 600;

export function boundedUnifiedDiff(path: string, before: string | null, after: string): FileDiff | null {
  for (const text of [before ?? "", after]) {
    if (text.length > MAX_PREVIEW_CHARS || lines(text).length > MAX_PREVIEW_LINES) return null;
  }
  return unifiedDiff(path, before, after);
}

function lines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

type Op = { kind: " " | "-" | "+"; text: string };

function diffOps(a: string[], b: string[]): Op[] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      ops.push({ kind: " ", text: a[i] });
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) ops.push({ kind: "-", text: a[i++] });
    else ops.push({ kind: "+", text: b[j++] });
  }
  while (i < a.length) ops.push({ kind: "-", text: a[i++] });
  while (j < b.length) ops.push({ kind: "+", text: b[j++] });
  return ops;
}

/** A diff of `before` to `after` for `path`. `before` null means a new file. */
export function unifiedDiff(path: string, before: string | null, after: string): FileDiff {
  const ops = diffOps(lines(before ?? ""), lines(after));
  const additions = ops.filter((op) => op.kind === "+").length;
  const deletions = ops.filter((op) => op.kind === "-").length;
  const header = [before === null ? "--- /dev/null" : `--- a/${path}`, `+++ b/${path}`];
  if (additions === 0 && deletions === 0) return { patch: "", additions, deletions };

  const changed = ops.flatMap((op, index) => (op.kind === " " ? [] : [index]));
  const ranges: Array<[number, number]> = [];
  for (const index of changed) {
    const start = Math.max(0, index - CONTEXT);
    const end = Math.min(ops.length, index + CONTEXT + 1);
    const last = ranges[ranges.length - 1];
    if (last && start <= last[1]) last[1] = end;
    else ranges.push([start, end]);
  }

  const body: string[] = [];
  for (const [start, end] of ranges) {
    const slice = ops.slice(start, end);
    const oldBefore = ops.slice(0, start).filter((op) => op.kind !== "+").length;
    const newBefore = ops.slice(0, start).filter((op) => op.kind !== "-").length;
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    const oldStart = oldCount === 0 ? oldBefore : oldBefore + 1;
    const newStart = newCount === 0 ? newBefore : newBefore + 1;
    body.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`, ...slice.map((op) => op.kind + op.text));
  }
  return { patch: [...header, ...body].join("\n") + "\n", additions, deletions };
}
