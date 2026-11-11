"use server";

import { revalidatePath } from "next/cache";
import { requireActiveMember } from "@/lib/auth/viewer";
import { rateLimit } from "@/lib/rate-limit";
import { getDb } from "@/lib/db";
import { runForm, text, type FormState } from "@/lib/form-state";
import { changeHandle, changeName, setDigestPref, updateProfile } from "@/lib/identity/profile";
import { UserError } from "@/lib/errors";
import type { LinkInput } from "@/lib/identity/validate";

function parseLinks(raw: string): LinkInput[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error("not an array");
    return parsed.slice(0, 12).map((l) => {
      const o = (l ?? {}) as Record<string, unknown>;
      return { label: typeof o.label === "string" ? o.label : "", url: typeof o.url === "string" ? o.url : "" };
    });
  } catch {
    throw new UserError("Those links couldn’t be read. Reload the page and try again.", "invalid_link");
  }
}

export async function updateProfileAction(_prev: FormState, form: FormData): Promise<FormState> {
  const viewer = await requireActiveMember();
  const result = await runForm(
    async () => {
      const db = await getDb();
      await rateLimit(db, "profile", viewer.id);
      await updateProfile(db, viewer.id, {
        bio: text(form, "bio"),
        location: text(form, "location"),
        pronouns: text(form, "pronouns"),
        links: parseLinks(text(form, "links")),
        currentProjectId: text(form, "currentProjectId") || null,
        avatarUploadId: text(form, "avatarUploadId") || null,
      });
    },
    { too_long: "bio", screened: "bio", invalid_link: "links", too_many: "links", invalid_project: "currentProjectId", invalid_avatar: "avatar" },
  );
  if (result?.ok) {
    revalidatePath("/settings");
    revalidatePath(`/u/${viewer.handle}`);
    revalidatePath("/", "layout");
    return { ok: true, message: "Profile saved." };
  }
  return result;
}

export async function changeHandleAction(_prev: FormState, form: FormData): Promise<FormState> {
  const viewer = await requireActiveMember();
  const result = await runForm(async () => changeHandle(await getDb(), viewer.id, text(form, "handle")), {
    handle_unavailable: "handle",
    cooldown: "handle",
  });
  if (result?.ok) {
    revalidatePath("/", "layout");
    return { ok: true, message: `Your handle is now @${result.data!.handle}.` };
  }
  return result;
}

export async function changeNameAction(_prev: FormState, form: FormData): Promise<FormState> {
  const viewer = await requireActiveMember();
  const result = await runForm(async () => changeName(await getDb(), viewer.id, text(form, "legalName")), {
    invalid_name: "legalName",
    cooldown: "legalName",
  });
  if (result?.ok) {
    revalidatePath("/", "layout");
    return {
      ok: true,
      message:
        result.data!.nameStatus === "auto_ok"
          ? "Your name is updated and matches a connected account."
          : "Your name is updated and waiting for a short review by a moderator.",
    };
  }
  return result;
}

export async function setDigestAction(_prev: FormState, form: FormData): Promise<FormState> {
  const viewer = await requireActiveMember();
  const result = await runForm(async () => setDigestPref(await getDb(), viewer.id, text(form, "digest")));
  if (result?.ok) {
    revalidatePath("/settings/preferences");
    return { ok: true, message: "Saved." };
  }
  return result;
}
