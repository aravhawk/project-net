import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ArrowUpRightIcon, CheckCircleIcon, EyeSlashIcon, GitForkIcon } from "@phosphor-icons/react/dist/ssr";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { isAdministrator, isStaff, requireActiveMember } from "@/lib/auth/viewer";
import { excerpt, longDate, plural } from "@/lib/format";
import { hydrateEntryCards, type EntryCard } from "@/lib/entries/cards";
import {
  findComment,
  listSignalers,
  listUpdateIds,
  loadBacklinkCards,
  loadCommentTree,
  loadEntryDetail,
  type EntryDetail,
} from "@/lib/entries/detail";
import { resolveInlineMedia, resolveTreeMedia } from "@/lib/entries/inline-media";
import type { Link as EntryLink } from "@/lib/db/schema";
import { cn } from "@/lib/utils";
import { Page, RailSection } from "@/components/shell/page";
import { Avatar } from "@/components/member/avatar";

import { MemberName } from "@/components/member/member-name";
import { KindMark, ProjectStatusTrack } from "@/components/entry/kind-mark";
import { BookmarkButton, CommentCount, SignalButton } from "@/components/entry/entry-actions";
import { CollectionPicker } from "@/components/collections/collection-picker";
import { Prose } from "@/components/entry/prose";
import { EntryMenu } from "@/components/entry/entry-menu";
import { WatchButton } from "@/components/entry/watch-button";
import { CollaboratorsManager } from "@/components/entry/collaborators-manager";
import { LeaveProject } from "@/components/entry/leave-project";
import { Discussion } from "@/components/entry/discussion";
import { InlineUpdate } from "@/components/entry/inline-update";
import { VerifiedMark } from "@/components/member/verified-mark";
import { ProjectAppBar } from "@/components/agents/project-app-bar";
import { RemixTree } from "@/components/agents/remix-tree";
import { findRemixSource, loadRemixOrigin, loadRemixTreePage } from "@/lib/agents/remix";

type Props = { params: Promise<{ id: string }> };

const load = cache(async (id: string) => {
  const viewer = await requireActiveMember();
  if (!z.uuid().safeParse(id).success) return null;
  const db = await getDb();
  const detail = await loadEntryDetail(db, { id: viewer.id, staff: isStaff(viewer), administrator: isAdministrator(viewer) }, id);
  return detail ? { viewer, db, detail } : null;
});

function headline(d: EntryDetail) {
  const { entry, parent } = d;
  if (entry.title) return entry.title;
  if (entry.kind === "update") return parent?.title ? `Update to ${parent.title}` : "Update";
  return excerpt(entry.bodyMd ?? "", 70) || "Note";
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const loaded = await load(id);
  return { title: loaded ? headline(loaded.detail) : "Not found" };
}

