import type { Metadata } from "next";
import { ArrowUpRightIcon, GithubLogoIcon, GlobeIcon, IdentificationCardIcon } from "@phosphor-icons/react/dist/ssr";
import { HandleForm, NameForm } from "@/components/settings/identity-forms";
import { SettingsSection } from "@/components/settings/section";
import { DisconnectVerification } from "@/components/verify/disconnect-verification";
import { VerificationPanel } from "@/components/verify/verification-panel";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import type { Verification } from "@/lib/db/schema";
import { pick, type SearchParams } from "@/lib/feed/params";
import { longDate } from "@/lib/format";
import { lastHandleChange, nextAllowedChange } from "@/lib/identity/profile";
import { verifyFeedback } from "@/lib/identity/oauth";
import { listDomainClaims, listVerifications, PROVIDER_LABEL } from "@/lib/identity/verify";
import { safeUrl } from "@/lib/profile/queries";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Identity" };

const ICON = { github: GithubLogoIcon, orcid: IdentificationCardIcon, domain: GlobeIcon } as const;

const NAME_STATUS: Record<string, string> = {
  auto_ok: "Matches a connected account.",
  approved: "Approved by a moderator.",
  pending: "Waiting for a moderator to review it. You can keep using the network.",
  rejected: "A moderator could not confirm this name. Change it or connect another account.",
  unchecked: "Not checked yet.",
};

export default async function IdentitySettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const viewer = await requireActiveMember();
  const sp = await searchParams;
  const db = await getDb();
  const [verifications, claims, lastHandle] = await Promise.all([
    listVerifications(db, viewer.id),
    listDomainClaims(db, viewer.id),
    lastHandleChange(db, viewer.id),
  ]);
  const handleLock = nextAllowedChange(lastHandle);
  const nameLock = nextAllowedChange(viewer.nameChangedAt);
  const feedback = verifyFeedback({ verified: pick(sp.verified), verify_error: pick(sp.verify_error), provider: pick(sp.provider) });
  // Only the first paint after a sign-in: the notice removes the parameter from the address, so a reload is the plain page.
  const justConnected = feedback?.tone === "ok" ? pick(sp.verified) : null;

  return (
    <div className="grid gap-12">
      <SettingsSection title="Official name" description={NAME_STATUS[viewer.nameStatus]}>
        <NameForm legalName={viewer.legalName} lockedUntil={nameLock?.toISOString() ?? null} />
      </SettingsSection>

      <SettingsSection title="Handle" description={`Your handle is @${viewer.handle}.`}>
        <HandleForm handle={viewer.handle} lockedUntil={handleLock?.toISOString() ?? null} />
      </SettingsSection>

      <SettingsSection
        title="Verified accounts"
        description={verifications.length === 0 ? "Connect one account to get the verified checkmark next to your name." : "You have the verified checkmark."}
      >
        {verifications.length === 0 ? (
          <p className="text-[15px] text-ink-2">Nothing is connected yet, so there is no checkmark.</p>
        ) : (
          <ul className="m-0 list-none divide-y divide-rule border-y border-rule p-0">
            {verifications.map((v) => (
              <VerificationRow key={v.id} v={v} fresh={v.provider === justConnected} />
            ))}
          </ul>
        )}
        <div className="mt-10">
          <h3 className="mb-1 text-sm font-medium text-ink">Add another</h3>
          <p className="mb-6 text-[14px] leading-relaxed text-ink-2">More verified accounts make your profile easier to trust. One earns the checkmark.</p>
          <VerificationPanel next="/settings/identity" claims={claims} feedback={feedback} heading="h4" devSkip={false} />
        </div>
      </SettingsSection>
    </div>
  );
}

function VerificationRow({ v, fresh }: { v: Verification; fresh: boolean }) {
  const Icon = ICON[v.provider];
  const href = v.profileUrl ? safeUrl(v.profileUrl) : null;
  return (
    <li className={cn("flex items-center gap-4 py-3.5", fresh && "pn-roll")}>
      <Icon aria-hidden className="size-5 shrink-0 text-ink-2" />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium text-ink">{PROVIDER_LABEL[v.provider] === "domain" ? "Domain" : PROVIDER_LABEL[v.provider]}</p>
        <p className="type-meta break-words">
          {v.handle ?? v.externalId} · Verified {longDate(v.verifiedAt)}
        </p>
      </div>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex h-9 items-center gap-1 text-sm text-signal underline underline-offset-4">
          View <ArrowUpRightIcon aria-hidden className="size-3" />
          <span className="sr-only"> {v.handle ?? v.externalId}</span>
        </a>
      ) : null}
      {v.provider === "github" || v.provider === "orcid" ? (
        <DisconnectVerification id={v.id} label={PROVIDER_LABEL[v.provider]} handle={v.handle ?? v.externalId} />
      ) : null}
    </li>
  );
}
