import type { Metadata } from "next";
import { HapticsSetting } from "@/components/haptics/haptics-setting";
import { InstallSection } from "@/components/pwa/install-controls";
import { PushSetting } from "@/components/push/push-setting";
import { DigestForm, ThemeChoice } from "@/components/settings/preferences";
import { SettingsSection } from "@/components/settings/section";
import { MutedSection } from "@/components/social/muted-section";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getDigestPref } from "@/lib/identity/profile";
import { pushPublicKey } from "@/lib/push/config";

export const metadata: Metadata = { title: "Preferences" };

export default async function PreferencesPage() {
  const viewer = await requireActiveMember();
  const digest = await getDigestPref(await getDb(), viewer.id);
  return (
    <div className="grid gap-12">
      <SettingsSection title="Appearance">
        <ThemeChoice />
      </SettingsSection>
      <HapticsSetting />
      <InstallSection />
      <PushSetting publicKey={pushPublicKey()} />
      <SettingsSection title="Email digest" description="Unread notifications, by email.">
        <DigestForm value={digest} />
      </SettingsSection>
      <SettingsSection title="Muted" description="They are not told.">
        <MutedSection viewerId={viewer.id} />
      </SettingsSection>
    </div>
  );
}
