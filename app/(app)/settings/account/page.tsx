import type { Metadata } from "next";
import { UserProfile } from "@clerk/nextjs";
import { DownloadSimpleIcon } from "@phosphor-icons/react/dist/ssr";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { DeleteAccountForm } from "@/components/settings/delete-account";
import { SettingsSection } from "@/components/settings/section";
import { Button } from "@/components/ui/button";
import { requireActiveMember } from "@/lib/auth/viewer";
import { clerkProfileAppearance } from "@/lib/clerk-appearance";
import { ACCOUNT_DELETION_GRACE_DAYS, clerkEnabled } from "@/lib/env";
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
        // Clerk's profile component is a two-pane layout that needs more than the 34rem settings column, so it gets
        // the full content width under its own heading instead of being squeezed beside it.
        <section className="grid gap-5 border-t border-rule pt-8 first:border-t-0 first:pt-0">
          <div>
            <h2 className="text-[15px] font-semibold text-ink">Sign-in and security</h2>
            <p className="mt-1.5 max-w-[46ch] text-[14px] leading-relaxed text-ink-2">
              Passkeys, email sign-in links, connected Google account and active sessions. There are no passwords.
            </p>
          </div>
          <div className="min-w-0 overflow-x-auto">
            <UserProfile routing="hash" appearance={clerkProfileAppearance} />
          </div>
        </section>
      ) : (
        <SettingsSection title="Sign-in and security" description="Development mode.">
          <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">
            This environment uses a local development sign-in. Passkeys, email sign-in links, Google sign-in and session management appear here once Clerk is configured.
          </p>
        </SettingsSection>
      )}

      <SettingsSection
        title="Your data"
        description="A copy of what you have made and what the network holds about you."
      >
        <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">
          One JSON file with your profile, entries, comments, signals, saved items, collections, follows, invitations and verifications. Uploaded images are listed
          but not included.
        </p>
        <div className="mt-5">
          <Button asChild variant="outline" className="h-10 px-5">
            <a href="/api/account/export" download>
              <DownloadSimpleIcon aria-hidden /> Download your data
            </a>
          </Button>
          <p className="mt-2 text-[13px] text-ink-3">Available up to five times a day.</p>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Delete account"
        description={`Permanent after ${ACCOUNT_DELETION_GRACE_DAYS} days.`}
      >
        {viewer.role === "founder" ? (
          <p className="max-w-[46ch] text-[15px] leading-relaxed text-ink-2">Founder accounts are changed from the command line, not from settings.</p>
        ) : (
          <div className="grid gap-5">
            <div className="grid max-w-[46ch] gap-3 text-[15px] leading-relaxed text-ink-2">
              <p>
                Deleting your account permanently removes your profile, entries, comments, signals, saved items, follows and uploads. You are signed out
                straight away, and nothing is removed for {ACCOUNT_DELETION_GRACE_DAYS} days.
              </p>
              <p>
                To change your mind, sign in again during that time and choose Cancel deletion. Invitations you have open are cancelled now. The invitation that
                brought you here is not returned to the person who invited you, and the members you invited stay.
              </p>
            </div>
            <DeleteAccountForm handle={viewer.handle} clerk={clerkEnabled} />
          </div>
        )}
      </SettingsSection>
    </div>
  );
}
