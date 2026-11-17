"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { claimGoogleJoinSession, getIdentity, getIdentityMetadata, getIdentityProof } from "@/lib/auth/identity";
import { getViewer, requireMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { runForm, text, type FormState } from "@/lib/form-state";
import { checkHandleAvailable, HANDLE_MESSAGES } from "@/lib/identity/handles";
import { registerMember } from "@/lib/identity/register";
import { normalizeHandle } from "@/lib/identity/screening";
import { findReservedInvite } from "@/lib/invites/service";
import { allowAttempt } from "@/lib/invites/throttle";
import { UserError } from "@/lib/errors";
import { joinSpace } from "@/lib/spaces/service";

export type HandleCheck = { state: "ok" | "taken" | "invalid" | "own" | "limited" | "signed_out"; message?: string };

/** Live availability for the handle field (onboarding and settings). Needs a signed-in identity. */
export async function checkHandleAction(raw: string): Promise<HandleCheck> {
  const identity = await getIdentity();
  if (!identity) return { state: "signed_out" };
  const db = await getDb();
  if (!(await allowAttempt(db, "handle-check", identity.id, { max: 150, windowSec: 600 }))) {
    return { state: "limited", message: "Slow down for a moment, then try again." };
  }
  const viewer = await getViewer();
  const handle = normalizeHandle(String(raw ?? ""));
  if (viewer && viewer.handle === handle) return { state: "own", message: "This is your current handle." };
  const result = await checkHandleAvailable(db, handle, viewer?.id);
  if (result.ok) return { state: "ok", message: `@${handle} is available.` };
  return { state: result.reason === "format" ? "invalid" : "taken", message: HANDLE_MESSAGES[result.reason] };
}

const FIELDS: Record<string, string> = {
  invalid_name: "legalName",
  handle_unavailable: "handle",
  coc_required: "coc",
  terms_required: "terms",
  age_required: "age",
  too_long: "bio",
  screened: "bio",
};

/** Onboarding step 1: create the member (pending verification) from the reserved invitation. */
export async function registerAction(_prev: FormState, form: FormData): Promise<FormState> {
  const identity = await getIdentity();
  if (!identity) redirect("/sign-in");
  if (await getViewer()) redirect("/onboarding");

  const result = await runForm(async () => {
    const { email, proven } = await getIdentityProof(identity);
    if (email && !proven) throw new UserError("Confirm this email address with Google first.", "email_unproven");
    if (!email) throw new UserError("We couldn’t confirm the email address on this account. Sign out and sign in again.", "no_email");
    const meta = await getIdentityMetadata(identity);
    const claim = await claimGoogleJoinSession(identity, meta);
    if (claim === "reauthenticate") {
      throw new UserError("To keep this account safe, we signed it out everywhere. Sign in again with Google, then finish joining.", "reauthenticate");
    }
    if (claim === "unexpected_credentials") {
      throw new UserError("This account can’t be set up this way. Write to us and we’ll sort it out.", "unexpected_credentials");
    }
    const db = await getDb();
    const code = typeof meta.inviteCode === "string" ? meta.inviteCode : null;
    const invite = (code ? await findReservedInvite(db, { email, code }) : null) ?? (await findReservedInvite(db, { email }));
    if (!invite) throw new UserError("No invitation is linked to this account.", "invite_invalid");
    await registerMember(db, {
      identityId: identity.id,
      email,
      inviteId: invite.id,
      legalName: text(form, "legalName"),
      handle: text(form, "handle"),
      bio: text(form, "bio"),
      acceptCoc: form.get("coc") === "on",
      acceptTerms: form.get("terms") === "on",
      confirmAge: form.get("age") === "on",
      digestOptIn: form.get("digest") === "on",
    });
  }, FIELDS);

  if (!result?.ok) return result;
  revalidatePath("/onboarding");
  redirect("/onboarding");
}

const spaceIds = z.array(z.uuid()).max(24);

/** Onboarding step 3: join chosen spaces and finish. Needs an active account; verification is optional. */
export async function completeOnboardingAction(rawSpaceIds: string[]): Promise<FormState> {
  const viewer = await requireMember();
  const result = await runForm(async () => {
    if (viewer.status !== "active") throw new UserError("This account can’t finish setting up right now.", "not_active");
    const ids = spaceIds.parse([...new Set(rawSpaceIds)]);
    const db = await getDb();
    for (const id of ids) {
      try {
        await joinSpace(db, viewer.id, id);
      } catch (err) {
        // A space archived while the page was open is skipped; everything else is a real failure.
        if (!(err instanceof UserError)) throw err;
      }
    }
    const done = await db
      .update(users)
      .set({ onboardedAt: new Date() })
      .where(and(eq(users.id, viewer.id), isNull(users.onboardedAt)))
      .returning({ id: users.id });
    if (done.length > 0) await audit(db, viewer.id, "user.onboarded", { type: "user", id: viewer.id }, { spaces: ids.length });
  });
  if (!result?.ok) return result;
  revalidatePath("/", "layout");
  redirect("/welcome");
}
