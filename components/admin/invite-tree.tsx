"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { haptic } from "@/lib/haptics";
import { memberNo, shortTime } from "@/lib/format";
import { Button } from "@/components/ui/button";
import type { Role } from "@/lib/roles";
import { ROLE_LABEL } from "@/lib/moderation/labels";
import { VerifiedMark } from "@/components/member/verified-mark";

export type InviteTreeNode = {
  id: string;
  handle: string;
  legalName: string;
  verified: boolean;
  memberNo: number;
  role: Role;
  status: "pending_verification" | "active" | "suspended" | "banned" | "deleted";
  joinedAt: Date | string;
  descendants: number;
  children: InviteTreeNode[];
};

type Flat = { node: InviteTreeNode; depth: number; parentId: string | null; setSize: number; pos: number };

function flatten(roots: InviteTreeNode[], expanded: Set<string>): Flat[] {
  const out: Flat[] = [];
  const walk = (nodes: InviteTreeNode[], depth: number, parentId: string | null) => {
    nodes.forEach((node, i) => {
      out.push({ node, depth, parentId, setSize: nodes.length, pos: i + 1 });
      if (node.children.length > 0 && expanded.has(node.id)) walk(node.children, depth + 1, node.id);
    });
  };
  walk(roots, 0, null);
  return out;
}

function allBranchIds(roots: InviteTreeNode[]) {
  const ids: string[] = [];
  const walk = (n: InviteTreeNode) => {
    if (n.children.length > 0) ids.push(n.id);
    n.children.forEach(walk);
  };
  roots.forEach(walk);
  return ids;
}

/**
 * The invite lineage as an ARIA tree. One tab stop; arrow keys move, Right/Left expand and collapse (or step into
 * and out of a branch), Home/End jump, Enter opens the member. Rendered flat with aria-level so only visible rows
 * are in the DOM, which keeps a large network cheap.
 */
export function InviteTree({ roots }: { roots: InviteTreeNode[] }) {
  const router = useRouter();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(roots.filter((r) => r.role === "founder").map((r) => r.id)));
  const [focusId, setFocusId] = useState<string | null>(roots[0]?.id ?? null);
  const refs = useRef(new Map<string, HTMLLIElement>());

  const flat = useMemo(() => flatten(roots, expanded), [roots, expanded]);
  const branches = useMemo(() => allBranchIds(roots), [roots]);
  const index = flat.findIndex((f) => f.node.id === focusId);
  const tabbableId = index >= 0 ? focusId : (flat[0]?.node.id ?? null);

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusId(id);
    refs.current.get(id)?.focus();
  };
  const setOpen = (id: string, open: boolean) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });

  function onKeyDown(e: React.KeyboardEvent, i: number) {
    const row = flat[i];
    const hasKids = row.node.children.length > 0;
    const open = expanded.has(row.node.id);
    switch (e.key) {
      case "ArrowDown":
        focusRow(flat[i + 1]?.node.id);
        break;
      case "ArrowUp":
        focusRow(flat[i - 1]?.node.id);
        break;
      case "Home":
        focusRow(flat[0]?.node.id);
        break;
      case "End":
        focusRow(flat[flat.length - 1]?.node.id);
        break;
      case "ArrowRight":
        if (hasKids && !open) setOpen(row.node.id, true);
        else if (hasKids && open) focusRow(flat[i + 1]?.node.id);
        break;
      case "ArrowLeft":
        if (hasKids && open) setOpen(row.node.id, false);
        else if (row.parentId) focusRow(row.parentId);
        break;
      case " ":
        if (hasKids) setOpen(row.node.id, !open);
        break;
      case "Enter":
        router.push(`/mod/members/${row.node.handle}`);
        break;
      default:
        return;
    }
    e.preventDefault();
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 pb-3 sm:px-6">
        <p className="max-w-[60ch] text-[13px] leading-snug text-ink-3">
          Arrow keys move through the tree. Right and left open and close a branch. Enter opens the member.
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" data-haptic="selection" onClick={() => setExpanded(new Set(branches))} disabled={branches.length === 0}>
            Expand all
          </Button>
          <Button type="button" variant="outline" size="sm" data-haptic="selection" onClick={() => setExpanded(new Set())} disabled={expanded.size === 0}>
            Collapse all
          </Button>
        </div>
      </div>

      <ul role="tree" aria-label="Invite tree" className="border-y border-rule">
        {flat.map(({ node, depth, setSize, pos }, i) => {
          const hasKids = node.children.length > 0;
          const open = expanded.has(node.id);
          return (
            <li
              key={node.id}
              ref={(el) => {
                if (el) refs.current.set(node.id, el);
                else refs.current.delete(node.id);
              }}
              role="treeitem"
              aria-level={depth + 1}
              aria-setsize={setSize}
              aria-posinset={pos}
              aria-expanded={hasKids ? open : undefined}
              aria-selected={false}
              tabIndex={node.id === tabbableId ? 0 : -1}
              onFocus={() => setFocusId(node.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
              onClick={() => {
                setFocusId(node.id);
                if (!hasKids) return;
                haptic("selection");
                setOpen(node.id, !open);
              }}
              onDoubleClick={() => router.push(`/mod/members/${node.handle}`)}
              style={{ paddingInlineStart: `calc(var(--tree-pad, 1rem) + ${depth} * var(--tree-step, 1.25rem))` }}
              className={cn(
                "[--tree-pad:1rem] [--tree-step:1rem] sm:[--tree-pad:1.5rem] sm:[--tree-step:1.5rem]",
                "relative flex min-h-11 cursor-default flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-rule py-2 pr-4 outline-none last:border-b-0 sm:pr-6",
                "transition-colors hover:bg-paper-2/60 focus-visible:bg-paper-2 focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-inset",
              )}
            >
              <span aria-hidden className="grid size-5 shrink-0 place-items-center text-ink-3">
                {hasKids ? <CaretRightIcon weight="bold" className={cn("size-3.5 transition-transform", open && "rotate-90")} /> : null}
              </span>
              <span className="flex min-w-0 flex-1 basis-48 flex-wrap items-baseline gap-x-2">
                <span className="flex min-w-0 items-center gap-1">
                  <span className="truncate text-[15px] font-medium text-ink">{node.legalName}</span>
                  {node.verified ? <VerifiedMark /> : null}
                </span>
                {node.status === "deleted" ? null : <span className="truncate text-[13px] text-ink-3">@{node.handle}</span>}
              </span>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-8 text-[13px] text-ink-2 sm:pl-0">
                {node.role !== "member" ? <span>{ROLE_LABEL[node.role]}</span> : null}
                {node.status !== "active" ? (
                  <span className={cn(node.status === "banned" && "text-danger")}>
                    {node.status === "pending_verification" ? "Pending" : node.status === "banned" ? "Banned" : node.status === "deleted" ? "Deleted" : "Suspended"}
                  </span>
                ) : null}
                {hasKids ? <span className="type-meta">{node.descendants} below</span> : null}
                <span className="type-meta">{memberNo(node.memberNo)}</span>
                <span className="type-meta">{shortTime(node.joinedAt)}</span>
                <Link
                  href={`/mod/members/${node.handle}`}
                  tabIndex={-1}
                  aria-label={`Open ${node.legalName}`}
                  onClick={(e) => e.stopPropagation()}
                  className="inline-flex h-8 items-center rounded-md px-2 text-signal underline underline-offset-2 hover:bg-signal-wash"
                >
                  Open
                </Link>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
