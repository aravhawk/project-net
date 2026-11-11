import type { Metadata } from "next";
import { DigestForm, ThemeChoice } from "@/components/settings/preferences";
import { SettingsSection } from "@/components/settings/section";
import { MutedSection } from "@/components/social/muted-section";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getDigestPref } from "@/lib/identity/profile";

export const metadata: Metadata = { title: "Preferences" };

export default async function PreferencesPage() {
  const viewer = await requireActiveMember();
  const digest = await getDigestPref(await getDb(), viewer.id);
  return (
    <div className="grid gap-12">
      <SettingsSection title="Appearance" description="Saved in this browser.">
        <ThemeChoice />
      </SettingsSection>
      <SettingsSection title="Email digest" description="A summary of notifications you have not read yet. In-app notifications always arrive.">
        <DigestForm value={digest} />
      </SettingsSection>
      <SettingsSection title="Muted" description="Members and tags you have muted stay out of your feeds and notifications. They are not told.">
        <MutedSection viewerId={viewer.id} />
      </SettingsSection>
    </div>
  );
}
