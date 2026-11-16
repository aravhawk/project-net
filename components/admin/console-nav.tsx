"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

export type ConsoleNavItem = {
  href: string;
  label: string;
  /** Pending work shown as a quiet mono count. Hidden at zero. */
  count?: number;
  /** Active only on an exact path match (index tabs), otherwise any path below href. */
  exact?: boolean;
};

/**
 * Secondary navigation shared by the moderation and admin consoles. A horizontal tab row that scrolls on narrow
 * screens instead of wrapping. aria-current marks the active page.
 */
export function ConsoleNav({ items, label, className }: { items: ConsoleNavItem[]; label: string; className?: string }) {
  const path = usePathname();
  return (
    <nav aria-label={label} className={cn("-mx-4 no-scrollbar overflow-x-auto px-4 sm:-mx-6 sm:px-6", className)}>
      <ul className="flex min-w-max gap-6 border-b border-rule">
        {items.map((item) => {
          const active = item.exact ? path === item.href : path === item.href || path.startsWith(`${item.href}/`);
          return (
            <li key={item.href}>
              <Link
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "relative inline-flex h-11 items-center gap-2 text-[15px] whitespace-nowrap transition-colors",
                  active ? "font-medium text-ink" : "text-ink-2 hover:text-ink",
                )}
              >
                {item.label}
                {item.count ? (
                  <span className="type-meta">
                    <span aria-hidden>{item.count > 99 ? "99+" : item.count}</span>
                    <span className="sr-only">{item.count} waiting</span>
                  </span>
                ) : null}
                {active ? <span aria-hidden className="absolute inset-x-0 -bottom-px h-[2px] bg-signal" /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
