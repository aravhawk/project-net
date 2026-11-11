import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthFrame } from "@/components/auth/frame";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { StatusPanel } from "@/components/feedback/status-panel";
import { AppealForm } from "@/components/moderation/appeal-form";
import { getIdentity } from "@/lib/auth/identity";
import { getViewer } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { clerkEnabled } from "@/lib/env";
import { longDate } from "@/lib/format";
import { getAccountStanding, type AccountNotice, type AppealView } from "@/lib/moderation/appeals";

export const metadata: Metadata = { title: "Your account", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

function whatHappened(notice: AccountNotice, banned: boolean) {
  const on = notice.at ? ` on ${longDate(notice.at)}` : "";
  if (banned) return `A moderator removed your account${on} for breaking the code of conduct. Your profile and work are no longer visible to other members.`;
  if (notice.kind === "name_rejected") {
    return `Your account was suspended${on} because your official name could not be approved. Your profile and work are hidden until this is resolved, and nothing has been deleted.`;
  }
  return `A moderator suspended your account${on}. While it is suspended your profile and work are hidden and you cannot post or invite. Nothing has been deleted.`;
}

export default async function SuspendedPage() {
  if (!(await getIdentity())) redirect("/sign-in");
  const viewer = await getViewer();
  if (!viewer) redirect("/onboarding");
  if (viewer.status === "active") redirect("/home");
  if (viewer.status === "pending_verification") redirect("/onboarding");
  if (viewer.status === "deleted") redirect("/sign-in");

  const banned = viewer.status === "banned";
  const standing = await getAccountStanding(await getDb(), viewer);
  const support = process.env.SUPPORT_EMAIL;
  const waiting = standing.appeals.find((a) => a.status === "pending");
  const decided = standing.appeals.filter((a) => a.status !== "pending");

  return (
    <AuthFrame line="Your account is not available right now." width="default">
      <StatusPanel
        label={banned ? "Removed" : "Suspended"}
        title={banned ? "This account has been removed" : "This account is suspended"}
        actions={<SignOutButton clerk={clerkEnabled} />}
      >
        <p>{whatHappened(standing.notice, banned)}</p>

        {standing.notice.reason ? (
          <figure className="mt-5 border-l-2 border-rule-strong pl-4">
            <figcaption className="type-meta">Note from the moderator</figcaption>
            <blockquote className="mt-1.5 text-[15px] leading-relaxed whitespace-pre-line text-ink">{standing.notice.reason}</blockquote>
          </figure>
        ) : null}

        <section aria-labelledby="appeal-heading" className="mt-9 border-t border-rule pt-7">
          <h2 id="appeal-heading" className="text-lg font-semibold text-ink">
            {waiting ? "Your appeal" : "Appeal this decision"}
          </h2>

          {decided.length > 0 ? (
            <ol className="mt-4 divide-y divide-rule border-y border-rule">
              {decided.map((a) => (
                <li key={a.id}>
                  <PastAppeal appeal={a} />
                </li>
              ))}
            </ol>
          ) : null}

          {waiting ? (
            <div className="mt-4 grid gap-3">
              <p className="text-[15px] leading-relaxed text-ink-2">
                Sent {longDate(waiting.createdAt)}. A moderator is reading it. Come back to this page to see their answer.
              </p>
              <blockquote className="border-l-2 border-rule-strong pl-4 text-[15px] leading-relaxed whitespace-pre-line text-ink">{waiting.body}</blockquote>
            </div>
          ) : standing.canAppeal ? (
            <div className="mt-4 grid gap-5">
              <p className="text-[15px] leading-relaxed text-ink-2">
                If you think this was a mistake, or things have changed, tell us. You can send one appeal at a time.
              </p>
              <AppealForm />
            </div>
          ) : standing.blocked ? (
            <p className="mt-4 text-[15px] leading-relaxed text-ink-2">{standing.blocked}</p>
          ) : null}

          {support ? (
            <p className="mt-6 text-[14px] leading-relaxed text-ink-3">
              You can also write to{" "}
              <a href={`mailto:${support}`} className="text-signal underline underline-offset-4">
                {support}
              </a>
              .
            </p>
          ) : null}
        </section>
      </StatusPanel>
    </AuthFrame>
  );
}

function PastAppeal({ appeal: a }: { appeal: AppealView }) {
  return (
    <div className="grid gap-2 py-4">
      <p className="type-meta">
        {a.status === "approved" ? "Approved" : "Not approved"}
        {a.reviewedAt ? `, ${longDate(a.reviewedAt)}` : ""}
      </p>
      {a.response ? (
        <div className="grid gap-1">
          <p className="text-[13px] font-medium text-ink-2">Response from the moderators</p>
          <p className="text-[15px] leading-relaxed whitespace-pre-line text-ink">{a.response}</p>
        </div>
      ) : (
        <p className="text-[15px] text-ink-2">No written response.</p>
      )}
      <details className="group">
        <summary className="w-fit cursor-pointer text-[13px] text-ink-3 select-none hover:text-ink">Your appeal, sent {longDate(a.createdAt)}</summary>
        <p className="mt-2 border-l-2 border-rule-strong pl-4 text-[14px] leading-relaxed whitespace-pre-line text-ink-2">{a.body}</p>
      </details>
    </div>
  );
}