function host(url: string) {
  try {
    const u = new URL(url);
    return `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}

const EXTERNAL_REL = "noopener noreferrer nofollow ugc";

/** Plain list of outbound links. */
function LinkList({ links, label }: { links: EntryLink[]; label: string }) {
  if (links.length === 0) return null;
  return (
    <section aria-label={label} className="px-4 sm:px-6">
      <ul className="divide-y divide-rule border-y border-rule">
        {links.map((l, i) => (
          <li key={`${l.url}-${i}`}>
            <a
              href={l.url}
              target="_blank"
              rel={EXTERNAL_REL}
              className="group flex items-center gap-3 py-3 text-[15px] transition-colors hover:text-signal"
            >
              <span className="font-medium text-ink group-hover:text-signal">{l.label}</span>
              <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-ink-3">{host(l.url)}</span>
              <ArrowUpRightIcon aria-hidden className="size-4 shrink-0 text-ink-3 group-hover:text-signal" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Research sources (DOI, arXiv, PDF) get more weight: outlined, two across on wider screens. */
function SourceLinks({ links }: { links: EntryLink[] }) {
  if (links.length === 0) return null;
  return (
    <section aria-label="Sources" className="px-4 sm:px-6">
      <h2 className="mb-2 text-sm font-semibold text-ink">Sources</h2>
      <ul className="grid gap-2 sm:grid-cols-2">
        {links.map((l, i) => (
          <li key={`${l.url}-${i}`}>
            <a
              href={l.url}
              target="_blank"
              rel={EXTERNAL_REL}
              className="group flex h-full items-center gap-3 rounded-md border border-rule-strong px-3.5 py-3 transition-colors hover:border-signal hover:bg-signal-wash/50"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-medium text-ink">{l.label}</span>
                <span className="block truncate font-mono text-xs text-ink-3">{host(l.url)}</span>
              </span>
              <ArrowUpRightIcon aria-hidden className="size-4 shrink-0 text-ink-3 group-hover:text-signal" />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul aria-label="Tags" className="flex flex-wrap gap-2 px-4 sm:px-6">
      {tags.map((t) => (
        <li key={t}>
          <Link
            href={`/tags/${encodeURIComponent(t)}`}
            className="inline-flex h-10 items-center rounded-md border border-rule-strong px-3 font-mono text-[13px] text-ink-2 sm:h-8 sm:px-2.5 transition-colors hover:border-ink-3 hover:bg-paper-2 hover:text-ink"
          >
            {t}
          </Link>
        </li>
      ))}
    </ul>
  );
}

function UpdatesTimeline({ cards, canPost, projectId }: { cards: EntryCard[]; canPost: boolean; projectId: string }) {
  return (
    <section id="updates" aria-labelledby="updates-title" className="mx-4 scroll-mt-20 border-t border-rule pt-8 sm:mx-6">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-3">
        <h2 id="updates-title" className="type-display flex items-baseline gap-3 text-[1.625rem] text-ink">
          Updates <span className="font-mono text-xs text-ink-3 tabular-nums">{cards.length}</span>
        </h2>
        {canPost ? <InlineUpdate projectId={projectId} /> : null}
      </div>
      {cards.length === 0 ? (
        <p className="mt-5 max-w-[52ch] text-sm leading-relaxed text-ink-3">
          {canPost ? "No updates yet. Post one when something changes, however small." : "No updates yet."}
        </p>
      ) : (
        <ol className="mt-6 ml-[4px] border-l border-rule">
          {cards.map((c, i) => (
            <li key={c.id} className="relative pb-9 pl-6 last:pb-2">
              <span
                aria-hidden
                className={cn("absolute top-[7px] -left-[4.5px] size-[9px] rounded-full ring-4 ring-paper", i === 0 ? "bg-signal" : "bg-rule-strong")}
              />
              <div className="flex items-center gap-2 font-mono text-xs text-ink-3">
                <time dateTime={c.publishedAt.toISOString()}>{longDate(c.publishedAt)}</time>
                <span aria-hidden>·</span>
                <span className="truncate font-sans">{c.author.legalName}</span>
                {c.author.verified ? <VerifiedMark /> : null}
              </div>
              {c.title ? (
                <h3 className="type-display mt-1 text-[1.25rem] leading-snug text-ink">
                  <Link href={`/e/${c.id}`} className="hover:underline hover:underline-offset-4">
                    {c.title}
                  </Link>
                </h3>
              ) : null}
              {c.excerpt ? (
                <p className={cn("mt-1.5 line-clamp-4 max-w-[60ch] text-[15px] leading-relaxed", c.title ? "text-ink-2" : "text-ink")}>
                  {c.title ? c.excerpt : <Link href={`/e/${c.id}`} className="hover:underline hover:underline-offset-4">{c.excerpt}</Link>}
                </p>
              ) : null}
              {c.hidden ? (
                <p className="mt-2 inline-flex items-center gap-1.5 text-xs text-danger">
                  <EyeSlashIcon className="size-3.5" /> Hidden pending review
                </p>
              ) : null}
              <div className="mt-2 -ml-1.5 flex items-center gap-0.5">
                <SignalButton entryId={c.id} count={c.signalCount} active={c.viewerSignaled} />
                <CommentCount entryId={c.id} count={c.commentCount} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export default async function EntryPage({ params }: Props) {
  const { id } = await params;
  const loaded = await load(id);
  if (!loaded) notFound();
  const { viewer, db, detail } = loaded;
  const { entry, author, space, parent, flags } = detail;
  const staff = isStaff(viewer);
  const dv = { id: viewer.id, staff, administrator: isAdministrator(viewer) };
  const kind = entry.kind;

  // Each branch chains its own second step, so none waits for the slowest first step. At most two round trips deep.
  const [updateCards, backlinkCards, signalers, tree, bodyHtml, app, origin, remixItems] = await Promise.all([
    kind === "project" ? listUpdateIds(db, dv, entry.id).then((ids) => hydrateEntryCards(db, ids, viewer.id)) : Promise.resolve([]),
    loadBacklinkCards(db, dv, entry.id),
    flags.isAuthor ? listSignalers(db, entry.id) : Promise.resolve([]),
    loadCommentTree(db, dv, entry).then((t) => resolveTreeMedia(db, t)),
    resolveInlineMedia(db, entry.bodyHtml),
    kind === "project" ? findRemixSource(db, dv, entry.id) : Promise.resolve(null),
    kind === "project" ? loadRemixOrigin(db, dv, entry.id) : Promise.resolve(null),
    kind === "project" ? loadRemixTreePage(db, dv, entry.id) : Promise.resolve({ items: [], more: false }),
  ]);
  const accepted = kind === "ask" ? findComment(tree, entry.acceptedCommentId) : null;
  const answered = kind === "ask" && Boolean(entry.acceptedCommentId);

  const title = headline(detail);
  const showHeading = kind !== "note";
  const withCollaborators = detail.collaborators;

  const aside: React.ReactNode[] = [];
  if (kind === "project" && flags.isAuthor) {
    aside.push(
      <RailSection key="collab" title="Collaborators">
        <CollaboratorsManager projectId={entry.id} collaborators={withCollaborators} />
      </RailSection>,
    );
  }
  if (kind === "project" && flags.canPostUpdate && !flags.isAuthor) {
    aside.push(
      <RailSection key="leave" title="Your role">
        <LeaveProject projectId={entry.id} viewerId={viewer.id} />
      </RailSection>,
    );
  }
  if (flags.isAuthor && signalers.length > 0) {
    aside.push(
      <RailSection key="signalers" title="Signaled by">
        <details className="group">
          <summary className="cursor-pointer text-[13px] text-ink-2 hover:text-ink">
            {plural(signalers.length, "member")}
            <span className="sr-only">. Show who</span>
          </summary>
          <ul className="mt-3 grid gap-2">
            {signalers.map((m) => (
              <li key={m.id} className="flex items-center gap-2 text-[13px]">
                <Avatar name={m.legalName} src={m.avatarUrl} size={22} />
                <MemberName member={m} showHandle={false} className="min-w-0" />
              </li>
            ))}
          </ul>
        </details>
        <p className="text-xs leading-relaxed text-ink-3">Only you can see who signaled. Everyone sees the count.</p>
      </RailSection>,
    );
  }
  if (backlinkCards.length > 0) {
    aside.push(
      <RailSection key="backlinks" title="Referenced in">
        <ul className="grid divide-y divide-rule border-y border-rule">
          {backlinkCards.map((c) => (
            <li key={c.id}>
              <Link href={`/e/${c.id}`} className="grid gap-0.5 py-2.5 hover:text-signal">
                <span className="font-mono text-xs text-ink-3">{c.kind === "update" && c.parent?.title ? `Update, ${c.parent.title}` : c.kind}</span>
                <span className="line-clamp-2 text-[14px] leading-snug text-ink">{c.title ?? c.excerpt}</span>
              </Link>
            </li>
          ))}
        </ul>
      </RailSection>,
    );
  }

  return (
    <Page aside={aside.length > 0 ? <>{aside}</> : undefined}>
      <article className="grid grid-cols-[minmax(0,1fr)] gap-7 pt-5 md:pt-10">
        <header className="grid gap-4 px-4 sm:px-6">
          {kind === "update" ? (
            parent ? (
              <Link href={`/e/${parent.id}`} className="flex w-fit max-w-full items-center gap-2 text-[13px] text-ink-3 hover:text-ink">
                <KindMark kind="project" />
                <span className="truncate text-ink-2 underline-offset-4 hover:underline">{parent.title ?? "Project"}</span>
              </Link>
            ) : (
              <p className="text-[13px] text-ink-3">The project this update belongs to is no longer available.</p>
            )
          ) : null}

          {origin ? (
            <p className="flex w-fit max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[13px] text-ink-3">
              <GitForkIcon aria-hidden className="size-3.5 shrink-0" />
              {origin.parent ? (
                <>
                  <span>Remixed from</span>
                  <Link href={`/e/${origin.parent.id}`} className="text-ink-2 underline-offset-4 hover:underline">
                    {origin.parent.title ?? "a project"}
                  </Link>
                  <span>by</span>
                  <MemberName member={origin.parent.author} showHandle={false} />
                </>
              ) : (
                <span>Remixed from a project that is no longer available</span>
              )}
            </p>
          ) : null}

          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {kind !== "update" ? <KindMark kind={kind} /> : <KindMark kind="update" />}
            {kind === "project" && entry.projectStatus ? <ProjectStatusTrack status={entry.projectStatus} /> : null}
            {answered ? (
              <span className="inline-flex items-center gap-1 font-mono text-signal">
                <CheckCircleIcon weight="fill" className="size-3.5" /> Answered
              </span>
            ) : null}
            <Link href={`/s/${space.slug}`} className="truncate py-3 -my-3 text-ink-3 hover:text-ink hover:underline sm:my-0 sm:py-0">
              {space.name}
            </Link>
          </div>

          {showHeading ? (
            <h1
              className={cn(
                "type-display text-balance text-ink",
                kind === "project" && "text-[2.25rem] leading-[1.05] md:text-[3.25rem]",
                kind === "research" && "text-[2rem] leading-[1.1] md:text-[2.75rem]",
                kind !== "project" && kind !== "research" && "text-[2rem] leading-[1.12] md:text-[2.5rem]",
              )}
            >
              {title}
            </h1>
          ) : (
            <h1 className="sr-only">{title}</h1>
          )}

          {kind === "project" && entry.summary ? (
            <p className="max-w-[56ch] text-[1.125rem] leading-relaxed text-ink-2 md:text-[1.25rem]">{entry.summary}</p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
            <Avatar name={author.legalName} src={author.avatarUrl} size={32} />
            <div className="grid min-w-0 gap-0.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2">
                {kind === "research" ? <span className="text-ink-3">By</span> : null}
                <MemberName member={author} className="max-sm:-my-2.5 max-sm:py-2.5" />
              </div>
              <p className="type-meta">
                <time dateTime={entry.publishedAt.toISOString()}>{longDate(entry.publishedAt)}</time>
                {entry.editedAt ? (
                  <>
                    {" "}
                    <span aria-hidden>·</span> <span>Edited {longDate(entry.editedAt)}</span>
                  </>
                ) : null}
              </p>
            </div>
          </div>

          {withCollaborators.length > 0 ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
              <span>With</span>
              {withCollaborators.map((m, i) => (
                <span key={m.id} className="inline-flex items-center gap-1">
                  <MemberName member={m} showHandle={false} />
                  {i < withCollaborators.length - 1 ? <span aria-hidden>,</span> : null}
                </span>
              ))}
            </p>
          ) : null}

          {flags.hidden ? (
            <p role="status" className="flex items-start gap-2 rounded-md bg-danger-wash px-3 py-2.5 text-sm text-danger">
              <EyeSlashIcon className="mt-0.5 size-4 shrink-0" />
              <span>This entry is hidden pending review. Only you and moderators can see it.</span>
            </p>
          ) : null}
        </header>

        <div className="flex items-center gap-1.5 sm:gap-2 border-y border-rule px-4 py-3 sm:px-6">
          <SignalButton entryId={entry.id} count={entry.signalCount} active={flags.signaled} size="md" />
          <BookmarkButton entryId={entry.id} active={flags.bookmarked} showLabel />
          <CollectionPicker entryId={entry.id} variant="button" />
          {kind === "project" ? <WatchButton projectId={entry.id} active={flags.watching} /> : null}
          <CommentCount entryId={entry.id} count={entry.commentCount} />
          <div className="ml-auto">
            <EntryMenu
              entryId={entry.id}
              canEdit={flags.isAuthor}
              canDelete={flags.canDelete}
              canFlag={!flags.isAuthor}
              noun={kind === "ask" ? "question" : kind}
            />
          </div>
        </div>

        {kind === "project" && detail.coverUrl ? (
          <figure className="px-4 sm:px-6">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={detail.coverUrl}
              alt=""
              decoding="async"
              fetchPriority="high"
              className="aspect-[16/9] w-full rounded-md bg-paper-3 object-cover outline outline-1 -outline-offset-1 outline-ink/10"
            />
          </figure>
        ) : null}

        {app ? <ProjectAppBar entryId={entry.id} liveUrl={app.liveUrl} builtWith={app.builtWith} /> : null}

        {kind === "project" ? <LinkList links={entry.links} label="Links" /> : null}

        {kind === "research" ? (
          <>
            {entry.summary ? (
              <section aria-labelledby="abstract-title" className="mx-4 grid gap-2 border-y border-rule py-5 sm:mx-6">
                <h2 id="abstract-title" className="text-sm font-semibold text-ink">
                  Abstract
                </h2>
                <p className="max-w-[64ch] text-[1.0625rem] leading-[1.7] whitespace-pre-line text-ink">{entry.summary}</p>
              </section>
            ) : null}
            <SourceLinks links={entry.links} />
            {detail.coverUrl ? (
              <figure className="px-4 sm:px-6">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={detail.coverUrl} alt="" decoding="async" className="aspect-[16/9] w-full rounded-md bg-paper-3 object-cover outline outline-1 -outline-offset-1 outline-ink/10" />
              </figure>
            ) : null}
          </>
        ) : null}

        {bodyHtml ? (
          <div className="px-4 sm:px-6">
            {kind === "note" ? (
              <Prose html={bodyHtml} className="text-[1.375rem] leading-[1.5] tracking-[-0.005em] md:text-[1.625rem] md:leading-[1.45]" />
            ) : (
              <Prose html={bodyHtml} large />
            )}
          </div>
        ) : null}

        <Tags tags={entry.tags} />

        {kind === "project" ? <UpdatesTimeline cards={updateCards} canPost={flags.canPostUpdate} projectId={entry.id} /> : null}

        {kind === "project" ? <RemixTree items={remixItems.items} more={remixItems.more} /> : null}

        <div className="px-4 sm:px-6">
          <Discussion
            entryId={entry.id}
            isAsk={kind === "ask"}
            viewerId={viewer.id}
            viewerIsEntryAuthor={flags.isAuthor}
            acceptedId={entry.acceptedCommentId}
            tree={tree}
            total={entry.commentCount}
            accepted={accepted}
          />
        </div>
      </article>
    </Page>
  );
}
