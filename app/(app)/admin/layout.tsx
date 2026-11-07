import type { Metadata } from "next";
import { requireFounder } from "@/lib/auth/viewer";
import { Page, PageHeader } from "@/components/shell/page";
import { ConsoleNav, type ConsoleNavItem } from "@/components/admin/console-nav";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false } };

const ITEMS: ConsoleNavItem[] = [
  { href: "/admin", label: "Members", exact: true },
  { href: "/admin/slots", label: "Invite slots" },
  { href: "/admin/tree", label: "Invite tree" },
  { href: "/admin/spaces", label: "Spaces" },
  { href: "/admin/audit", label: "Audit log" },
  { href: "/mod", label: "Moderation", exact: true },
];

/** Founders only. Each page below calls requireFounder again, and every service re-loads the actor. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireFounder();
  return (
    <Page wide>
      <PageHeader title="Admin" description="Members, invite slots, the invite tree, spaces and the audit log. Founders only." />
      <div className="px-4 sm:px-6">
        <ConsoleNav items={ITEMS} label="Admin sections" />
      </div>
      {children}
    </Page>
  );
}
