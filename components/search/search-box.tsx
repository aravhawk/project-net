"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { HashIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { suggestTagsAction } from "@/app/actions/mutes";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";

type Suggestion = { tag: string; count: number };

/**
 * GET form with as-you-type tag suggestions (a combobox: arrow keys move, Enter opens the tag, Escape closes;
 * Enter without a highlighted tag searches as usual). Focuses on devices with a fine pointer only, so phones do
 * not open the keyboard unasked.
 */
export function SearchBox({ defaultValue, kind }: { defaultValue?: string; kind?: string }) {
  const router = useRouter();
  const uid = useId();
  const ref = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const [value, setValue] = useState(defaultValue ?? "");
  const [items, setItems] = useState<Suggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  useEffect(() => {
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) ref.current?.focus();
  }, []);

  useEffect(() => {
    const q = value.trim().replace(/^#+/, "");
    const mine = ++seq.current;
    if (q.length < 2) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clearing stale suggestions when the query is too short
      setItems([]);
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        const res = await suggestTagsAction(q);
        if (mine !== seq.current) return;
        setItems(res.ok ? res.data : []);
        setActive(-1);
      } catch {
        if (mine === seq.current) setItems([]);
      }
    }, 180);
    return () => window.clearTimeout(t);
  }, [value]);

  const listId = `${uid}-list`;
  const expanded = open && items.length > 0;
  const go = (tag: string) => {
    setOpen(false);
    router.push(`/search?tag=${encodeURIComponent(tag)}`);
  };

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" && items.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a + 1) % items.length);
    } else if (e.key === "ArrowUp" && items.length > 0) {
      e.preventDefault();
      setOpen(true);
      setActive((a) => (a <= 0 ? items.length - 1 : a - 1));
    } else if (e.key === "Enter" && expanded && active >= 0) {
      e.preventDefault();
      go(items[active].tag);
    } else if (e.key === "Escape" && expanded) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
    }
  }

  return (
    <form action="/search" role="search" className="flex gap-2">
      <label htmlFor={`${uid}-q`} className="sr-only">
        Search members, entries, and tags
      </label>
      <div className="relative min-w-0 flex-1">
        <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
        <Input
          ref={ref}
          id={`${uid}-q`}
          name="q"
          type="search"
          role="combobox"
          aria-expanded={expanded}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={expanded && active >= 0 ? `${uid}-opt-${active}` : undefined}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          placeholder="Search by name, handle, title, text, or #tag"
          autoComplete="off"
          enterKeyHint="search"
          className="h-11 pl-9 text-base sm:text-[15px]"
        />
        <ul
          id={listId}
          role="listbox"
          aria-label="Tag suggestions"
          hidden={!expanded}
          className="absolute inset-x-0 top-full z-20 mt-1 overflow-hidden rounded-md border border-rule bg-popover py-1 shadow-paper"
        >
          {items.map((s, i) => (
            <li
              key={s.tag}
              id={`${uid}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              // Keep focus in the input so the list does not close before the click lands.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => go(s.tag)}
              onMouseEnter={() => setActive(i)}
              className={cn("flex min-h-11 cursor-pointer items-center gap-2 px-3 text-sm text-ink sm:min-h-9", i === active && "bg-paper-2")}
            >
              <HashIcon aria-hidden className="size-3.5 text-ink-3" />
              <span className="min-w-0 flex-1 truncate font-mono">{s.tag}</span>
              <span className="type-meta">{s.count}</span>
            </li>
          ))}
        </ul>
        <span role="status" aria-live="polite" className="sr-only">
          {expanded ? `${items.length} tag ${items.length === 1 ? "suggestion" : "suggestions"} available.` : ""}
        </span>
      </div>
      {kind ? <input type="hidden" name="kind" value={kind} /> : null}
      <Button type="submit" size="lg">
        Search
      </Button>
    </form>
  );
}
