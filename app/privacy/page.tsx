import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, type LegalSection } from "@/components/legal/legal-page";
import { LEGAL_MIN_AGE, legalContactEmail } from "@/lib/legal";
import { publicPageMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = publicPageMetadata({
  path: "/privacy",
  title: "Privacy policy",
  description: "What The Project Network collects, why, who handles it and how you control it.",
});

const PROCESSORS: { name: string; job: string }[] = [
  { name: "Clerk", job: "sign-in: your email address and your sessions, and sending the sign-in links and codes" },
  { name: "Neon", job: "our database, which holds the account and content described above" },
  { name: "Netlify", job: "hosting, and storage for uploaded images" },
  {
    name: "Cloudflare",
    job: "serving images, scanning them for known child sexual abuse material, receiving mail sent to our address, passing builder agent requests to the model gateway, and hosting the apps the builder agents make",
  },
  {
    name: "Nightmail (using Amazon SES)",
    job: "sending our email: invitations (to the address a member enters, whether or not that person has an account), account deletion notices, notification digests, and bug reports that members send to our support team, which include the member’s name, handle and member number. Nightmail screens each message for spam before it goes out and keeps a copy of it and its delivery status in its logs, which we do not purge when an account is deleted",
  },
  { name: "OpenAI", job: "automated moderation: images you upload are sent to its moderation service" },
  {
    name: "OpenCode, DeepSeek, Zhipu AI and Meta",
    job: "only if you use the builder agents: OpenCode is the gateway that sends your prompts and code to the models, which today are made by DeepSeek, Zhipu AI and Meta. Meta may use what it receives to train its models",
  },
  { name: "E2B", job: "only if you use the builder agents: the temporary computers where your project is built and run" },
  { name: "Google", job: "only if you choose to sign in or join with it, to confirm your email address" },
  { name: "GitHub and ORCID", job: "only if you choose to connect them to earn a verified checkmark" },
  {
    name: "GitHub (the Project Network app)",
    job: "only if you use Launch Kit: you install our app on your own GitHub account, it reads the public repository you pick and, when you ask, opens a pull request there",
  },
  {
    name: "Your browser’s push service (Google, Mozilla, Apple or Microsoft)",
    job: "only if you turn on push notifications, to deliver them to your device; each message is encrypted so only your device can read it",
  },
];

export default function PrivacyPage() {
  const email = legalContactEmail();
  const sections: LegalSection[] = [
    {
      title: "What we collect",
      body: (
        <>
          <p>
            <strong className="font-medium text-ink">What you give us.</strong> Your email address, your real name and
            handle, and anything you add to your profile: a bio, location, pronouns, links and a photo. Everything you
            post or do: entries, comments, images, signals, follows, saves, collections, mutes, blocks, flags and appeals,
            and your notification settings. If you connect GitHub, ORCID or a domain, the account name or identifier it
            gives us.
          </p>
          <p>
            <strong className="font-medium text-ink">If you turn on push notifications.</strong> For each device you turn
            them on for: the delivery address its browser gave us, the keys used to encrypt messages to it, a rough device
            name such as “Chrome on Android”, and when it last received one. Turning push off on that device, or signing
            out there, deletes them.
          </p>
          <p>
            <strong className="font-medium text-ink">If you use the builder agents.</strong> What you ask for, the plan,
            the code and files the agent writes, its progress log, and the app it builds. For each model call we keep
            which model answered, how many tokens it used and what share of the shared allowance it cost, so your usage
            can be shown and limited. A running total of tokens appears on your profile unless you hide it in Settings
            &gt; Usage. Your prompts and code are sent to the model gateway and the model makers behind it (see below).
            Code and dependencies that run during a build can access the temporary credentials for that run.
            An app a builder agent makes is served from a separate apps address, a web address you choose that is
            shown in the address bar and that anyone with the link can open, not only members. We also keep a private copy of the source files of your app so you can ask for changes later; it is not
            public and is deleted when the app is deleted or your account is. We then keep the address name itself, with
            nothing that links it to you, for 30 days, so nobody else can take it right away.
            You can delete a build yourself from its page or from the Build list. That deletes the run, its progress log, the
            app and its saved source, and every change you asked for to that app. For up to two weeks we also keep, for each model call that was allowed, the build it belonged to and its kind, so a charge that arrives late is still counted. We keep the per-call counts of tokens and
            allowance, with no prompt or code, so deleting a build never gives usage back.
          </p>
          <p>
            <strong className="font-medium text-ink">If you use Launch Kit.</strong> When you connect GitHub we keep the
            number of the installation and the name of your GitHub account. Your run records which repository you chose
            and its GitHub identifier. We ask GitHub for temporary access to that public repository when the run starts, and ask it again, just before each
            time the agent reads the repository, whether it is still public and still shared with Project Network. If it is not, the run
            stops and nothing more is read. The contents of the repository are read by the agent and sent to the model gateway and the makers behind it
            (see below). Launch Kit does not read private repositories. What it makes is kept for you to review: the README text and the
            launch posts stay in the run&rsquo;s record on your account, and the demo GIF, cover images and chart are
            deleted after 30 days. Nothing is written to your repository until you press Open pull request, and
            then only a branch, the README and the GIF, as you see them on the run page. We check that the repository
            is still public and yours before comparing its README or opening the pull request. Disconnecting GitHub
            blocks use of the connection right away. We keep the installation number and retry removal until GitHub
            confirms it. You can also remove the app in your GitHub settings.
          </p>
          <p>
            <strong className="font-medium text-ink">If you use Portfolio.</strong> When you ask for a draft we send the
            model gateway and the makers behind it (see below) the text of the projects you chose, their updates, and,
            when you connected GitHub and linked a public repository you own from a project, the first line of the latest
            commit messages that your own GitHub account made in it (we check again, just before we read them, that the
            repository is still public and still yours, and send nothing if it is not). The draft, the list of what it came from and your note about what it is for stay in the
            run&rsquo;s record on your account until you delete that run or your account. We do not send other members&rsquo;
            projects, private repositories or anything you did not choose.
          </p>
          <p>
            <strong className="font-medium text-ink">If you join a Build Weekend.</strong> We keep that you joined, the
            team room you started or joined and its name, and which of your projects you entered. Signed-in members can
            see the weekend&rsquo;s rooms with their members&rsquo; names, and the entries with their teams. Signal
            counts are shown only after voting ends; the Signals themselves are the ones members give to projects
            anyway. When voting ends the top three teams get extra usage for the month, and each member of a winning team
            gets a notification. The winners and their teams stay listed in the archive of past weekends, for members who
            can see the winning project. Withdrawing a Signal after voting ends does not change the result, which is
            recorded when voting ends. We also keep one running total per month of the extra usage handed out, with no
            names, so the monthly cap holds even after an account is deleted. Leaving a
            weekend before building ends removes your place and your entry. When you delete your account your places,
            entries and rooms you were the last member of are deleted, and a weekend you scheduled stays without your
            name.
          </p>
          <p>
            <strong className="font-medium text-ink">If you remix a project, or someone remixes yours.</strong> Any
            member who can see a project made with a builder agent can start from a copy of its saved source. The
            copy goes into the remixer&rsquo;s own build, where they can read and keep it: files the agent changes are
            shown to them as differences that include the original&rsquo;s lines, and those differences are part of their
            data export. When they post the result,
            we record which project it came from and its place in the chain of remixes. That credit, the original&rsquo;s
            title and author, and the list of remixes on the original are visible to signed-in members. The author of
            the original gets a notification. We never show who invited whom. When you delete your account your
            remix records are deleted with it, and a project of yours that others remixed keeps its own record of
            where it came from.
          </p>
          <p>
            <strong className="font-medium text-ink">What we record.</strong> When you registered and accepted these
            policies, when you were last active, which invitation you joined with, and an audit log of significant actions
            such as moderation decisions. To limit abuse we keep short-lived rate limit counters keyed to a hashed form of
            your network address, not the address itself.
          </p>
          <p>
            <strong className="font-medium text-ink">What stays on your device.</strong> A sign-in session cookie, and
            preferences such as light or dark theme and haptic feedback. We do not use advertising or analytics cookies,
            and we load no third-party tracking scripts.
          </p>
        </>
      ),
    },
    {
      title: "Who sees what",
      body: (
        <>
          <p>
            Your name, handle, profile and posts are visible to signed-in members, not to the public (apps made with the builder agents are the exception: they are served at their own public address). Your real name is
            always shown. We never show publicly who invited whom. Your email address is not shown to other members, though moderators can see it when they handle a report.
            Saves, mutes, blocks and private collections are visible only to you.
          </p>
        </>
      ),
    },
    {
      title: "Why we use it",
      body: (
        <ul>
          <li>to run your account and the network, and to show you the work of the people you follow;</li>
          <li>to send sign-in links, notifications, the push notifications you turned on and the daily digest you have not turned off;</li>
          <li>to keep the network safe: moderation, abuse prevention and security;</li>
          <li>to meet legal obligations and answer valid requests from the authorities.</li>
        </ul>
      ),
    },
    {
      title: "We do not sell your data",
      body: (
        <p>
          We do not sell or rent personal information, we show no ads, and we do not use your content to train
          artificial intelligence models. There is no algorithmic ranking built on profiles of you. The one
          exception is outside our hands: if you use the builder agents, the prompts and code you send go to model
          makers, and Meta may use them to train its models. Do not put anything in a prompt that you would not want
          used that way.
        </p>
      ),
    },
    {
      title: "Services that handle it for us",
      body: (
        <>
          <p>We use a small number of providers, who may process data only to provide their service to us:</p>
          <ul>
            {PROCESSORS.map((p) => (
              <li key={p.name}>
                <strong className="font-medium text-ink">{p.name}</strong>: {p.job}.
              </li>
            ))}
          </ul>
          <p>
            These providers may store data in the United States and other countries. We may also disclose information
            when the law requires it or to protect people from serious harm.
          </p>
        </>
      ),
    },
    {
      title: "How long we keep it",
      body: (
        <>
          <p>
            We keep your account and content while your account exists. An entry or comment you delete disappears from
            the network at once, but its stored copy stays with your account. When you ask to delete your account,
            nothing is removed for 30 days, so you can change your mind. During those days other members stop seeing your entries and comments, even through an old link, and we stop sending you email digests and push notifications. After that we delete your profile, entries,
            comments, images, saves, settings, builder agent runs, the apps they made and the private copy of their source, usage records, Build Weekend places and push notification devices, and your sign-in account at Clerk, and we
            clear the earlier names, handles and email addresses from our record of changes to your account. If you
            invited someone, a bare record that the account existed, with no name, email or content, stays so the
            invitation records of the people you invited remain intact. If you did not, nothing of the account stays, and
            the invitation you joined with is deleted, which gives your inviter the place back.
            An administrator can also delete an account without the grace period, for example when someone asks us to
            remove a duplicate account. Account erasure waits for GitHub to confirm that our app has been removed, so a
            GitHub outage can delay deletion. ORCID and domain connections are freed to be connected to another account.
            Short-lived counters and backups age out on their own, and some records of moderation decisions may be kept
            where needed for safety or the law.
          </p>
        </>
      ),
    },
    {
      title: "Your choices and rights",
      body: (
        <>
          <p>
            In Settings you can edit your profile, change notification and digest settings, download everything you made
            as a JSON file, and delete your account. Depending on where you live, you may have further rights, such as
            access, correction, deletion, objection and complaint to a data protection authority. Write to us and we
            will help.
          </p>
        </>
      ),
    },
    {
      title: "Children",
      body: (
        <p>
          The Project Network is not for anyone under {LEGAL_MIN_AGE}, and we do not knowingly collect information from
          children that young. If you believe a child under {LEGAL_MIN_AGE} has an account, write to us and we will
          remove it.
        </p>
      ),
    },
    {
      title: "Security",
      body: (
        <p>
          Connections are encrypted, there are no passwords to leak, uploaded images are re-encoded to remove hidden
          metadata such as location, and access to member data is limited to the people who need it. No service can
          promise perfect security.
        </p>
      ),
    },
    {
      title: "Changes and contact",
      body: (
        <>
          <p>
            When this policy changes in a way that matters, we tell members in the app or by email. The date at the top
            shows the latest version. Read the{" "}
            <Link href="/terms" className="text-signal underline underline-offset-4">terms of service</Link> for the
            rest of the agreement.
          </p>
          <p>
            Questions, requests and complaints:{" "}
            <a href={`mailto:${email}`} className="text-signal underline underline-offset-4">{email}</a>.
          </p>
        </>
      ),
    },
  ];

  return (
    <LegalPage
      current="/privacy"
      title="Privacy policy"
      intro={
        <p>
          The Project Network is a small, invitation-only place for people to share their work under their real names.
          This page explains what we collect, why, who handles it, and the control you have.
        </p>
      }
      sections={sections}
    />
  );
}
