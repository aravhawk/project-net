"use client";

import { useEffect, useRef } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";

/** GET form. Focuses on devices with a fine pointer only, so phones do not open the keyboard unasked. */
export function SearchBox({ defaultValue, kind }: { defaultValue?: string; kind?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (window.matchMedia("(hover: hover) and (pointer: fine)").matches) ref.current?.focus();
  }, []);
  return (
    <form action="/search" role="search" className="flex gap-2">
      <label htmlFor="q" className="sr-only">
        Search members and entries
      </label>
      <div className="relative min-w-0 flex-1">
        <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
        <Input
          ref={ref}
          id="q"
          name="q"
          type="search"
          defaultValue={defaultValue}
          placeholder="Search by name, handle, title, or text"
          autoComplete="off"
          enterKeyHint="search"
          className="h-11 pl-9 text-base sm:text-[15px]"
        />
      </div>
      {kind ? <input type="hidden" name="kind" value={kind} /> : null}
      <Button type="submit" size="lg">
        Search
      </Button>
    </form>
  );
}
