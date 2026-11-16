"use client";

import { useState } from "react";
import Link from "next/link";
import { cn } from "@/lib/utils";

export type TabItem = { href: string; label: string; active: boolean };

/**
 * Link tabs with an underline that grows in under the active tab and out from under the old one (a CSS transform, no
 * animation library, and the server already draws the right one). It changes on click, before the server render
 * finishes. Reduced motion turns the transition off globally (app/globals.css).
 */
export function UnderlineTabs({ items, label, className }: { items: TabItem[]; label: string; className?: string }) {
  const serverActive = items.find((i) => i.active)?.href ?? null;
  const [seen, setSeen] = useState(serverActive);
  const [clicked, setClicked] = useState<string | null>(null);
  if (seen !== serverActive) {
    setSeen(serverActive);
    setClicked(null);
  }
  const current = clicked ?? serverActive;

  return (
    <nav aria-label={label} className={className}>
      <ul className="flex gap-6 border-b border-rule">
        {items.map((item) => {
          const active = item.href === current;
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                scroll={false}
                aria-current={item.active ? "page" : undefined}
                data-haptic="selection"
                onClick={(e) => {
                  // A modified click opens elsewhere and never navigates this tab, so it must not move the underline.
                  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                  setClicked(item.href);
                }}
                className={cn(
                  "relative inline-flex h-11 items-center text-[15px] transition-colors",
                  "after:absolute after:inset-x-0 after:-bottom-px after:h-[2px] after:origin-center after:rounded-full after:bg-signal after:transition-transform after:duration-300 after:ease-out-quint",
                  active ? "font-medium text-ink after:scale-x-100" : "text-ink-2 after:scale-x-0 hover:text-ink",
                )}
              >
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
