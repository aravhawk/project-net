import type { Metadata } from "next";
import { requireStaff } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { modCounts } from "@/lib/moderation/queries";
import { Page, PageHeader } from "@/components/shell/page";
import { ConsoleNav, type ConsoleNavItem } from "@/components/admin/console-nav";

export const metadata: Metadata = { title: { default: "Moderation", template: "%s · Moderation" }, robots: { index: false } };

/** Moderators and founders. Every page below re-checks authorization; this layout also builds the section nav. */
export default async function ModLayout({ children }: { children: React.ReactNode }) {
  const viewer = await requireStaff();
  const counts = await modCounts(await getDb());
  const items: ConsoleNavItem[] = [
    { href: "/mod", label: "Flags", count: counts.flags, exact: true },
    { href: "/mod/images", label: "Images", count: counts.images },
    { href: "/mod/names", label: "Names", count: counts.names },
    { href: "/mod/appeals", label: "Appeals", count: counts.appeals },
    { href: "/mod/members", label: "Members" },
  ];
  if (viewer.role === "founder") items.push({ href: "/admin", label: "Admin" });

  return (
    <Page wide>
      <PageHeader title="Moderation" description="Review what members flag and report, check held images and names, answer appeals, and look after the members behind them. Every action is recorded." />
      <div className="px-4 sm:px-6">
        <ConsoleNav items={items} label="Moderation sections" />
      </div>
      {children}
    </Page>
  );
}
