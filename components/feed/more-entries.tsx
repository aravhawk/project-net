"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import type { EntryCard } from "@/lib/entries/cards";
import type { FeedScope } from "@/lib/feed/scope";
import { getRefreshEpoch, subscribeRefreshEpoch } from "@/lib/pull-to-refresh";
import { loadMoreAction } from "@/app/actions/feed";
import { EntryRow } from "@/components/entry/entry-row";
import { Button } from "@/components/ui/button";
import { ProjectRow } from "./project-row";

/**
 * Appends further pages after a server rendered first page. The first page's hairline list ends with a bottom
 * rule, so appended rows live in a second list that continues it.
 */
export function MoreEntries({
  scope,
  cursor,
  variant = "row",
  showSpace = true,
  collectionId,
}: {
  scope: FeedScope;
  cursor: string;
  variant?: "row" | "project";
  showSpace?: boolean;
  collectionId?: string;
}) {
  const [cards, setCards] = useState<EntryCard[]>([]);
  const [next, setNext] = useState<string | null>(cursor);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [pending, start] = useTransition();
  // A new first page (a different cursor) or a completed pull to refresh (the cursor can stay put while older entries were
  // edited or deleted) makes the pages loaded after it stale: drop them and start from the cursor again.
  const epoch = useSyncExternalStore(subscribeRefreshEpoch, getRefreshEpoch, () => 0);
  const [seen, setSeen] = useState({ cursor, epoch });
  if (seen.cursor !== cursor || seen.epoch !== epoch) {
    setSeen({ cursor, epoch });
    setCards([]);
    setNext(cursor);
    setError(null);
  }

  const load = () => {
    if (!next) return;
    start(async () => {
      setError(null);
      const res = await loadMoreAction(scope, next);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setCards((prev) => {
        const have = new Set(prev.map((c) => c.id));
        return [...prev, ...res.data.cards.filter((c) => !have.has(c.id))];
      });
      setNext(res.data.nextCursor);
      setAnnounce(`Loaded ${res.data.cards.length} more.`);
    });
  };

  return (
    <>
      {cards.length > 0 ? (
        <div className="divide-y divide-rule border-b border-rule animate-in fade-in-0 duration-200">
          {cards.map((c) => (variant === "project" ? <ProjectRow key={c.id} card={c} /> : <EntryRow key={c.id} card={c} showSpace={showSpace} collectionId={collectionId} />))}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3 px-4 py-6 sm:px-6">
        {next ? (
          <Button type="button" variant="outline" data-haptic="selection" onClick={load} disabled={pending} aria-busy={pending} className="min-w-28">
            {pending ? "Loading" : "Load more"}
          </Button>
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        ) : null}
        <span role="status" aria-live="polite" className="sr-only">
          {announce}
        </span>
      </div>
    </>
  );
}
