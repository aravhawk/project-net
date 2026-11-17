"use client";

import Link from "next/link";
import { ArrowRightIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { KindMark } from "@/components/entry/kind-mark";
import { TrySignal } from "@/components/entry/try-signal";
import { Keys } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";

const KINDS = ["project", "update", "research", "ask", "note"] as const;

function Row({ term, line, children, className }: { term: string; line: string; children: React.ReactNode; className?: string }) {
  return (
    <li className={cn(className, "grid gap-x-8 gap-y-3 py-6 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center")}>
      <div className="min-w-0">
        <h2 className="type-display text-[1.375rem] leading-tight text-ink">{term}</h2>
        <p className="mt-1 text-[15px] leading-relaxed text-ink-2">{line}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 sm:justify-end">{children}</div>
    </li>
  );
}

/** The last onboarding step: the four ideas the network runs on, each shown with the real thing. */
/** `slots` is null for administrators, who invite without a limit. */
export function Basics({ slots, shortcut }: { slots: number | null; shortcut: readonly string[] }) {
  return (
    <div className="grid gap-8">
      <ul className="m-0 list-none divide-y divide-rule border-y border-rule p-0">
        <Row term="Signal" line="The only reaction here. Authors see who sent one; everyone else sees the count.">
          <TrySignal />
        </Row>
        <Row term="Entries" line="Everything posted is one of five kinds, filed in one space.">
          <span className="flex max-w-[15rem] flex-wrap gap-x-4 gap-y-1.5 sm:justify-end">
            {KINDS.map((k) => (
              <KindMark key={k} kind={k} />
            ))}
          </span>
        </Row>
        <Row
          term="Invitations"
          line={
            slots === null
              ? "You can invite without limit. If someone you invite is removed for serious abuse, you get a warning."
              : `You have ${slots} invitations for life. If someone you invite is removed for serious abuse, you get a warning.`
          }
        >
          <span aria-hidden className="grid grid-flow-col gap-[3px]">
            {Array.from({ length: Math.min(slots ?? 12, 12) }, (_, i) => (
              <span key={i} className="h-5 w-2.5 rounded-[2px] border border-rule-strong" />
            ))}
          </span>
        </Row>
        <Row term="Anywhere" line="Jump to any page, person or action from the keyboard." className="max-sm:hidden">
          <Keys keys={shortcut} decorative={false} className="gap-1.5" keyClassName="h-8 min-w-8 px-2.5 text-sm text-ink" />
        </Row>
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="signal" size="lg" className="h-12 px-6">
          <Link href="/home">
            Enter
            <ArrowRightIcon aria-hidden />
          </Link>
        </Button>
        <Button asChild variant="ghost" size="lg" className="h-12">
          <Link href="/new">Post your first entry</Link>
        </Button>
      </div>
    </div>
  );
}
