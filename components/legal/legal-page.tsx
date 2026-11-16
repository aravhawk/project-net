import Link from "next/link";
import type { ReactNode } from "react";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { LEGAL_UPDATED } from "@/lib/legal";

export type LegalSection = { title: string; body: ReactNode };

const LINKS = [
  { href: "/terms", label: "Terms of service" },
  { href: "/privacy", label: "Privacy policy" },
  { href: "/conduct", label: "Code of conduct" },
];

/** Shared layout for the public legal pages: calm serif title, numbered sections in a 44rem column. */
export function LegalPage({
  title,
  intro,
  sections,
  current,
}: {
  title: string;
  intro: ReactNode;
  sections: LegalSection[];
  current: "/terms" | "/privacy";
}) {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 w-full max-w-[88rem] items-center justify-between px-4 sm:px-8">
        <Wordmark href="/" />
        <Button asChild variant="outline" className="h-10 px-4">
          <Link href="/sign-in">Sign in</Link>
        </Button>
      </header>

      <main id="main" className="mx-auto w-full max-w-[44rem] px-4 pt-10 pb-24 sm:px-6 md:pt-16">
        <p className="type-meta">Last updated {LEGAL_UPDATED}</p>
        <h1 className="type-display mt-3 text-balance text-[2.5rem] leading-[1.05] tracking-[-0.02em] text-ink sm:text-[3.5rem]">
          {title}
        </h1>
        <div className="prose-pn mt-5 text-lg leading-relaxed text-ink-2">{intro}</div>

        <ol className="m-0 mt-12 list-none divide-y divide-rule border-y border-rule p-0">
          {sections.map((section, i) => (
            <li key={section.title} className="grid gap-x-6 gap-y-2 py-7 sm:grid-cols-[2.5rem_minmax(0,1fr)]">
              <span className="type-meta pt-2">{String(i + 1).padStart(2, "0")}</span>
              <div className="min-w-0">
                <h2 className="type-display text-[1.5rem] leading-snug text-ink">{section.title}</h2>
                <div className="prose-pn mt-2 text-base leading-relaxed text-ink-2">{section.body}</div>
              </div>
            </li>
          ))}
        </ol>

        <nav aria-label="Legal" className="mt-12 flex flex-wrap gap-x-6 text-sm">
          {LINKS.filter((l) => l.href !== current).map((l) => (
            <Link key={l.href} href={l.href} className="inline-flex h-10 items-center text-signal underline underline-offset-4">
              {l.label}
            </Link>
          ))}
        </nav>
      </main>
    </div>
  );
}
