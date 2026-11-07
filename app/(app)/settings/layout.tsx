import type { Metadata } from "next";
import { Page, PageHeader } from "@/components/shell/page";
import { SettingsNav } from "@/components/settings/settings-nav";

export const metadata: Metadata = { title: { default: "Settings", template: "%s · Settings" } };

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <Page>
      <PageHeader title="Settings" description="Your profile, your identity on the network, and how it reaches you." className="pb-2" />
      <div className="px-4 sm:px-6">
        <SettingsNav />
      </div>
      <div className="px-4 pt-8 sm:px-6">{children}</div>
    </Page>
  );
}
