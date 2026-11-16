"use client";

import { useState } from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { cn } from "@/lib/utils";

export type TabItem = { href: string; label: string; active: boolean };

/**
 * Link tabs with a sliding underline (motion layoutId). The underline moves on click, before the
 * server render finishes. Reduced motion: no slide.
 */
export function UnderlineTabs({ items, label, id, className }: { items: TabItem[]; label: string; id: string; className?: string }) {
  const reduce = useReducedMotion();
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
                  active ? "font-medium text-ink" : "text-ink-2 hover:text-ink",
                )}
              >
                {item.label}
                {active ? (
                  <motion.span
                    aria-hidden
                    layoutId={id}
                    transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 520, damping: 42 }}
                    className="absolute inset-x-0 -bottom-px h-[2px] bg-signal"
                  />
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
