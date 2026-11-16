import { ViewTransition } from "react";
import { cn } from "@/lib/utils";

/**
 * Page scaffolding inside the app shell.
 * <Page main aside>: reading column (max 44rem) + optional right rail (xl+, stacks below on smaller screens).
 */
export function Page({
  children,
  aside,
  wide = false,
  className,
}: {
  children: React.ReactNode;
  aside?: React.ReactNode;
  wide?: boolean;
  className?: string;
}) {
  // One left edge for every page: the block is centered as a whole, and the reading column always sits at its
  // left. Single-column pages therefore start exactly where pages with a rail start, so titles never jump
  // sideways when navigating.
  // The page swap (route change, or a loading skeleton giving way to its content) is one short crossfade owned
  // here, so every route, skeleton and page shares it. Nothing else animates on navigation: updates inside a
  // page (tabs, filters, feed boundaries) never trigger it. See the view-transition rules in globals.css.
  return (
    <ViewTransition enter="pn-in" exit="pn-out" default="none">
      <div
        className={cn(
          "mx-auto w-full max-w-[71.5rem] pb-28 md:pb-16 xl:pr-6",
          aside && "xl:grid xl:grid-cols-[minmax(0,44rem)_18rem] xl:gap-10",
          className,
        )}
      >
        <div className={cn("min-w-0", !aside && (wide ? "max-w-[64rem]" : "max-w-[44rem]"))}>{children}</div>
        {aside ? (
          <aside className="mt-10 grid content-start gap-8 px-4 sm:px-6 xl:sticky xl:top-8 xl:mt-8 xl:px-0">{aside}</aside>
        ) : null}
      </div>
    </ViewTransition>
  );
}

/** Page title block. Serif title, optional description and actions on the right. */
export function PageHeader({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("px-4 pt-6 pb-5 sm:px-6 md:pt-10", className)}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="type-display text-[2rem] leading-[1.1] text-ink md:text-[2.5rem]">{title}</h1>
          {description ? <p className="mt-2 max-w-[60ch] text-[15px] leading-relaxed text-ink-2">{description}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
      {children}
    </header>
  );
}

/** Right-rail section with a small heading. */
export function RailSection({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-sm font-semibold text-ink">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Composed empty state: what this is, and how to fill it. */
export function EmptyState({
  title,
  body,
  action,
  icon,
  className,
}: {
  title: string;
  body?: React.ReactNode;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid justify-items-start gap-4 px-4 py-12 sm:px-6", className)}>
      {icon ? <div className="text-ink-3 [&_svg]:size-5">{icon}</div> : null}
      <div className="grid gap-1.5">
        <p className="type-display text-[1.375rem] leading-tight text-ink">{title}</p>
        {body ? <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">{body}</p> : null}
      </div>
      {action}
    </div>
  );
}
