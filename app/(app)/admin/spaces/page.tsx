import type { Metadata } from "next";
import { SquaresFourIcon } from "@phosphor-icons/react/dist/ssr";
import { requireFounder } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { listAdminSpaces } from "@/lib/admin/spaces";
import { ConsoleSection } from "@/components/admin/section";
import { NewSpaceButton, SpaceRow } from "@/components/admin/spaces-admin";
import { EmptyState } from "@/components/shell/page";

export const metadata: Metadata = { title: "Spaces" };

export default async function AdminSpacesPage() {
  await requireFounder();
  const spaces = await listAdminSpaces(await getDb());

  return (
    <ConsoleSection
      title="Spaces"
      description="Every entry belongs to one space. Only founders create and shape them. A space's address is set when it is created and never changes."
      actions={<NewSpaceButton />}
    >
      {spaces.length === 0 ? (
        <EmptyState icon={<SquaresFourIcon />} title="No spaces yet" body="Create the first space so members have somewhere to post." action={<NewSpaceButton />} />
      ) : (
        <ol className="divide-y divide-rule border-y border-rule">
          {spaces.map((s) => (
            <SpaceRow
              key={s.id}
              space={{
                id: s.id,
                slug: s.slug,
                name: s.name,
                description: s.description,
                position: s.position,
                archived: s.archivedAt !== null,
                members: s.members,
                entries: s.entries,
              }}
            />
          ))}
        </ol>
      )}
    </ConsoleSection>
  );
}
