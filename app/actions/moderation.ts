"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember, requireStaff } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { FLAG_REASONS, flagContent, resolveFlags, setContentHidden } from "@/lib/moderation/flags";
import { banMember, reviewName, suspendMember, unsuspendMember, warnMember } from "@/lib/moderation/members";
import { reviewUpload } from "@/lib/moderation/uploads";

const id = z.uuid();
const target = z.enum(["entry", "comment"]);
const reasonText = z.string().max(600);

function refreshMod() {
  revalidatePath("/mod", "layout");
}

/** Any active member. Rate limited and de-duplicated inside the service. */
export async function flagAction(input: { targetType: "entry" | "comment"; targetId: string; reason: string; detail?: string }) {
  const viewer = await requireActiveMember();
  const parsed = z
    .object({ targetType: target, targetId: id, reason: z.enum(FLAG_REASONS), detail: z.string().max(1000).optional() })
    .safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Choose a reason.", code: "invalid" };
  const res = await toResult(async () => flagContent(await getDb(), viewer.id, parsed.data));
  if (res.ok) {
    refreshMod();
    revalidatePath("/e/[id]", "page");
  }
  return res;
}

export async function resolveFlagsAction(targetType: "entry" | "comment", targetId: string, outcome: "upheld" | "dismissed") {
  const viewer = await requireStaff();
  const res = await toResult(async () =>
    resolveFlags(await getDb(), viewer.id, { targetType: target.parse(targetType), targetId: id.parse(targetId), outcome: z.enum(["upheld", "dismissed"]).parse(outcome) }),
  );
  if (res.ok) {
    refreshMod();
    revalidatePath("/home");
  }
  return res;
}

export async function setHiddenAction(targetType: "entry" | "comment", targetId: string, hidden: boolean) {
  const viewer = await requireStaff();
  const res = await toResult(async () =>
    setContentHidden(await getDb(), viewer.id, { targetType: target.parse(targetType), targetId: id.parse(targetId), hidden: z.boolean().parse(hidden) }),
  );
  if (res.ok) {
    refreshMod();
    revalidatePath("/home");
  }
  return res;
}

export async function reviewUploadAction(uploadId: string, outcome: "approved" | "rejected") {
  const viewer = await requireStaff();
  const res = await toResult(async () => reviewUpload(await getDb(), viewer.id, id.parse(uploadId), z.enum(["approved", "rejected"]).parse(outcome)));
  if (res.ok) refreshMod();
  return res;
}

export async function reviewNameAction(reviewId: string, outcome: "approved" | "rejected") {
  const viewer = await requireStaff();
  const res = await toResult(async () => reviewName(await getDb(), viewer.id, id.parse(reviewId), z.enum(["approved", "rejected"]).parse(outcome)));
  if (res.ok) refreshMod();
  return res;
}

export async function warnMemberAction(memberId: string, reason: string) {
  const viewer = await requireStaff();
  const res = await toResult(async () => warnMember(await getDb(), viewer.id, id.parse(memberId), reasonText.parse(reason)));
  if (res.ok) refreshMod();
  return res;
}

export async function suspendMemberAction(memberId: string, reason: string) {
  const viewer = await requireStaff();
  const res = await toResult(async () => suspendMember(await getDb(), viewer.id, id.parse(memberId), reasonText.parse(reason)));
  if (res.ok) refreshMod();
  return res;
}

export async function unsuspendMemberAction(memberId: string, reason: string) {
  const viewer = await requireStaff();
  const res = await toResult(async () => unsuspendMember(await getDb(), viewer.id, id.parse(memberId), reasonText.parse(reason)));
  if (res.ok) refreshMod();
  return res;
}

export async function banMemberAction(memberId: string, reason: string, penalizeInviter: boolean) {
  const viewer = await requireStaff();
  const res = await toResult(async () =>
    banMember(await getDb(), viewer.id, id.parse(memberId), { reason: reasonText.parse(reason), penalizeInviter: z.boolean().parse(penalizeInviter) }),
  );
  if (res.ok) {
    refreshMod();
    revalidatePath("/admin", "layout");
  }
  return res;
}
