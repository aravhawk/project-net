"use client";

import { usePathname } from "next/navigation";
import { UnderlineTabs } from "@/components/feed/tabs";

const ITEMS = [
  { href: "/settings", label: "Profile" },
  { href: "/settings/identity", label: "Identity" },
  { href: "/settings/preferences", label: "Preferences" },
  { href: "/settings/usage", label: "Usage" },
  { href: "/settings/account", label: "Account" },
];

/** Section tabs for settings. Scrolls sideways on narrow screens instead of wrapping. */
export function SettingsNav() {
  const pathname = usePathname();
  const active = ITEMS.find((i) => i.href !== "/settings" && pathname.startsWith(i.href))?.href ?? (pathname === "/settings" ? "/settings" : null);
  return (
    <div className="-mx-4 overflow-x-auto px-4 sm:-mx-6 sm:px-6 no-scrollbar">
      <UnderlineTabs
        label="Settings sections"
        items={ITEMS.map((i) => ({ ...i, active: i.href === active }))}
        className="min-w-max"
      />
    </div>
  );
}
