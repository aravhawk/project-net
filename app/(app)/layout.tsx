import { ViewTransition } from "react";
import { CommandPalette } from "@/components/shell/command-palette";
import Link from "next/link";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getSlotSummary } from "@/lib/invites/slots";
import { loadMemberRef } from "@/lib/members/refs";
import { clerkEnabled } from "@/lib/env";
import { Button } from "@/components/ui/button";
import { RailNav, TabBar, type NavViewer } from "@/components/shell/nav";
import { AccountMenu } from "@/components/shell/account-menu";
import { Wordmark } from "@/components/shell/wordmark";
import { SlotMeter } from "@/components/shell/slot-meter";

/** Authenticated shell: md icon rail, lg labelled rail, mobile top bar + bottom tabs. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const viewer = await requireActiveMember();
  const db = await getDb();
  const [ref, slots] = await Promise.all([loadMemberRef(db, viewer.id), getSlotSummary(db, viewer.id)]);
  const nav: NavViewer = {
    handle: viewer.handle,
    legalName: viewer.legalName,
    memberNo: viewer.memberNo,
    avatarUrl: ref?.avatarUrl ?? null,
    role: viewer.role,
    invitesAvailable: slots.unlimited ? Number.MAX_SAFE_INTEGER : slots.available,
  };

  return (
    <div className="min-h-dvh md:grid md:grid-cols-[4.5rem_minmax(0,1fr)] lg:grid-cols-[15.5rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-paper focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>

      {/* Desktop / tablet rail */}
      <header className="sticky top-0 hidden h-dvh flex-col gap-6 border-r border-rule px-3 py-5 md:flex lg:px-4">
        <div className="px-1 lg:px-1.5">
          <Wordmark compact className="lg:hidden" />
          <Wordmark className="hidden lg:inline-flex" />
        </div>
        <Button asChild variant="signal" className="md:size-10 md:px-0 lg:h-10 lg:w-full lg:px-4">
          <Link href="/new" aria-label="New entry">
            <PlusIcon weight="bold" />
            <span className="md:sr-only lg:not-sr-only">New entry</span>
          </Link>
        </Button>
        <RailNav viewer={nav} />
        <div className="mt-auto grid gap-4">
          <SlotMeter slots={slots} className="hidden lg:grid" />
          <AccountMenu viewer={nav} clerk={clerkEnabled} />
        </div>
      </header>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] items-center justify-between border-b pt-[env(safe-area-inset-top)] border-rule bg-paper/95 px-4 backdrop-blur-md md:hidden">
        <Wordmark />
        <div className="w-auto">
          <AccountMenu viewer={nav} clerk={clerkEnabled} compact />
        </div>
      </header>

      <main id="main" tabIndex={-1} className="min-w-0 outline-none">
        <ViewTransition default="page">{children}</ViewTransition>
      </main>

      <TabBar viewer={nav} />
      <CommandPalette handle={viewer.handle} staff={viewer.role !== "member"} />
    </div>
  );
}
