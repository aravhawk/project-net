import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { KindMark, ProjectStatusTrack } from "@/components/entry/kind-mark";
import { Ticket } from "@/components/invite/ticket";
import { StubRow } from "@/components/invite/stub-row";
import { Reveal, TicketEntrance } from "@/components/landing/reveal";
import { TrySignal } from "@/components/entry/try-signal";
import { cn } from "@/lib/utils";
import { publicPageMetadata, siteJsonLd, siteVerification } from "@/lib/seo/metadata";

export const metadata: Metadata = {
  ...publicPageMetadata({
    path: "/",
    title: { absolute: "The Project Network: projects and research under real names" },
    description:
      "An invitation-only site where members post projects, research and questions under their real names, and other members comment and follow along.",
  }),
  verification: siteVerification(),
};

/**
 * The only public marketing surface. Nothing from inside the network is shown here.
 * Signed-in active members go straight to /home.
 */
export default async function LandingPage() {
  const viewer = await getViewer();
  if (viewer?.status === "active") redirect("/home");

  return (
    <div className="relative overflow-x-clip">
      {/* Structured data is a data block, not a script the browser runs, so the CSP's script-src does not apply to it. */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: siteJsonLd() }} />
      <noscript>
        <style>{".pn-reveal{opacity:1!important;transform:none!important}"}</style>
      </noscript>
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-ink px-3 py-2 text-paper focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>

      <header className="mx-auto flex h-16 w-full max-w-[88rem] items-center justify-between px-4 sm:px-8">
        <Wordmark href="/" />
        <Button asChild variant="outline" className="h-10 px-4">
          <Link href="/sign-in">Sign in</Link>
        </Button>
      </header>

      <main id="main">
        <Hero />
        <Invitation />
        <Identity />
        <TheWork />
        <SameFeed />
      </main>

      <Footer />
    </div>
  );
}

const container = "mx-auto w-full max-w-[88rem] px-4 sm:px-8";
const h2 = "type-display text-balance text-[2rem] leading-[1.08] text-ink sm:text-[2.5rem] lg:text-[2.875rem]";
const body = "text-base leading-relaxed text-ink-2 sm:text-[1.0625rem]";

function Hero() {
  return (
    <section
      aria-labelledby="hero-title"
      className={cn(
        container,
        "relative isolate grid min-h-[min(46rem,calc(100dvh-4rem))] content-center gap-10 pt-4 pb-14 md:gap-12 md:pb-20",
        "xl:grid-cols-[minmax(0,1fr)_minmax(0,32rem)] xl:items-center xl:gap-20 xl:pt-0 2xl:grid-cols-[minmax(0,1fr)_minmax(0,36rem)]",
      )}
    >
      <div aria-hidden className="pn-dots pointer-events-none absolute inset-y-0 -right-4 left-1/3 -z-10 sm:-right-8" />
      <div>
        <Reveal>
          <h1
            id="hero-title"
            className="type-display max-w-[14ch] text-balance text-[clamp(2.1rem,1.2rem+3.6vw,4.5rem)] leading-[1.04] tracking-[-0.025em] text-ink 2xl:text-[4.9rem]"
          >
            Post your project, then add updates as it changes.
          </h1>
        </Reveal>
        <Reveal delay={0.08}>
          <p className="mt-6 max-w-[34rem] text-[1.0625rem] leading-relaxed text-ink-2 sm:text-lg">
            The Project Network is an invitation-only site where members publish projects, research and questions under
            their real names. Other members comment, follow along, and send a signal when the work is worth seeing.
          </p>
          <p className="mt-4 max-w-[34rem] text-[15px] leading-relaxed text-ink-3">
            No code yet? Each member has ten invitations to give out, so ask someone you know here.
          </p>
        </Reveal>
      </div>
      <TicketEntrance className="w-full xl:justify-self-end">
        <Ticket variant="entry" />
      </TicketEntrance>
    </section>
  );
}

function Invitation() {
  return (
    <section aria-labelledby="invitation-title" className="border-t border-rule py-20 md:py-28">
      <Reveal inView className={cn(container, "grid gap-12 lg:grid-cols-12 lg:gap-x-10")}>
        <div className="lg:col-span-5">
          <p aria-hidden className="type-display text-[clamp(7rem,24vw,14rem)] leading-[0.82] tracking-[-0.04em] text-ink">
            10
          </p>
          <StubRow accepted={3} waiting={1} className="mt-8" />
        </div>

        <div className="lg:col-span-6 lg:col-start-7">
          <h2 id="invitation-title" className={h2}>
            Each member gets ten invitations for life.
          </h2>
          <p className={cn(body, "mt-5 max-w-[34rem]")}>
            An invitation is a code that works once. If someone you invite is removed for serious abuse, you get a
            warning too, so members invite people they would vouch for.
          </p>
          <Lineage />
        </div>
      </Reveal>
    </section>
  );
}

