import type { Metadata } from "next";
import { requireAdministrator } from "@/lib/auth/viewer";
import { Page, PageHeader } from "@/components/shell/page";
import { ConsoleNav, type ConsoleNavItem } from "@/components/admin/console-nav";

export const metadata: Metadata = { title: { default: "Admin", template: "%s · Admin" }, robots: { index: false } };

const ITEMS: ConsoleNavItem[] = [
  { href: "/admin", label: "Members", exact: true },
  { href: "/admin/slots", label: "Invite slots" },
  { href: "/admin/tree", label: "Invite tree" },
  { href: "/admin/spaces", label: "Spaces" },
  { href: "/admin/weekends", label: "Weekends" },
  { href: "/admin/audit", label: "Audit log" },
];

/** Administrators only. Each page below calls requireAdministrator again, and every service re-loads the actor. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  await requireAdministrator();
  return (
    <Page wide>
      <PageHeader title="Admin" />
      <div className="px-4 sm:px-6">
        <ConsoleNav items={ITEMS} label="Admin sections" />
      </div>
      {children}
    </Page>
  );
}
