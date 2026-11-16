"use client";

import { useSyncExternalStore } from "react";
import { Keys } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";

type NavigatorWithHints = Navigator & { userAgentData?: { platform?: string } };

/** Macs, iPhones and iPads use Command; Windows, Linux, ChromeOS, Android and the rest use Ctrl. */
export function isApplePlatform(): boolean {
  const nav = navigator as NavigatorWithHints;
  const platform = nav.userAgentData?.platform || nav.platform || "";
  return /Mac|iPhone|iPad|iPod/i.test(platform) || /Macintosh|iPhone|iPad|iPod/i.test(nav.userAgent);
}

/**
 * The shortcut modifier for this device: "⌘" or "Ctrl", and null on the server and during hydration. The platform is
 * unknowable there, so the hint is drawn once the client has chosen (fading in) rather than printing a Mac key and
 * swapping it for "Ctrl" right after hydration.
 */
export function useModifierKey(): "⌘" | "Ctrl" | null {
  return useSyncExternalStore(
    () => () => {},
    () => (isApplePlatform() ? "⌘" : "Ctrl"),
    () => null,
  );
}

/** The key combination for opening search, as keycaps. Renders nothing until the platform is known. */
export function SearchShortcut({ className }: { className?: string }) {
  const mod = useModifierKey();
  if (!mod) return null;
  return <Keys keys={[mod, "K"]} className={cn("animate-in fade-in-0 duration-300", className)} />;
}
