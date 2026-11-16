import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { entries, spaces } from "@/lib/db/schema";
import { listOpenSpaces } from "@/lib/entries/composer-data";
import { mediaUrl } from "@/lib/media";
import { EntryForm } from "@/components/composer/entry-form";

export const metadata: Metadata = { title: "Edit entry" };

export default async function EditEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const viewer = await requireActiveMember();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const db = await getDb();
  const [entry] = await db.select().from(entries).where(and(eq(entries.id, id), isNull(entries.deletedAt))).limit(1);
  if (!entry || entry.authorId !== viewer.id) notFound();

  // Once the entry is known to be the viewer's, the rest of the form's data is read in one round trip.
  const [open, [currentSpace], [parent]] = await Promise.all([
    listOpenSpaces(db),
    db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(eq(spaces.id, entry.spaceId)).limit(1),
    entry.kind === "update" && entry.parentId
      ? db.select({ title: entries.title }).from(entries).where(eq(entries.id, entry.parentId)).limit(1)
      : Promise.resolve([]),
  ]);
  // An archived space stays selectable for entries already in it.
  const spaceOptions = currentSpace && !open.some((s) => s.id === currentSpace.id) ? [...open, currentSpace] : open;
  const parentTitle: string | null = parent?.title ?? null;

  return (
    <EntryForm
      mode="edit"
      kind={entry.kind}
      entryId={entry.id}
      viewerId={viewer.id}
      spaces={spaceOptions}
      projects={entry.kind === "update" && entry.parentId ? [{ id: entry.parentId, title: parentTitle ?? "Project" }] : []}
      inheritedSpaceName={entry.kind === "update" ? (currentSpace?.name ?? null) : null}
      initial={{
        spaceId: entry.spaceId,
        parentId: entry.parentId ?? "",
        title: entry.title ?? "",
        summary: entry.summary ?? "",
        projectStatus: entry.projectStatus ?? "building",
        links: entry.links,
        tags: entry.tags,
        cover: entry.coverUploadId ? { id: entry.coverUploadId, url: mediaUrl(entry.coverUploadId, "thumb") } : null,
        body: entry.bodyMd,
      }}
    />
  );
}
