import Link from "next/link";
import { redirect } from "next/navigation";
import { getViewer } from "@/lib/auth/viewer";
import { Wordmark } from "@/components/shell/wordmark";
import { Button } from "@/components/ui/button";
import { KindMark, ProjectStatusTrack } from "@/components/entry/kind-mark";
import { Ticket } from "@/components/invite/ticket";
import { StubRow } from "@/components/invite/stub-row";
import { Reveal, TicketEntrance } from "@/components/landing/reveal";
import { cn } from "@/lib/utils";

/**
 * The only public marketing surface. Nothing from inside the network is shown here.
 * Signed-in active members go straight to /home.
 */
export default async function LandingPage() {
  const viewer = await getViewer();
  if (viewer?.status === "active") redirect("/home");

  return (
    <div className="relative overflow-x-clip">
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
      </main>

      <Footer />
    </div>
  );
}

const container = "mx-auto w-full max-w-[88rem] px-4 sm:px-8";
const sectionRule = "border-t border-rule py-20 md:py-28";
const h2 = "type-display text-balance text-[2rem] leading-[1.08] text-ink sm:text-[2.5rem] lg:text-[2.875rem]";
const body = "text-base leading-relaxed text-ink-2 sm:text-[1.0625rem]";

function Hero() {
  return (
    <section
      aria-labelledby="hero-title"
      className={cn(
        container,
        "grid min-h-[calc(100dvh-4rem)] content-center gap-9 pt-4 pb-12 md:gap-12 md:pb-16",
        "xl:grid-cols-[minmax(0,1fr)_minmax(0,30rem)] xl:items-center xl:gap-20 xl:pt-0 2xl:grid-cols-[minmax(0,1fr)_minmax(0,36rem)]",
      )}
    >
      <div>
        <Reveal>
          <h1
            id="hero-title"
            className="type-display text-balance text-[clamp(2.1rem,1.2rem+3.6vw,4.5rem)] 2xl:text-[4.9rem] leading-[1.04] tracking-[-0.025em] text-ink"
          >
            A private network for people who <em className="pr-[0.04em]">build</em>.
          </h1>
        </Reveal>
        <Reveal delay={0.08}>
          <p className="mt-5 max-w-[34rem] text-[1.0625rem] leading-relaxed text-ink-2 sm:text-lg md:mt-6">
            Join by invitation, use your real name, and share projects and research as they develop.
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
    <section aria-labelledby="invitation-title" className={sectionRule}>
      <div className={cn(container, "grid gap-12 lg:grid-cols-12 lg:gap-x-10")}>
        <Reveal inView className="lg:col-span-5">
          <p aria-hidden className="type-display text-[clamp(7rem,24vw,14rem)] leading-[0.82] tracking-[-0.04em] text-ink">
            10
          </p>
          <StubRow accepted={3} waiting={1} className="mt-8" />
        </Reveal>

        <div className="lg:col-span-6 lg:col-start-7">
          <Reveal inView delay={0.05}>
            <h2 id="invitation-title" className={h2}>
              Ten invitations per member, ever.
            </h2>
          </Reveal>
          <Reveal inView delay={0.1}>
            <p className={cn(body, "mt-5 max-w-[34rem]")}>
              Each invitation is a single-use code. Once someone accepts it, that slot is gone for good. A code that
              expires unused gives its slot back.
            </p>
            <p className={cn(body, "mt-4 max-w-[34rem]")}>
              Every profile names the member who invited that person. People invite carefully because they vouch for who
              they bring in.
            </p>
          </Reveal>
          <Reveal inView delay={0.15}>
            <Lineage />
          </Reveal>
        </div>
      </div>
    </section>
  );
}

