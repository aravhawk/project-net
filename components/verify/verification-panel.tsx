import type { ReactNode } from "react";
import { GithubLogoIcon, GlobeIcon, IdentificationCardIcon } from "@phosphor-icons/react/dist/ssr";
import { Button } from "@/components/ui/button";
import { devAuthEnabled, github, orcid } from "@/lib/env";
import type { VerifyFeedback } from "@/lib/identity/oauth";
import type { DomainClaimView } from "@/lib/identity/verify";
import { cn } from "@/lib/utils";
import { DevSkipVerification } from "./dev-skip";
import { DomainVerifier } from "./domain-verifier";

function Method({ icon, title, heading: H, children }: { icon: ReactNode; title: string; heading: "h2" | "h4"; children: ReactNode }) {
  return (
    <section className="grid gap-4 py-7 first:pt-0 sm:grid-cols-[2rem_minmax(0,1fr)] sm:gap-x-5">
      <div aria-hidden className="hidden pt-0.5 text-ink-2 sm:block [&_svg]:size-6">
        {icon}
      </div>
      <div className="grid min-w-0 gap-3">
        <H className="text-[15px] font-medium text-ink">{title}</H>
        {children}
      </div>
    </section>
  );
}

const copy = "max-w-[46ch] text-[15px] leading-relaxed text-ink-2";

/**
 * The ways to verify an account: GitHub, ORCID, a domain. Providers that are not configured are not shown.
 * `next` is where OAuth returns (a fixed allowlist, see lib/identity/oauth.ts). The development skip renders only
 * under development auth, which is never active with Clerk or on a Netlify deploy.
 */
export function VerificationPanel({
  next,
  claims,
  feedback,
  heading = "h2",
  devSkip = true,
  connected = [],
  className,
}: {
  next: "/onboarding" | "/settings/identity";
  claims: DomainClaimView[];
  feedback?: VerifyFeedback | null;
  /** Heading level for each method, so the outline stays in order wherever the panel is placed. */
  heading?: "h2" | "h4";
  /** Offer the development skip (still only under development auth). Off in settings, where the member is already verified. */
  devSkip?: boolean;
  /** Providers the member has already linked. They are not offered again; a domain can always be added. */
  connected?: ("github" | "orcid")[];
  className?: string;
}) {
  const query = `?next=${encodeURIComponent(next)}`;
  return (
    <div className={cn("grid", className)}>
      {feedback ? (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className={cn(
            "mb-6 grid gap-1.5 rounded-md border px-3.5 py-2.5 text-[14px] leading-snug",
            feedback.tone === "error" ? "border-danger/40 bg-danger-wash text-danger" : "border-signal/30 bg-signal-wash text-ink",
          )}
        >
          <p>{feedback.message}</p>
          {feedback.code ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-[13px]">
              <span className="font-mono">Error {feedback.code}</span>
              {/* Sending it is the member's choice. Not offered during sign-up, where the report page is not open yet. */}
              {feedback.report && next === "/settings/identity" ? (
                <a href={feedback.report.href} className="underline underline-offset-4">
                  Report this error
                </a>
              ) : null}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="divide-y divide-rule">
        {github.enabled && !connected.includes("github") ? (
          <Method icon={<GithubLogoIcon />} title="GitHub" heading={heading}>
            <p className={copy}>We read your public name and account number. We cannot see your repositories and never post anything.</p>
            <Button asChild variant="outline" className="h-11 w-full sm:w-auto sm:justify-self-start sm:px-5">
              <a href={`/api/verify/github/start${query}`}>
                <GithubLogoIcon aria-hidden /> Connect GitHub
              </a>
            </Button>
          </Method>
        ) : null}

        {orcid.enabled && !connected.includes("orcid") ? (
          <Method icon={<IdentificationCardIcon />} title="ORCID" heading={heading}>
            <p className={copy}>ORCID confirms your iD and the name on your record. We ask for the authenticate permission only, which reads nothing else.</p>
            <Button asChild variant="outline" className="h-11 w-full sm:w-auto sm:justify-self-start sm:px-5">
              <a href={`/api/verify/orcid/start${query}`}>
                <IdentificationCardIcon aria-hidden /> Connect ORCID
              </a>
            </Button>
          </Method>
        ) : null}

        <Method icon={<GlobeIcon />} title="A domain you own" heading={heading}>
          <p className={copy}>Prove you control a domain with a DNS record or a small file on the site. This works for personal sites, labs and companies.</p>
          <DomainVerifier claims={claims} />
        </Method>

        {devAuthEnabled && devSkip ? (
          <Method icon={null} title="Development" heading={heading}>
            <p className={copy}>Local development accounts can skip verification. This control does not exist when Clerk is configured or in production.</p>
            <div>
              <DevSkipVerification />
            </div>
          </Method>
        ) : null}
      </div>
    </div>
  );
}
