import { Suspense } from "react";
import { preconnect } from "react-dom";
import { CommandPalette } from "@/components/shell/command-palette";
import { NavigationProgress } from "@/components/shell/navigation-progress";
import { PullToRefresh } from "@/components/shell/pull-to-refresh";
import Link from "next/link";
import { PlusIcon } from "@phosphor-icons/react/dist/ssr";
import { isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { getViewerSlotSummary } from "@/lib/invites/slots";
import { cachedMemberRef } from "@/lib/members/refs";
import { clerkEnabled } from "@/lib/env";
import { getMediaBase } from "@/lib/media-config";
import { Button } from "@/components/ui/button";
import { RailNav, TabBar, type NavViewer } from "@/components/shell/nav";
import { SearchButton } from "@/components/shell/search-button";
import { AccountMenu } from "@/components/shell/account-menu";
import { Wordmark } from "@/components/shell/wordmark";
import { SlotMeter } from "@/components/shell/slot-meter";

/** Authenticated shell: md icon rail, lg labelled rail, mobile top bar + bottom tabs. */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  // Avatars and covers come from the media host. Opening that connection with the page's head, instead of when the
  // first image tag is parsed, takes the DNS and TLS setup off the first image. No crossOrigin: images are no-cors.
  const media = getMediaBase();
  if (media) preconnect(media.origin);
  const viewer = await requireActiveMember();
  // Two queries: the viewer row is already loaded, and the slot count is shared with the pages that show it too.
  const [ref, slots] = await Promise.all([cachedMemberRef(viewer.id), getViewerSlotSummary(viewer)]);
  const nav: NavViewer = {
    handle: viewer.handle,
    legalName: viewer.legalName,
    memberNo: viewer.memberNo,
    avatarUrl: ref?.avatarUrl ?? null,
    verified: ref?.verified ?? false,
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

      {/*
        Desktop / tablet rail. The account row is pinned to the bottom with real padding under it. Everything above it
        scrolls when the window is short (a laptop at 150% scaling is only about 670px tall), so the account row is
        never pushed past the bottom edge. The invitation meter, which the Invitations page repeats, steps aside on
        short windows to keep the rail calm.
      */}
      <header className="sticky top-0 hidden h-dvh flex-col gap-4 border-r border-rule px-3 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:flex lg:px-4">
        {/* -mx-1/px-1: room for focus rings, which a scrolling container would otherwise clip */}
        <div className="-mx-1 flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="px-1 lg:px-1.5">
            <Wordmark compact className="lg:hidden" />
            <Wordmark className="hidden lg:inline-flex" />
          </div>
          <Button asChild variant="signal" className="shrink-0 md:size-10 md:px-0 lg:h-10 lg:w-full lg:px-4">
            <Link href="/new" aria-label="New entry">
              <PlusIcon weight="bold" />
              <span className="md:sr-only lg:not-sr-only">New entry</span>
            </Link>
          </Button>
          <RailNav viewer={nav} />
        </div>
        <div className="grid shrink-0 gap-4">
          <SlotMeter slots={slots} className="hidden lg:grid [@media(max-height:46rem)]:hidden" />
          <AccountMenu viewer={nav} clerk={clerkEnabled} />
        </div>
      </header>

      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex h-[calc(3.5rem+env(safe-area-inset-top))] items-center justify-between border-b pt-[env(safe-area-inset-top)] border-rule bg-paper/95 px-4 backdrop-blur-md [view-transition-name:pn-topbar] md:hidden">
        <Wordmark />
        <div className="flex items-center gap-1">
          <SearchButton />
          <AccountMenu viewer={nav} clerk={clerkEnabled} compact />
        </div>
      </header>

      <main id="main" tabIndex={-1} className="min-w-0 outline-none">
        {children}
      </main>

      <TabBar viewer={nav} />
      <Suspense fallback={null}>
        <NavigationProgress />
      </Suspense>
      <PullToRefresh />
      <CommandPalette handle={viewer.handle} staff={isStaff(viewer)} administrator={viewer.role === "founder"} />
    </div>
  );
}
