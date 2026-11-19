"use client";

import { useEffect, useMemo, useState } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { fileDiffLines, languageForPath, type DiffLine } from "@/lib/agents/diff";
import type { HighlightedToken } from "@/lib/agents/highlight";
import { useAutoScroll } from "./auto-scroll";

const MAX_HIGHLIGHTED_LINES = 600;

/** The +N -N counts of a change: additions in signal, deletions in danger, in mono. */
export function DiffCounts({ additions, deletions, className }: { additions: number; deletions: number; className?: string }) {
  return (
    <span className={cn("inline-flex items-baseline gap-1.5 font-mono text-[11px] tabular-nums", className)}>
      <span className="text-signal">+{additions}</span>
      <span className="text-danger">-{deletions}</span>
    </span>
  );
}

function useHighlight(code: string, lang: ReturnType<typeof languageForPath>, delayMs: number) {
  const [result, setResult] = useState<HighlightedToken[][] | null>(null);
  useEffect(() => {
    if (!lang || !code) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      import("@/lib/agents/highlight")
        .then((m) => m.highlightLines(code, lang))
        .then((lines) => {
          if (!cancelled) setResult(lines);
        })
        .catch(() => {});
    }, delayMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, lang, delayMs]);
  return result;
}

function Code({ line, tokens }: { line: DiffLine; tokens?: HighlightedToken[] }) {
  if (!tokens || tokens.map((t) => t.text).join("") !== line.text) return <>{line.text || " "}</>;
  return (
    <>
      {tokens.map((t, i) => (
        <span key={i} style={{ "--c-l": t.light, "--c-d": t.dark } as React.CSSProperties} className={t.light ? "text-(--c-l) dark:text-(--c-d)" : undefined}>
          {t.text}
        </span>
      ))}
    </>
  );
}

/**
 * Code as the agent writes it: a new file as all additions or an edit as a unified diff, with +/- gutters (signal wash
 * for added lines, danger wash for removed ones), line numbers, and syntax color from shiki, loaded on first use.
 * While `streaming` the body follows the last line and a cursor blinks after it. Long diffs show their first lines with
 * a button for the rest. `bare` drops the header when a row above already names the file.
 */
export function DiffView({
  path,
  status,
  additions,
  deletions,
  patch,
  content,
  streaming = false,
  bare = false,
  collapsedLines = 16,
  className,
}: {
  path: string;
  status?: "new" | "changed";
  additions: number;
  deletions: number;
  patch?: string;
  content?: string;
  streaming?: boolean;
  bare?: boolean;
  collapsedLines?: number;
  className?: string;
}) {
  const lines = useMemo(() => fileDiffLines({ patch, content }), [patch, content]);
  const lang = languageForPath(path);
  const codeLines = useMemo(() => lines.filter((l) => l.kind === "add" || l.kind === "ctx").slice(0, MAX_HIGHLIGHTED_LINES), [lines]);
  const code = useMemo(() => codeLines.map((l) => l.text).join("\n"), [codeLines]);
  const codeIndexOf = useMemo(() => {
    let n = -1;
    return lines.map((l) => (l.kind === "add" || l.kind === "ctx" ? ++n : -1));
  }, [lines]);
  const highlighted = useHighlight(code, lang, streaming ? 160 : 0);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpen] = useState(true);
  const { scrollerRef, contentRef, onScroll } = useAutoScroll<HTMLDivElement>(streaming);

  const clipped = !streaming && !expanded && lines.length > collapsedLines;
  const visible = clipped ? lines.slice(0, collapsedLines) : lines;

  return (
    <figure className={cn("overflow-hidden rounded-md border border-rule bg-paper", className)}>
      {bare ? null : (
        <figcaption>
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            data-haptic="selection"
            className="flex w-full items-center gap-2 border-b border-rule bg-paper-2/60 px-3 py-1.5 text-left transition-colors hover:bg-paper-2"
          >
            <CaretRightIcon weight="bold" className={cn("size-3 shrink-0 text-ink-3 transition-transform", open && "rotate-90")} />
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{path}</span>
            {status ? <span className="type-meta shrink-0">{status === "new" ? "new" : "changed"}</span> : null}
            <DiffCounts additions={additions} deletions={deletions} />
          </button>
        </figcaption>
      )}
      {open ? (
        <div ref={scrollerRef} onScroll={onScroll} data-no-pull-refresh tabIndex={0} role="region" aria-label={`Changes to ${path}`} className="max-h-72 overflow-auto overscroll-contain [scrollbar-width:thin]">
          <div ref={contentRef} className="w-max min-w-full py-1 font-mono text-xs leading-5">
            {visible.map((line, i) => {
              if (line.kind === "hunk") {
                return (
                  <div key={i} className="px-3 py-0.5 text-ink-3">
                    {line.text}
                  </div>
                );
              }
              const add = line.kind === "add";
              const del = line.kind === "del";
              return (
                <div key={i} className={cn("flex whitespace-pre", add && "bg-signal-wash/40", del && "bg-danger-wash/50")}>
                  <span aria-hidden className={cn("w-10 shrink-0 pr-2 text-right text-ink-3 select-none", add && "bg-signal-wash", del && "bg-danger-wash")}>
                    {line.newNo ?? line.oldNo}
                  </span>
                  <span aria-hidden className={cn("w-5 shrink-0 text-center select-none", add && "bg-signal-wash text-signal", del && "bg-danger-wash text-danger", !add && !del && "text-ink-3")}>
                    {add ? "+" : del ? "-" : ""}
                  </span>
                  <span className={cn("pr-3 pl-2 text-ink", del && "text-ink-2")}>
                    <Code line={line} tokens={del ? undefined : highlighted?.[codeIndexOf[i]]} />
                    {streaming && i === visible.length - 1 ? <span aria-hidden className="pn-caret ml-px inline-block h-3.5 w-[2px] translate-y-0.5 bg-signal" /> : null}
                  </span>
                </div>
              );
            })}
            {lines.length === 0 ? <p className="px-3 py-2 text-ink-3">No changes to show.</p> : null}
          </div>
        </div>
      ) : null}
      {open && clipped ? (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          data-haptic="selection"
          className="w-full border-t border-rule bg-paper-2/60 px-3 py-1.5 text-left font-mono text-[11px] text-ink-2 transition-colors hover:bg-paper-2 hover:text-ink"
        >
          Show {lines.length - collapsedLines} more lines
        </button>
      ) : null}
    </figure>
  );
}
