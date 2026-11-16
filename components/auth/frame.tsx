import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/shell/wordmark";
import { cn } from "@/lib/utils";

/**
 * Editorial frame for every page outside the signed-in shell (sign in, join, onboarding, suspended).
 * From lg up: a quiet left panel with one serif line, the form on the right. Below lg: wordmark, then the form.
 * `line` is the one calm sentence. Width is the form column: "narrow" (sign in), "default", "wide" (onboarding steps).
 */
export function AuthFrame({
  children,
  line,
  detail,
  width = "default",
  headerAction,
}: {
  children: ReactNode;
  line: ReactNode;
  detail?: ReactNode;
  width?: "narrow" | "default" | "wide";
  headerAction?: ReactNode;
}) {
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-paper focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>

      <aside className="relative hidden flex-col justify-between border-r border-rule bg-paper-2/50 px-10 py-9 lg:flex xl:px-16 xl:py-12">
        <Wordmark href="/" />
        <div className="max-w-[26rem]">
          <p className="type-display text-balance text-[2.5rem] leading-[1.08] tracking-[-0.02em] text-ink xl:text-[3.25rem]">{line}</p>
          {detail ? <p className="mt-5 max-w-[22rem] text-[15px] leading-relaxed text-ink-2">{detail}</p> : null}
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 text-sm">
          <Link href="/conduct" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Code of conduct
          </Link>
          <Link href="/terms" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Terms
          </Link>
          <Link href="/privacy" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Privacy
          </Link>
        </nav>
      </aside>

      <div className="flex min-h-dvh flex-col">
        <header className="flex h-16 shrink-0 items-center justify-between px-4 sm:px-8 lg:justify-end lg:px-12">
          <Wordmark href="/" className="lg:hidden" />
          {headerAction}
        </header>
        <main
          id="main"
          className={cn(
            "mx-auto flex w-full flex-1 flex-col justify-center px-4 pt-4 pb-16 sm:px-8 lg:px-12 lg:pt-0",
            width === "narrow" && "max-w-[28rem] sm:max-w-[30rem]",
            width === "default" && "max-w-[34rem] sm:max-w-[38rem]",
            width === "wide" && "max-w-[40rem] sm:max-w-[44rem]",
          )}
        >
          {children}
        </main>
      </div>
    </div>
  );
}

/** Title block used at the top of the form column. The serif title is the page's h1. */
export function AuthHeading({ title, children, eyebrow }: { title: ReactNode; children?: ReactNode; eyebrow?: ReactNode }) {
  return (
    <div className="mb-8">
      {eyebrow ? <p className="type-meta mb-3">{eyebrow}</p> : null}
      <h1 className="type-display text-balance text-[2rem] leading-[1.1] tracking-[-0.015em] text-ink sm:text-[2.5rem]">{title}</h1>
      {children ? <div className="mt-3 max-w-[34rem] text-[15px] leading-relaxed text-ink-2 sm:text-base">{children}</div> : null}
    </div>
  );
}