/** Invitation lineage drawn with real text and CSS rules, one indent per step. */
function Lineage() {
  const rows = [
    { label: "A founder", you: false },
    { label: "The member who invited you", you: false },
    { label: "You", you: true },
    { label: "Up to ten people you invite", you: false },
  ];
  return (
    <ol className="mt-10 grid list-none gap-0 p-0 text-[15px]" aria-label="How an invitation passes along">
      {rows.map((row, i) => (
        <li
          key={row.label}
          className="flex items-center gap-2.5 py-1.5"
          style={{ paddingLeft: `${i * 1.25}rem` }}
        >
          {i > 0 ? (
            <span aria-hidden className="mb-2 size-3 shrink-0 border-b border-l border-rule-strong" />
          ) : null}
          <span className={cn(row.you ? "font-medium text-signal" : i === rows.length - 1 ? "text-ink-2" : "text-ink")}>
            {row.label}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Identity() {
  return (
    <section aria-labelledby="identity-title" className={sectionRule}>
      <div className={cn(container, "grid lg:grid-cols-12")}>
        <div className="lg:col-span-8 lg:col-start-3 xl:col-span-7 xl:col-start-4">
          <Reveal inView>
            <h2 id="identity-title" className={h2}>
              Everyone uses their real name.
            </h2>
          </Reveal>
          <Reveal inView delay={0.08}>
            <p className="type-display mt-6 text-balance text-[1.5rem] leading-[1.3] text-ink-2 sm:text-[1.875rem]">
              Accounts activate once{" "}
              <span className="text-ink underline decoration-rule-strong decoration-1 underline-offset-[6px]">
                a GitHub profile
              </span>
              ,{" "}
              <span className="text-ink underline decoration-rule-strong decoration-1 underline-offset-[6px]">
                an ORCID record
              </span>
              , or{" "}
              <span className="text-ink underline decoration-rule-strong decoration-1 underline-offset-[6px]">
                a domain you own
              </span>{" "}
              confirms who you are.
            </p>
          </Reveal>
          <Reveal inView delay={0.14}>
            <div className="mt-12 grid gap-x-12 gap-y-8 border-t border-rule pt-8 sm:grid-cols-2">
              <div>
                <h3 className="text-[15px] font-medium text-ink">How it is checked</h3>
                <p className={cn(body, "mt-2 text-[15px] sm:text-[15px]")}>
                  The name you register is compared with the name on the account you connect. For a domain, add a DNS
                  record, a meta tag, or a file at a well-known path.
                </p>
              </div>
              <div>
                <h3 className="text-[15px] font-medium text-ink">When it does not match</h3>
                <p className={cn(body, "mt-2 text-[15px] sm:text-[15px]")}>
                  Nothing is rejected automatically. A person reviews the name. Until an account is verified, it can see
                  its invitation status and nothing else.
                </p>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
}

const KINDS: { kind: "project" | "update" | "research" | "ask" | "note"; text: string }[] = [
  { kind: "project", text: "A living page for something you are building, with a timeline of updates." },
  { kind: "update", text: "A dated entry on a project’s timeline." },
  { kind: "research", text: "Findings and preprints, with an abstract and a link to the DOI, arXiv, or PDF." },
  { kind: "ask", text: "A question or request for feedback, marked resolved when it is answered." },
  { kind: "note", text: "A short thought tied to your work. Five hundred characters at most, always tagged." },
];

const SPACES = ["Software & Systems", "AI & Machine Learning", "Hardware & Robotics", "Science & Research"];

function TheWork() {
  return (
    <section aria-labelledby="work-title" className={sectionRule}>
      <div className={container}>
        <Reveal inView>
          <h2 id="work-title" className={h2}>
            Made for work in progress.
          </h2>
          <p className={cn(body, "mt-5 max-w-[38rem]")}>
            Everything posted is about a project or a finding. Projects stay open as they change, and research carries
            an abstract and a link to its DOI.
          </p>
        </Reveal>

        <div className="mt-12 grid gap-14 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:gap-20">
          <Reveal inView>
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
          </Reveal>

          <Reveal inView delay={0.1}>
            <h3 className="text-[15px] font-medium text-ink">Spaces</h3>
            <p className="mt-1.5 text-[15px] leading-relaxed text-ink-2">
              Every entry belongs to one space. The founders curate them.
            </p>
            <ul className="m-0 mt-5 list-none divide-y divide-rule border-y border-rule p-0">
              {SPACES.map((space) => (
                <li key={space} className="type-display py-3.5 text-[1.375rem] leading-snug text-ink">
                  {space}
                </li>
              ))}
            </ul>
          </Reveal>
        </div>

        <Reveal inView className="mt-16 border-t border-rule pt-10 md:mt-20">
          <p className="type-display text-balance text-[clamp(1.75rem,1rem+3vw,3rem)] leading-[1.1] tracking-[-0.02em] text-ink">
            No ads. No reposts. No personalized feed.
          </p>
          <p className={cn(body, "mt-4 max-w-[38rem]")}>
            Following is chronological. Discover ranks by a published formula that is the same for everyone.
          </p>
        </Reveal>
      </div>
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
          <Link href="/sign-in" className="inline-flex h-10 items-center text-ink-2 transition-colors hover:text-ink">
            Sign in
          </Link>
        </nav>
      </div>
    </footer>
  );
}
