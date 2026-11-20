import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRightIcon } from "@phosphor-icons/react/dist/ssr";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getPublishDraft } from "@/lib/agents/run-page";
import { listJoinedSpaceIds, listOpenSpaces, listPostableProjects, pickDefaultSpaceId } from "@/lib/entries/composer-data";
import { Page, PageHeader, EmptyState } from "@/components/shell/page";
import { Button } from "@/components/ui/button";
import { KindIcon, type EntryKind } from "@/components/entry/kind-mark";
import { EntryForm } from "@/components/composer/entry-form";
import { COMPOSER_KINDS, KIND_COPY } from "@/components/composer/kinds";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "New entry" };

const kindParam = z.enum(["project", "update", "research", "ask", "note"]);

export default async function NewEntryPage({ searchParams }: { searchParams: Promise<{ kind?: string; project?: string; space?: string; fromRun?: string }> }) {
  const viewer = await requireActiveMember();
  const sp = await searchParams;
  const db = await getDb();
  const projectId = z.uuid().safeParse(sp.project);
  // The joined spaces (for the preselected space) are read with the rest whenever the form may show, not after.
  const mayShowForm = projectId.success || kindParam.safeParse(sp.kind).success;
  const [projects, open, joined] = await Promise.all([
    listPostableProjects(db, viewer.id),
    listOpenSpaces(db),
    mayShowForm ? listJoinedSpaceIds(db, viewer.id) : Promise.resolve([]),
  ]);

  const requested = projectId.success && projects.some((p) => p.id === projectId.data) ? "update" : kindParam.safeParse(sp.kind).data;

  const fromRun = z.uuid().safeParse(sp.fromRun);
  const publish = requested === "project" && fromRun.success ? await getPublishDraft(db, viewer.id, fromRun.data) : null;

  if (publish?.postedAs) redirect(`/e/${publish.postedAs}`);

  const spaceQuery = typeof sp.space === "string" && /^[a-z0-9-]+$/.test(sp.space) ? `&space=${sp.space}` : "";

  if (!requested) {
    return (
      <Page>
        <PageHeader title="New entry" />
        <ul className="divide-y divide-rule border-y border-rule">
          {COMPOSER_KINDS.map((kind) => {
            const disabled = kind === "update" && projects.length === 0;
            const copy = KIND_COPY[kind];
            const inner = (
              <>
                <span className="mt-1 text-ink-2" aria-hidden>
                  <KindIconLarge kind={kind} />
                </span>
                <span className="min-w-0">
                  <span className="type-display block text-[1.375rem] leading-tight text-ink">{copy.title}</span>
                  <span className="mt-1 block max-w-[52ch] text-[15px] leading-relaxed text-ink-2">{copy.when}</span>
                  {disabled ? <span className="mt-1.5 block text-[13px] text-ink-3">Needs a project first.</span> : null}
                </span>
                {disabled ? null : <ArrowRightIcon aria-hidden className="mt-1.5 size-4 text-ink-3 transition-transform group-hover:translate-x-0.5 group-hover:text-ink motion-reduce:transition-none" />}
              </>
            );
            return (
              <li key={kind}>
                {disabled ? (
                  <div aria-disabled className={cn("grid grid-cols-[1.5rem_minmax(0,1fr)] gap-4 px-4 py-5 opacity-70 sm:px-6")}>
                    {inner}
                  </div>
                ) : (
                  <Link
                    href={`/new?kind=${kind}${spaceQuery}`}
                    className="group grid grid-cols-[1.5rem_minmax(0,1fr)_1rem] gap-4 px-4 py-5 transition-colors hover:bg-paper-2/60 focus-visible:bg-paper-2/60 sm:px-6"
                  >
                    {inner}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      </Page>
    );
  }

  if (requested === "update" && projects.length === 0) {
    return (
      <Page>
        <PageHeader title="New update" />
        <EmptyState
          title="Updates belong to a project"
          body="You do not own or collaborate on a project yet. Start one, then post updates as it moves."
          action={
            <Button asChild variant="signal">
              <Link href="/new?kind=project">Start a project</Link>
            </Button>
          }
        />
      </Page>
    );
  }

  const requestedSpace = typeof sp.space === "string" ? open.find((s) => s.slug === sp.space) : undefined;
  const parentId = requested === "update" && projectId.success && projects.some((p) => p.id === projectId.data) ? projectId.data : "";
  const parent = projects.find((p) => p.id === parentId);
  // The project's space is nearly always one of the open spaces already loaded; an archived one is looked up.
  const inheritedSpaceName = parent
    ? (open.find((s) => s.id === parent.spaceId)?.name ?? (await db.query.spaces.findFirst({ where: (s, { eq }) => eq(s.id, parent.spaceId) }))?.name)
    : null;

  return (
    <EntryForm
      mode="create"
      viewerId={viewer.id}
      kind={requested as EntryKind}
      spaces={open}
      projects={projects.map((p) => ({ id: p.id, title: p.title }))}
      initial={{ spaceId: requestedSpace?.id ?? pickDefaultSpaceId(open, joined), parentId, ...(publish && { title: publish.title, summary: publish.summary, links: publish.links }) }}
      fromRunId={publish ? fromRun.data : undefined}
      spaceFromUrl={Boolean(requestedSpace)}
      inheritedSpaceName={inheritedSpaceName ?? null}
    />
  );
}

function KindIconLarge({ kind }: { kind: EntryKind }) {
  return <KindIcon kind={kind} className="size-5" />;
}
