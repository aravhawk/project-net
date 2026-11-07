import type { Metadata } from "next";
import { UserProfile } from "@clerk/nextjs";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SettingsSection } from "@/components/settings/section";
import { requireActiveMember } from "@/lib/auth/viewer";
import { clerkProfileAppearance } from "@/lib/clerk-appearance";
import { clerkEnabled } from "@/lib/env";
import { longDate, memberNo } from "@/lib/format";

export const metadata: Metadata = { title: "Account" };

export default async function AccountSettingsPage() {
  const viewer = await requireActiveMember();
  const facts: [string, string][] = [
    ["Email", viewer.email],
    ["Member", memberNo(viewer.memberNo)],
    ["Joined", longDate(viewer.activatedAt ?? viewer.createdAt)],
  ];

  return (
    <div className="grid gap-12">
      <SettingsSection title="Account" description="Your email is private. Other members never see it.">
        <dl className="m-0 grid divide-y divide-rule border-y border-rule">
          {facts.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[6rem_minmax(0,1fr)] gap-4 py-3 text-[15px]">
              <dt className="text-ink-3">{label}</dt>
              <dd className={label === "Email" ? "m-0 min-w-0 break-all text-ink" : "type-meta m-0 text-ink-2"}>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-6">
          <SignOutButton clerk={clerkEnabled} />
        </div>
      </SettingsSection>

      {clerkEnabled ? (
        <SettingsSection
          title="Sign-in and security"
          description="Passkeys, email sign-in links, connected Google account and active sessions. There are no passwords."
        >
          <div className="-mx-1 min-w-0">
            <UserProfile routing="hash" appearance={clerkProfileAppearance} />
          </div>
        </SettingsSection>
      ) : (
        <SettingsSection title="Sign-in and security" description="Development mode.">
          <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">
            This environment uses a local development sign-in. Passkeys, email sign-in links, Google sign-in and session management appear here once Clerk is configured.
          </p>
        </SettingsSection>
      )}
    </div>
  );
}
