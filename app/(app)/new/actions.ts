"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { createEntry } from "@/lib/entries/service";
import { toFormResult } from "@/lib/entries/action-result";
import { renderMarkdown } from "@/lib/markdown";

export async function createEntryAction(input: unknown) {
  const viewer = await requireActiveMember();
  return toFormResult(async () => {
    const res = await createEntry(await getDb(), viewer, input);
    revalidatePath("/home");
    // A new update shows up in its project's timeline at once.
    const parentId = z.uuid().safeParse((input as { parentId?: unknown } | null)?.parentId);
    if (parentId.success) revalidatePath(`/e/${parentId.data}`);
    return res;
  });
}

const previewInput = z.string().max(20_000);

/** Server-rendered preview so the composer shows exactly what readers will see. */
export async function previewMarkdownAction(markdown: string) {
  const viewer = await requireActiveMember();
  const md = previewInput.safeParse(markdown);
  if (!md.success) return { ok: false as const, error: "Text is too long. The limit is 20,000 characters." };
  return toResult(async () => {
    await rateLimit(await getDb(), "preview", viewer.id);
    return (await renderMarkdown(md.data)).html;
  });
}
