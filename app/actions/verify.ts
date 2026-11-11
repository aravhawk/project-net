"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { devAuthEnabled } from "@/lib/env";
import { UserError } from "@/lib/errors";
import { runForm, text, type FormState } from "@/lib/form-state";
import { createDomainClaim, deleteDomainClaim, recordDevVerification, runDomainCheck } from "@/lib/identity/verify";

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

export type DomainCheckState = FormState<{ activated: boolean; nameStatus: string }>;

export async function checkDomainClaimAction(claimId: string): Promise<DomainCheckState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    const recorded = await runDomainCheck(await getDb(), viewer.id, id.parse(claimId));
    return { activated: recorded.activated, nameStatus: recorded.nameStatus };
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

/** Development auth only. Never reachable with Clerk configured or on a Vercel production deployment. */
export async function devSkipVerificationAction(): Promise<FormState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    if (!devAuthEnabled) throw new UserError("Not available.", "not_allowed");
    await recordDevVerification(await getDb(), viewer.id);
  });
  if (result?.ok) refresh();
  return result;
}
