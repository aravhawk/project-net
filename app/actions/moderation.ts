"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { getViewer, requireActiveMember, requireStaff } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { FLAG_REASONS, flagContent, resolveFlags, setContentHidden } from "@/lib/moderation/flags";
import { banMember, liftBan, reviewName, suspendMember, unsuspendMember, warnMember } from "@/lib/moderation/members";
import { resolveAppeal, submitAppeal } from "@/lib/moderation/appeals";
import { reportMember, resolveUserReports } from "@/lib/moderation/reports";
import { UserError } from "@/lib/errors";
import { reviewUpload } from "@/lib/moderation/uploads";
import { deleteAccountNow } from "@/lib/account/deletion";
import { accountPurgeDeps } from "@/lib/account/purge-deps";
import { requireAdministrator } from "@/lib/auth/viewer";

const id = z.uuid();
const target = z.enum(["entry", "comment"]);
const reasonText = z.string().max(600);
const reasonTextLong = z.string().max(2000);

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

/** Administrators only (the service re-checks). Reason is mandatory and the member is told. */
export async function liftBanAction(memberId: string, reason: string) {
  const viewer = await requireStaff();
  const res = await toResult(async () => liftBan(await getDb(), viewer.id, id.parse(memberId), reasonText.parse(reason)));
  if (res.ok) {
    refreshMod();
    revalidatePath("/admin", "layout");
  }
  return res;
}

/**
 * Administrators only (the service re-checks). Erases the account now, with no grace period. Returns which connected accounts
 * were released so the toast can say so.
 */
export async function deleteAccountNowAction(memberId: string) {
  const viewer = await requireAdministrator();
  const res = await toResult(async () => deleteAccountNow(await getDb(), viewer.id, id.parse(memberId), accountPurgeDeps));
  if (res.ok) {
    refreshMod();
    revalidatePath("/admin", "layout");
    revalidatePath("/home");
  }
  return res;
}

/** Any active member can report another member. Nothing happens to the member automatically. */
export async function reportMemberAction(input: { targetId: string; reason: string; detail?: string }) {
  const viewer = await requireActiveMember();
  const parsed = z
    .object({ targetId: id, reason: z.enum(FLAG_REASONS), detail: z.string().max(1000).optional() })
    .safeParse(input);
  if (!parsed.success) return { ok: false as const, error: "Choose a reason.", code: "invalid" };
  const res = await toResult(async () => reportMember(await getDb(), viewer.id, parsed.data));
  if (res.ok) refreshMod();
  return res;
}

const reportResolution = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("dismiss") }),
  z.object({ kind: z.literal("resolve") }),
  z.object({ kind: z.literal("warn"), reason: reasonText }),
  z.object({ kind: z.literal("suspend"), reason: reasonText }),
]);

export async function resolveMemberReportsAction(memberId: string, resolution: z.input<typeof reportResolution>) {
  const viewer = await requireStaff();
  const res = await toResult(async () =>
    resolveUserReports(await getDb(), viewer.id, id.parse(memberId), reportResolution.parse(resolution)),
  );
  if (res.ok) {
    refreshMod();
    revalidatePath("/admin", "layout");
  }
  return res;
}

/**
 * A suspended or banned member appeals. They can't pass requireActiveMember, so this checks the signed-in row
 * directly; the service only accepts a suspended or banned account.
 */
export async function submitAppealAction(body: string) {
  const viewer = await getViewer();
  const res = await toResult(async () => {
    if (!viewer) throw new UserError("Sign in to send an appeal.", "unauthorized");
    return submitAppeal(await getDb(), viewer.id, z.string().max(5000).parse(body));
  });
  if (res.ok) {
    revalidatePath("/suspended");
    refreshMod();
  }
  return res;
}

export async function resolveAppealAction(appealId: string, outcome: "approved" | "rejected", response: string) {
  const viewer = await requireStaff();
  const res = await toResult(async () =>
    resolveAppeal(await getDb(), viewer.id, id.parse(appealId), z.enum(["approved", "rejected"]).parse(outcome), reasonTextLong.parse(response)),
  );
  if (res.ok) {
    refreshMod();
    revalidatePath("/admin", "layout");
  }
  return res;
}
