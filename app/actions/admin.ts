"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireAdministrator } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { ASSIGNABLE_ROLES, grantSlots, lookupForGrant, setMemberRole } from "@/lib/admin/members";
import { createSpace, setSpaceArchived, updateSpace } from "@/lib/admin/spaces";

const id = z.uuid();
const spaceInput = z.object({
  name: z.string().max(200),
  description: z.string().max(2000).optional(),
  position: z.number().int().min(0).max(9999).optional(),
});

function refreshSpaces() {
  revalidatePath("/admin/spaces");
  revalidatePath("/spaces");
  revalidatePath("/s/[slug]", "page");
}

export async function setRoleAction(memberId: string, role: string) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () => setMemberRole(await getDb(), viewer.id, id.parse(memberId), z.enum(ASSIGNABLE_ROLES).parse(role)));
  if (res.ok) revalidatePath("/admin", "layout");
  return res;
}

/** Resolve a handle to its current slot state for the grant form. */
export async function lookupMemberAction(handle: string) {
  await requireAdministrator();
  return toResult(async () => {
    const found = await lookupForGrant(await getDb(), z.string().max(60).parse(handle));
    if (!found) return null;
    return {
      id: found.user.id,
      handle: found.user.handle,
      legalName: found.user.legalName,
      verified: found.verified,
      status: found.user.status,
      unlimited: found.slots.unlimited,
      // Administrators are uncapped (Infinity server side); send plain zeros so the client never formats Infinity.
      available: found.slots.unlimited ? 0 : found.slots.available,
      cap: found.slots.unlimited ? 0 : found.slots.cap,
    };
  });
}

export async function grantSlotsAction(memberId: string, delta: number, reason: string) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () =>
    grantSlots(await getDb(), viewer.id, id.parse(memberId), z.number().int().parse(delta), z.string().max(600).parse(reason)),
  );
  if (res.ok) revalidatePath("/admin", "layout");
  return res;
}

export async function createSpaceAction(input: z.input<typeof spaceInput>) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () => {
    const space = await createSpace(await getDb(), viewer.id, spaceInput.parse(input));
    return { id: space.id, slug: space.slug };
  });
  if (res.ok) refreshSpaces();
  return res;
}

export async function updateSpaceAction(spaceId: string, input: z.input<typeof spaceInput>) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () => {
    await updateSpace(await getDb(), viewer.id, id.parse(spaceId), spaceInput.parse(input));
  });
  if (res.ok) refreshSpaces();
  return res;
}

export async function setSpaceArchivedAction(spaceId: string, archived: boolean) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () => {
    await setSpaceArchived(await getDb(), viewer.id, id.parse(spaceId), z.boolean().parse(archived));
  });
  if (res.ok) refreshSpaces();
  return res;
}
