import Link from "next/link";
import type { Metadata } from "next";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { publicPageMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = publicPageMetadata({
  path: "/conduct",
  title: "Code of conduct",
  description: "How members of The Project Network treat each other and each other’s work.",
});

const RULES: { title: string; body: string }[] = [
  {
    title: "Use your real name",
    body: "Every member registers with their official name. Connecting GitHub, ORCID, or a domain they own adds a verified checkmark, but the real name is required either way. A handle can be informal, but the real name is always shown beside it. Do not impersonate another person, a lab, or an organization. Impersonation is grounds for removal.",
  },
  {
    title: "Credit other people’s work",
    body: "Say who made what. Link the sources of the ideas, code, data, and figures you build on, and present collaborators as collaborators. Do not pass off someone else’s work as yours, and do not post results you know to be fabricated.",
  },
  {
    title: "Critique the work",
    body: "Disagree as firmly as the evidence allows. Be specific about what is wrong and what would fix it. Do not comment on someone’s character, background, or competence. Answer questions in good faith, including the basic ones.",
  },
  {
    title: "No harassment",
    body: "No threats, stalking, slurs, sexual advances, or repeated contact after someone has asked you to stop. Blocking and muting are there for everyone to use. Do not work around a block through other members or other channels.",
  },
  {
    title: "No advertising or spam",
    body: "Posts are about a project or research. Sharing your own work is welcome, and showing real detail is required. Advertising, referral links, repeated links to the same thing, and duplicate posts are treated as spam, as is sending invitations in bulk.",
  },
  {
    title: "Keep it safe",
    body: "Do not post sexual content involving minors, graphic violence, instructions meant to cause serious harm, malware, or anyone’s private information. Images are scanned before they are shown, and uploads that fail the scan are not published. Material that exploits children is reported to the authorities.",
  },
  {
    title: "Invite people you would vouch for",
    body: "You can invite ten people, ever. If someone you invited is removed for serious abuse, you are warned too, and after a ban for spam or abuse you may lose an invitation slot for good.",
  },
];

export default function ConductPage() {
  return (
    <div className="min-h-dvh">
      <header className="mx-auto flex h-16 w-full max-w-[88rem] items-center justify-between px-4 sm:px-8">
        <Wordmark href="/" />
        <Button asChild variant="outline" className="h-10 px-4">
          <Link href="/sign-in">Sign in</Link>
        </Button>
      </header>

      <main id="main" className="mx-auto w-full max-w-[44rem] px-4 pt-10 pb-24 sm:px-6 md:pt-16">
        <h1 className="type-display text-balance text-[2.5rem] leading-[1.05] tracking-[-0.02em] text-ink sm:text-[3.5rem]">
          Code of conduct
        </h1>
        <p className="mt-5 text-lg leading-relaxed text-ink-2">
          The Project Network is a closed site for people who build and research. Every member agrees to these rules when
          they join.
        </p>

        <ol className="m-0 mt-12 list-none divide-y divide-rule border-y border-rule p-0">
          {RULES.map((rule, i) => (
            <li key={rule.title} className="grid gap-x-6 gap-y-2 py-7 sm:grid-cols-[2.5rem_minmax(0,1fr)]">
              <span className="type-meta pt-2">{String(i + 1).padStart(2, "0")}</span>
              <div>
                <h2 className="type-display text-[1.5rem] leading-snug text-ink">{rule.title}</h2>
                <p className="mt-2 text-base leading-relaxed text-ink-2">{rule.body}</p>
              </div>
            </li>
          ))}
        </ol>

        <section aria-labelledby="flagging-title" className="mt-16">
          <h2 id="flagging-title" className="type-display text-[2rem] leading-tight text-ink">
            How flagging works
          </h2>
          <div className="prose-pn mt-4 text-ink-2">
            <p>
              Any member can flag an entry or a comment. When three different members flag the same item, it is hidden
              and sent to a moderator. Hidden does not mean deleted, and the author can still see it.
            </p>
            <p>
              A moderator then decides. Upholding the flags keeps the item hidden and may add a strike for its author.
              Restoring it puts it back. Flags from people in the author’s own invitation chain do not count toward
              the three.
            </p>
            <p>
              Flagging in bad faith, or in a group to silence someone, is itself a violation of this code.
            </p>
          </div>
        </section>

        <section aria-labelledby="action-title" className="mt-14">
          <h2 id="action-title" className="type-display text-[2rem] leading-tight text-ink">
            What moderators can do
          </h2>
          <div className="prose-pn mt-4 text-ink-2">
            <p>
              They can hide content, warn, mute for a set time, suspend, or ban. Every action is recorded with a reason
              and who took it. If you think a decision is wrong, you can appeal it, and the notice you receive explains
              how.
            </p>
          </div>
        </section>
      </main>
    </div>
  );
}
