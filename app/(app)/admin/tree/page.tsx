import type { Metadata } from "next";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/ssr";
import { requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { getInviteTree } from "@/lib/admin/tree";
import { plural } from "@/lib/format";
import { ConsoleSection } from "@/components/admin/section";
import { InviteTree } from "@/components/admin/invite-tree";
import { EmptyState } from "@/components/shell/page";

export const metadata: Metadata = { title: "Invite tree" };

export default async function TreePage() {
  await requireAdministrator();
  const { roots, total } = await getInviteTree(await getDb());

  return (
    <ConsoleSection
      title="Invite tree"
      description={`Who invited whom, starting from the administrators. ${plural(total, "member")} in all. When someone is banned for abuse, this is where you see who vouched for them.`}
    >
      {roots.length === 0 ? (
        <EmptyState icon={<TreeStructureIcon />} title="No members yet" body="The tree grows from the administrators as invites are accepted." />
      ) : (
        <InviteTree roots={roots} />
      )}
    </ConsoleSection>
  );
}