/** Invitation lineage drawn with real text and CSS rules, one indent per step. Visible to the member only. */
function Lineage() {
  const rows = [
    { label: "An administrator", you: false },
    { label: "The member who invited you", you: false },
    { label: "You", you: true },
    { label: "Up to ten people you invite", you: false },
  ];
  return (
    <ol className="mt-10 grid list-none gap-0 p-0 text-[15px]" aria-label="How an invitation passes along">
      {rows.map((row, i) => (
        <li key={row.label} className="flex items-center gap-2.5 py-1.5" style={{ paddingLeft: `${i * 1.25}rem` }}>
          {i > 0 ? <span aria-hidden className="mb-2 size-3 shrink-0 border-b border-l border-rule-strong" /> : null}
          <span className={cn(row.you ? "font-medium text-signal" : i === rows.length - 1 ? "text-ink-2" : "text-ink")}>
            {row.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

const PROOFS: { name: string; text: string }[] = [
  { name: "GitHub", text: "We read your public name and account number. We can’t see your repositories and never post anything." },
  { name: "ORCID", text: "We confirm your iD and the name on your record, and ask only for the permission that reads nothing else." },
  { name: "A domain you own", text: "Add a DNS record or put a small file on the site to show you control it." },
];

function Identity() {
  return (
    <section aria-labelledby="identity-title" className="border-t border-rule bg-paper-2/50 py-20 md:py-28">
      <Reveal inView className={cn(container, "grid gap-12 lg:grid-cols-12 lg:gap-x-10")}>
        <div className="lg:col-span-5">
          <h2 id="identity-title" className={h2}>
            Your real name is on everything you post.
          </h2>
          <p className={cn(body, "mt-5 max-w-[30rem]")}>
            Connecting one account adds a checkmark that says your name was confirmed. It is optional, and members
            without one can do everything members with one can.
          </p>
        </div>
        <dl className="m-0 divide-y divide-rule border-y border-rule lg:col-span-6 lg:col-start-7">
          {PROOFS.map(({ name, text }) => (
            <div key={name} className="grid gap-x-6 gap-y-1.5 py-5 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
              <dt className="type-display text-[1.25rem] leading-snug text-ink">{name}</dt>
              <dd className="m-0 text-[15px] leading-relaxed text-ink-2">{text}</dd>
            </div>
          ))}
        </dl>
      </Reveal>
    </section>
  );
}

const KINDS: { kind: "project" | "update" | "research" | "ask" | "note"; text: string }[] = [
  { kind: "project", text: "Something you’re building, with a dated timeline of updates." },
  { kind: "update", text: "A dated entry on a project’s timeline." },
  { kind: "research", text: "Findings, with an abstract and sources." },
  { kind: "ask", text: "A question, or a request for feedback." },
  { kind: "note", text: "A short note tied to your work, up to 500 characters." },
];

const SPACES = ["Software & Systems", "AI & Machine Learning", "Hardware & Robotics", "Science & Research"];

function TheWork() {
  return (
    <section aria-labelledby="work-title" className="border-t border-rule py-20 md:py-28">
      <div className={container}>
        <Reveal inView>
          <h2 id="work-title" className={cn(h2, "max-w-[22ch]")}>
            Every post is about a project or a finding.
          </h2>
          <p className={cn(body, "mt-5 max-w-[38rem]")}>
            There are five kinds of entry. Each one is filed in a space, which is a topic with its own feed.
          </p>
        </Reveal>

        <Reveal inView className="mt-12 grid gap-14 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-20">
          <div>
            <h3 className="sr-only">What you can post</h3>
            <ul className="m-0 list-none divide-y divide-rule border-y border-rule p-0">
              {KINDS.map(({ kind, text }) => (
                <li key={kind} className="grid gap-x-6 gap-y-2 py-4 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
                  <KindMark kind={kind} className="self-start pt-0.5" />
                  <div>
                    <p className="text-[15px] leading-relaxed text-ink-2">{text}</p>
                    {kind === "project" ? (
                      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
                        <ProjectStatusTrack status="idea" />
                        <ProjectStatusTrack status="building" />
                        <ProjectStatusTrack status="shipped" />
                      </div>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="text-[15px] font-medium text-ink">Spaces</h3>
            <ul className="m-0 mt-5 list-none divide-y divide-rule border-y border-rule p-0">
              {SPACES.map((space) => (
                <li key={space} className="type-display py-3.5 text-[1.375rem] leading-snug text-ink">
                  {space}
                </li>
              ))}
            </ul>
          </div>
        </Reveal>
      </div>
    </section>
  );
}

function SameFeed() {
  return (
    <section aria-labelledby="feed-title" className="border-t border-rule bg-paper-2/50 py-20 md:py-28">
      <Reveal inView className={cn(container, "grid gap-10 lg:grid-cols-12 lg:items-end lg:gap-x-10")}>
        <div className="lg:col-span-7">
          <h2 id="feed-title" className={h2}>
            Everyone sees the same feed.
          </h2>
          <p className={cn(body, "mt-5 max-w-[36rem]")}>
            Discover lists the last 21 days of work, ranked by signals and discussion. Nothing about you is used to
            rank it. There are no ads and no reposts.
          </p>
        </div>
        <div className="grid gap-4 lg:col-span-4 lg:col-start-9">
          <div>
            <TrySignal />
          </div>
          <p className="max-w-[26rem] text-[15px] leading-relaxed text-ink-2">
            A signal is the only reaction. Authors see who sent one. Everyone else sees the count.
          </p>
        </div>
      </Reveal>
    </section>
  );
}

function Footer() {
  return (
    <footer className="border-t border-rule">
      <div
        className={cn(
          container,
          "flex flex-col gap-8 py-10 sm:flex-row sm:items-end sm:justify-between",
        )}
      >
        <div className="grid gap-4">
          <Wordmark href="/" />
          <p className="type-meta">© {new Date().getFullYear()} The Project Network</p>
        </div>
        <nav aria-label="Footer" className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
          <Link href="/conduct" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Code of conduct
          </Link>
          <Link href="/terms" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Terms
          </Link>
          <Link href="/privacy" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Privacy
          </Link>
          <Link href="/sign-in" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Sign in
          </Link>
        </nav>
      </div>
    </footer>
  );
}
