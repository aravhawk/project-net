"use client";

import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { openPalette } from "@/components/shell/command-palette";

/** Opens search from the phone top bar, where there is no keyboard shortcut and no rail. */
export function SearchButton() {
  return (
    <Button type="button" variant="ghost" size="icon" aria-label="Search" aria-haspopup="dialog" data-haptic="selection" onClick={openPalette}>
      <MagnifyingGlassIcon className="size-5" />
    </Button>
  );
}

/** A text button that opens search, for pages that send people to find something. */
export function SearchOpener({ children }: { children: React.ReactNode }) {
  return (
    <Button type="button" variant="outline" size="sm" aria-haspopup="dialog" data-haptic="selection" onClick={openPalette}>
      {children}
    </Button>
  );
}
