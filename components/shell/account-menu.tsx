"use client";

import Link from "next/link";
import { useTheme } from "next-themes";
import { useClerk } from "@clerk/nextjs";
import { forgetPushOnSignOut } from "@/lib/push/client";
import { DesktopIcon, MoonIcon, SignOutIcon, SunIcon, DotsThreeIcon } from "@phosphor-icons/react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/member/avatar";
import { VerifiedMark } from "@/components/member/verified-mark";
import { InstallMenuItem } from "@/components/pwa/install-controls";
import { memberNo } from "@/lib/format";
import { devSignOutAction } from "@/app/actions/session";
import { overflowItems, type NavViewer } from "./nav";

function ClerkSignOutItem() {
  const { signOut } = useClerk();
  return (
    <DropdownMenuItem data-haptic="tap" onSelect={() => void forgetPushOnSignOut().then(() => signOut({ redirectUrl: "/" }))}>
      <SignOutIcon /> Sign out
    </DropdownMenuItem>
  );
}

function DevSignOutItem() {
  return (
    <DropdownMenuItem data-haptic="tap" onSelect={() => devSignOutAction()}>
      <SignOutIcon /> Sign out
    </DropdownMenuItem>
  );
}

export function AccountMenu({ viewer, clerk, compact = false }: { viewer: NavViewer; clerk: boolean; compact?: boolean }) {
  const { theme, setTheme } = useTheme();
  // The compact menu is the phone's: the tab bar has five slots, so Saved, Invitations, Moderation and Admin live here.
  const more = compact ? overflowItems(viewer) : [];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex w-full min-w-0 items-center gap-2.5 rounded-md p-1.5 text-left transition-colors hover:bg-paper-2 aria-expanded:bg-paper-2 md:justify-center lg:justify-start"
        aria-label="Account menu"
      >
        <Avatar name={viewer.legalName} src={viewer.avatarUrl} size={compact ? 30 : 34} />
        {compact ? null : (
          <span className="min-w-0 flex-1 md:hidden lg:block">
            <span className="flex items-center gap-1 text-sm font-medium text-ink">
              <span className="truncate">{viewer.legalName}</span>
              {viewer.verified ? <VerifiedMark /> : null}
            </span>
            <span className="block font-mono text-[11px] text-ink-3">{memberNo(viewer.memberNo)}</span>
          </span>
        )}
        {compact ? null : <DotsThreeIcon className="size-4 text-ink-3 md:hidden lg:block" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align={compact ? "end" : "start"} side={compact ? "bottom" : "top"} className="w-60">
        <DropdownMenuLabel className="grid gap-0.5 font-normal">
          <span className="flex items-center gap-1 text-sm font-medium text-ink">
            <span className="truncate">{viewer.legalName}</span>
            {viewer.verified ? <VerifiedMark /> : null}
          </span>
          <span className="truncate text-xs text-ink-3">@{viewer.handle}</span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {more.length ? (
          <>
            {more.map(({ href, label, icon: Icon }) => (
              <DropdownMenuItem key={href} asChild>
                <Link href={href} data-haptic="selection" className="h-10">
                  <Icon /> {label}
                  {href === "/invites" ? (
                    <span className="ml-auto font-mono text-xs text-ink-3">
                      {viewer.invitesAvailable === Number.MAX_SAFE_INTEGER ? "Unlimited" : `${viewer.invitesAvailable} left`}
                    </span>
                  ) : null}
                </Link>
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem asChild>
          <Link href={`/u/${viewer.handle}`}>Profile</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/settings">Settings</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/welcome">How it works</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/report-bug">Report a bug</Link>
        </DropdownMenuItem>
        <InstallMenuItem />
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-ink-3">Appearance</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={theme ?? "system"} onValueChange={setTheme}>
          <DropdownMenuRadioItem value="system">
            <DesktopIcon /> System
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="light">
            <SunIcon /> Light
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon /> Dark
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        {clerk ? <ClerkSignOutItem /> : <DevSignOutItem />}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
