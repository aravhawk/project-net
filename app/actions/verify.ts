"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { devAuthEnabled } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { runForm, text, type FormState } from "@/lib/form-state";
import { createDomainClaim, deleteDomainClaim, recordDevVerification, removeVerification, runDomainCheck } from "@/lib/identity/verify";

const id = z.uuid();

function refresh() {
  revalidatePath("/onboarding");
  revalidatePath("/settings/identity");
  revalidatePath("/", "layout");
}

export async function addDomainClaimAction(_prev: FormState, form: FormData): Promise<FormState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    await createDomainClaim(await getDb(), viewer.id, text(form, "domain"));
  }, { invalid_domain: "domain", already_used: "domain", too_many: "domain" });
  if (result?.ok) {
    refresh();
    return { ok: true, message: "Domain added. Add the record or file shown above, then check it." };
  }
  return result;
}

export type DomainCheckState = FormState<{ nameStatus: string }>;

export async function checkDomainClaimAction(claimId: string): Promise<DomainCheckState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    const recorded = await runDomainCheck(await getDb(), viewer.id, id.parse(claimId));
    return { nameStatus: recorded.nameStatus };
  });
  refresh();
  return result;
}

export async function removeDomainClaimAction(claimId: string): Promise<FormState> {
  const viewer = await requireMember();
  const result = await runForm(async () => deleteDomainClaim(await getDb(), viewer.id, id.parse(claimId)));
  if (result?.ok) refresh();
  return result;
}

/** Disconnect one verified GitHub or ORCID account from the signed-in member. Frees that account to verify anyone again. */
export async function disconnectVerificationAction(verificationId: string): Promise<FormState> {
  const viewer = await requireMember();
  const parsed = id.safeParse(verificationId);
  if (!parsed.success) return { ok: false, error: "That account could not be found." };
  const result = await runForm(async () => {
    await removeVerification(await getDb(), viewer.id, parsed.data);
  });
  if (result?.ok) refresh();
  return result;
}

/** Development auth only. Never reachable with Clerk configured or on a Netlify deploy. */
export async function devSkipVerificationAction(): Promise<FormState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    if (!devAuthEnabled) throw new UserError("Not available.", "not_allowed");
    await recordDevVerification(await getDb(), viewer.id);
  });
  if (result?.ok) refresh();
  return result;
}
