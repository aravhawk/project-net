import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, type LegalSection } from "@/components/legal/legal-page";
import { LEGAL_MIN_AGE, legalContactEmail } from "@/lib/legal";
import { publicPageMetadata } from "@/lib/seo/metadata";

export const metadata: Metadata = publicPageMetadata({
  path: "/terms",
  title: "Terms of service",
  description:
    "The agreement between you and The Project Network: who can join, invitations, what you post, moderation and leaving.",
});

export default function TermsPage() {
  const email = legalContactEmail();
  const sections: LegalSection[] = [
    {
      title: "Who can join",
      body: (
        <>
          <p>
            The Project Network is invitation only. You must be at least {LEGAL_MIN_AGE} years old to have an account, and
            if the law where you live sets a higher age for using a service like this, you must meet that age instead.
            Confirming your age when you register is a condition of joining. If we learn that a member is younger than
            that, we remove the account and its contents.
          </p>
          <p>
            You may hold one account, you must register with your own real name, and what you tell us about yourself
            must be accurate. Do not use someone else’s identity.
          </p>
        </>
      ),
    },
    {
      title: "Your account",
      body: (
        <>
          <p>
            There are no passwords. You sign in with a link or code sent to your email address, or with Google. Keep
            access to that email account secure, because anyone who controls it can sign in as you. You are responsible
            for what happens under your account. Tell us at once if you think someone else is using it.
          </p>
        </>
      ),
    },
    {
      title: "Invitations",
      body: (
        <>
          <p>
            Every member can invite a limited number of people. An invitation is a promise that you would vouch for the
            person. Do not sell, trade or advertise invitations, and do not send them in bulk. If someone you invited is
            removed for serious abuse, we may limit your invitations too. We never show other members who invited whom.
          </p>
        </>
      ),
    },
    {
      title: "What you post",
      body: (
        <>
          <p>
            You keep ownership of everything you post, including projects, research, comments and images. You are
            responsible for it, so post only what you have the right to share, credit other people’s work, and do not
            post anyone’s private information.
          </p>
          <p>
            To run the network, you give us permission to store your content, show it to the members who are allowed to
            see it, resize and re-encode your images, produce excerpts and previews, send it in notifications and email,
            and keep backups. This permission is limited to operating The Project Network and lasts until your account is
            deleted, apart from short-lived backups. An entry or comment you delete disappears from the network at once,
            but we keep the stored copy with your account until then, so moderators can still act on reports about it
            and your data download stays complete. We do not sell your content and we do not use it to train artificial
            intelligence models. Prompts and code you send to the builder agents are the exception, described below.
          </p>
          <p>
            Your work is visible to signed-in members, not to the public. Other members can still copy or screenshot
            what they can see, so do not post anything you need to keep confidential.
          </p>
        </>
      ),
    },
    {
      title: "Builder agents",
      body: (
        <>
          <p>
            The builder agents write and run code for you from a prompt. Each member draws on a shared monthly
            allowance, shown in Settings &gt; Usage. A run that would go past your allowance does not start, and a run
            in progress stops at the next model call once it is spent. Allowances reset each month and do not carry
            over. We may queue, delay or cancel runs when the service is busy, and runs stop when an account is suspended
            or removed.
          </p>
          <p>
            What an agent makes is yours, and you are responsible for it as if you had written it. Your prompts and code
            are processed by the model gateway and the makers of the models behind it, and Meta may use them to train
            its models. An app is served at a public address that anyone with the link can open, so do not put secrets or
            other people’s private information in it. The address of your app is a name you pick, and each address belongs to one member, first come first served. Do not pick one that passes as another person, project or the network itself. We may take an app down, take back an address that does, and remove builds that break the rules
            below. Generated code can be wrong or insecure. Check it before you rely on it.
          </p>
          <p>
            Launch Kit works only on public repositories you own, and only through the GitHub app you install. You are
            responsible for what it writes and for any pull request you open: it is opened under the app, on your
            repository, and nothing merges unless you merge it. Do not point it at a repository whose code you may not
            share with the model makers described above. Code and dependencies run inside the build and can access the
            run&rsquo;s temporary credentials. Use a repository and dependencies you trust. You may remove the app from
            GitHub at any time.
          </p>
          <p>
            Portfolio drafts resume bullets, Common App activities and science fair abstracts from your own published projects.
            Every line names the project, update or commit it came from, and a number the sources do not contain is
            refused, but a draft can still be wrong or leave out something that matters. You are responsible for what you
            submit to a school, a competition or an employer. Read each line against its source and correct it first.
          </p>
          <p>
            In a Build Weekend you build a project during the window and enter it, alone or in a team room of up to four.
            Only a project you posted since building started, and made by you or your room, can be entered, and one
            project can be entered in one weekend. Members vote with the Signal, and a team&rsquo;s own Signals do not
            count, and Signals count as they stood when voting ended. Projects that were hidden or deleted, or whose author is
            no longer an active member, do not compete. The top three teams that got at least one Signal from another member receive extra usage for the month in which voting ended,
            even if the result is processed a few minutes after the month changes, from a reserve that is capped each month, so the amount can be smaller than announced or none. We may remove
            an entry, or the Signals behind it, if the rules were broken, and the result of a weekend can be corrected
            after it is announced.
          </p>
          <p>
            Anyone who can see a project made with a builder agent can remix it: they start from a copy of its code, which they
            can read and keep, change it and post the result under their own name, with credit to yours shown on their project. Do not post an app
            you do not want others to build on. A remix gets its own address and is the remixer&rsquo;s to keep, and you
            cannot remove the credit from a remix of someone else&rsquo;s project.
          </p>
        </>
      ),
    },
    {
      title: "Rules",
      body: (
        <>
          <p>
            Everyone follows the <Link href="/conduct" className="text-signal underline underline-offset-4">code of conduct</Link>,
            which is part of these terms. In addition, you must not:
          </p>
          <ul>
            <li>break the law, or post content that exploits children, incites violence or infringes someone’s rights;</li>
            <li>upload malware, or try to probe, overload or get around the security of the service;</li>
            <li>scrape the network, or collect members’ information by automated means;</li>
            <li>create accounts by automated means, or use the network to send spam;</li>
            <li>use the builder agents to make malware, phishing pages, spam or apps that impersonate someone, or to reach other members’ data.</li>
          </ul>
        </>
      ),
    },
    {
      title: "Moderation",
      body: (
        <>
          <p>
            Names and images are checked, partly by automated tools, and members can flag content. We may hide or
            remove content, warn, mute, suspend or remove accounts, and we may report illegal material to the
            authorities, including child sexual abuse material. Moderators record the reason for each action, and you can
            appeal a decision from the notice you receive.
          </p>
        </>
      ),
    },
    {
      title: "Leaving",
      body: (
        <>
          <p>
            You can delete your account at any time in Settings. Nothing is removed for 30 days. To cancel during that
            time, sign in and choose Cancel deletion. After that your profile, entries, comments, images and other content are
            deleted. If you invited someone, a bare record that the account existed, without your name, email or content, stays so that
            their invitation records remain intact. If you did not, nothing of the account stays, and the person who invited you gets their invitation back. If you ask us to remove an account right away, for example because you
            made two by mistake, an administrator can delete it without the 30 day grace period. If you connected our
            GitHub app, we wait for GitHub to confirm its removal before erasing your account.
          </p>
          <p>
            We may suspend or end your access if you break these terms or the code of conduct, or if we have to in order
            to protect the network or follow the law.
          </p>
        </>
      ),
    },
    {
      title: "No warranty, and limits on liability",
      body: (
        <>
          <p>
            The Project Network is provided as it is and as it is available. We work to keep it running and your work
            safe, but we do not promise it will be uninterrupted or free of errors, and you should keep your own copy of
            anything important (Settings lets you download your data).
          </p>
          <p>
            To the extent the law allows, we are not liable for indirect or consequential losses, or for what other
            members post. Nothing in these terms limits any right you have under consumer protection law where you live,
            or excludes liability that cannot be excluded.
          </p>
        </>
      ),
    },
    {
      title: "Changes to these terms",
      body: (
        <p>
          We may update these terms. When a change matters, we tell members in the app or by email before it takes
          effect. If you keep using the network after that, you accept the new terms. If you do not, you can delete your
          account.
        </p>
      ),
    },
    {
      title: "Contact",
      body: (
        <p>
          Questions about these terms: <a href={`mailto:${email}`} className="text-signal underline underline-offset-4">{email}</a>.
          How we handle personal information is explained in the{" "}
          <Link href="/privacy" className="text-signal underline underline-offset-4">privacy policy</Link>.
        </p>
      ),
    },
  ];

  return (
    <LegalPage
      current="/terms"
      title="Terms of service"
      intro={
        <p>
          These terms are the agreement between you and The Project Network. By creating an account or using the
          network, you agree to them. They are written to be read.
        </p>
      }
      sections={sections}
    />
  );
}
