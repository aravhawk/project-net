"use client";

import { useMemo, useState } from "react";
import { CaretRightIcon, FileIcon, FolderIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { buildFileTree, countFiles, folderStatus, type FileTreeFile, type FileTreeNode } from "@/lib/agents/file-tree";
import { DiffCounts } from "./diff-view";

function Dot({ status }: { status: "new" | "changed" | null }) {
  if (!status) return null;
  return (
    <>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full border border-signal", status === "new" && "bg-signal")} />
      <span className="sr-only">{status === "new" ? "New" : "Changed"}</span>
    </>
  );
}

function Node({
  node,
  depth,
  closed,
  toggle,
  selectedPath,
  onSelect,
}: {
  node: FileTreeNode;
  depth: number;
  closed: ReadonlySet<string>;
  toggle: (path: string) => void;
  selectedPath?: string;
  onSelect?: (path: string) => void;
}) {
  const indent = { paddingLeft: `${depth * 14 + 8}px` };
  const row = "flex h-8 w-full items-center gap-2 rounded-md pr-2 text-left text-[13px] transition-colors hover:bg-paper-2 max-sm:h-10";
  if (node.type === "file") {
    const selected = node.path === selectedPath;
    return (
      <li>
        <button
          type="button"
          style={indent}
          aria-current={selected ? "true" : undefined}
          onClick={() => onSelect?.(node.path)}
          data-haptic="selection"
          className={cn(row, selected && "bg-paper-2")}
        >
          <FileIcon className="size-4 shrink-0 text-ink-3" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{node.name}</span>
          <DiffCounts additions={node.file.additions} deletions={node.file.deletions} className="max-sm:hidden" />
          <Dot status={node.file.status} />
        </button>
      </li>
    );
  }
  const isClosed = closed.has(node.path);
  return (
    <li>
      <button type="button" style={indent} aria-expanded={!isClosed} onClick={() => toggle(node.path)} data-haptic="selection" className={row}>
        <CaretRightIcon weight="bold" aria-hidden className={cn("size-3 shrink-0 text-ink-3 transition-transform", !isClosed && "rotate-90")} />
        <FolderIcon className="size-4 shrink-0 text-ink-3" />
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{node.name}</span>
        <span className="type-meta">{countFiles(node)}</span>
        {isClosed ? <Dot status={folderStatus(node)} /> : null}
      </button>
      {isClosed ? null : (
        <ul>
          {node.children.map((child) => (
            <Node key={child.path} node={child} depth={depth + 1} closed={closed} toggle={toggle} selectedPath={selectedPath} onSelect={onSelect} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * The files the agent has touched, as a tree. A solid signal dot marks a new file and a hollow one a changed file; a
 * folded folder shows the dot of what is inside it. Plain props: the caller owns the selection.
 */
export function FileTreePanel({
  files,
  selectedPath,
  onSelect,
  className,
}: {
  files: readonly FileTreeFile[];
  selectedPath?: string;
  onSelect?: (path: string) => void;
  className?: string;
}) {
  const tree = useMemo(() => buildFileTree(files), [files]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (path: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  return (
    <section aria-label="Files" className={className}>
      <div className="flex items-baseline justify-between gap-3 px-2 pb-1">
        <h3 className="text-sm font-medium text-ink">Files</h3>
        <span className="type-meta">{files.length}</span>
      </div>
      {tree.length ? (
        <ul>
          {tree.map((node) => (
            <Node key={node.path} node={node} depth={0} closed={closed} toggle={toggle} selectedPath={selectedPath} onSelect={onSelect} />
          ))}
        </ul>
      ) : (
        <p className="px-2 py-3 text-[13px] text-ink-3">No files yet. They show up here as the agent writes them.</p>
      )}
      {tree.length ? (
        <p className="type-meta flex items-center gap-3 px-2 pt-2">
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full bg-signal" />
            New
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden className="size-1.5 rounded-full border border-signal" />
            Changed
          </span>
        </p>
      ) : null}
    </section>
  );
}
