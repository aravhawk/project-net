"use client";

import { useState } from "react";
import {
  CameraIcon,
  CaretRightIcon,
  FileMagnifyingGlassIcon,
  FilePlusIcon,
  GitBranchIcon,
  GlobeIcon,
  MagnifyingGlassIcon,
  PackageIcon,
  PencilSimpleIcon,
  TerminalWindowIcon,
  XIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/agents/format";
import { readGroupLabel, readGroupState, type ReadGroupItem, type ToolItem } from "@/lib/agents/run-view";
import type { ToolKind } from "@/lib/agents/events";
import { DrawCheck } from "./check-mark";
import { DiffCounts, DiffView } from "./diff-view";
import { useNow } from "./use-now";

/** One Phosphor icon per tool kind. A write that creates a file is told apart from an edit by its icon. */
export const TOOL_ICONS: Record<ToolKind, Icon> = {
  bash: TerminalWindowIcon,
  read: FileMagnifyingGlassIcon,
  write: FilePlusIcon,
  edit: PencilSimpleIcon,
  search: MagnifyingGlassIcon,
  install: PackageIcon,
  preview: GlobeIcon,
  screenshot: CameraIcon,
  git: GitBranchIcon,
};

type RowState = ToolItem["state"];

function LiveDuration({ startedAt }: { startedAt: number }) {
  const now = useNow(true, 1000);
  if (now <= 0) return null;
  return <>{formatDuration(now - startedAt)}</>;
}

function Row({
  icon: ToolIcon,
  label,
  detail,
  state,
  durationMs,
  startedAt,
  counts,
  expandable,
  open,
  onToggle,
  panelId,
  className,
}: {
  icon: Icon;
  label: string;
  detail?: string;
  state: RowState;
  durationMs?: number;
  startedAt?: number;
  counts?: { additions: number; deletions: number };
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  panelId: string;
  className?: string;
}) {
  const content = (
    <>
      <ToolIcon
        weight={state === "running" ? "bold" : "regular"}
        className={cn("size-4 shrink-0", state === "running" ? "pn-breathe text-signal" : state === "failed" ? "text-danger" : "text-ink-3")}
      />
      <span className={cn("max-w-[60%] shrink-0 truncate", state === "failed" ? "text-danger" : "text-ink")}>{label}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-3">{detail}</span>
      {counts ? <DiffCounts additions={counts.additions} deletions={counts.deletions} className="max-sm:hidden" /> : null}
      <span className="w-12 shrink-0 text-right font-mono text-[11px] text-ink-3 tabular-nums">
        {durationMs !== undefined ? formatDuration(durationMs) : state === "running" && startedAt !== undefined ? <LiveDuration startedAt={startedAt} /> : null}
      </span>
      <span className="grid size-4 shrink-0 place-items-center">
        {state === "done" ? <DrawCheck className="text-ink-2" /> : null}
        {state === "failed" ? <XIcon weight="bold" aria-label="Failed" className="size-3 text-danger" /> : null}
      </span>
      <CaretRightIcon weight="bold" aria-hidden className={cn("size-3 shrink-0 text-ink-3 transition-transform", open && "rotate-90", !expandable && "invisible")} />
    </>
  );
  const base = "flex min-h-8 w-full items-center gap-2.5 rounded-md px-2 py-1 text-left text-[13px] max-sm:min-h-10";
  if (!expandable) return <div className={cn(base, className)}>{content}</div>;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={panelId}
      onClick={onToggle}
      data-haptic="selection"
      className={cn(base, "transition-colors hover:bg-paper-2", className)}
    >
      {content}
    </button>
  );
}

/**
 * A tool call as one compact row: an icon for the kind of tool (pulsing while it runs), a one-line label, the file
 * path or command in mono, the time at the right, and a check that draws in when it succeeds. A failed row turns
 * danger and shows its error when opened; a finished one can show its output, and a write or edit its diff.
 */
export function ToolCallRow({ tool, defaultOpen = false, className }: { tool: ToolItem; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const expandable = Boolean(tool.error || tool.output || tool.file);
  const panelId = `tool-${tool.id}`;
  return (
    <div className={cn("min-w-0", className)} data-state={tool.state} data-tool={tool.tool}>
      <Row
        icon={TOOL_ICONS[tool.tool]}
        label={tool.label}
        detail={tool.detail}
        state={tool.state}
        durationMs={tool.durationMs}
        startedAt={tool.startedAt}
        counts={tool.file}
        expandable={expandable}
        open={open}
        onToggle={() => setOpen((o) => !o)}
        panelId={panelId}
      />
      {open && expandable ? (
        <div id={panelId} className="pn-enter mt-1 mb-2 ml-[1.625rem] grid grid-cols-1 gap-2 max-sm:ml-2">
          {tool.error ? <pre className="overflow-x-auto rounded-md bg-danger-wash px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-danger">{tool.error}</pre> : null}
          {tool.file ? <DiffView bare path={tool.file.path} additions={tool.file.additions} deletions={tool.file.deletions} patch={tool.file.patch} content={tool.file.content} streaming={tool.state === "running"} /> : null}
          {tool.output ? <pre className="max-h-48 overflow-auto rounded-md bg-paper-2 px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap text-ink-2">{tool.output}</pre> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Consecutive reads as one row ("Read 6 files"); open it to see each file. */
export function ReadGroupRow({ group, defaultOpen = false, className }: { group: ReadGroupItem; defaultOpen?: boolean; className?: string }) {
  const [open, setOpen] = useState(defaultOpen);
  const state = readGroupState(group);
  const duration = group.calls.every((c) => c.durationMs !== undefined) ? group.calls.reduce((sum, c) => sum + (c.durationMs ?? 0), 0) : undefined;
  const names = group.calls.map((c) => c.detail?.split("/").pop() ?? c.label).join(", ");
  const panelId = `reads-${group.id}`;
  return (
    <div className={cn("min-w-0", className)} data-state={state} data-tool="reads">
      <Row
        icon={TOOL_ICONS.read}
        label={readGroupLabel(group)}
        detail={names}
        state={state}
        durationMs={state === "running" ? undefined : duration}
        expandable
        open={open}
        onToggle={() => setOpen((o) => !o)}
        panelId={panelId}
      />
      {open ? (
        <div id={panelId} className="pn-enter mb-1 ml-[1.625rem] border-l border-rule pl-1 max-sm:ml-2">
          {group.calls.map((call) => (
            <ToolCallRow key={call.id} tool={call} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
