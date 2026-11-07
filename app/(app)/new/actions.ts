"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult } from "@/lib/errors";
import { createEntry } from "@/lib/entries/service";
import { toFormResult } from "@/lib/entries/action-result";
import { renderMarkdown } from "@/lib/markdown";

export async function createEntryAction(input: unknown) {
  const viewer = await requireActiveMember();
  return toFormResult(async () => {
    const res = await createEntry(await getDb(), viewer, input);
    revalidatePath("/home");
    return res;
  });
}

const previewInput = z.string().max(20_000);

/** Server-rendered preview so the composer shows exactly what readers will see. */
export async function previewMarkdownAction(markdown: string) {
  await requireActiveMember();
  const md = previewInput.safeParse(markdown);
  if (!md.success) return { ok: false as const, error: "Text is too long. The limit is 20,000 characters." };
  return toResult(async () => (await renderMarkdown(md.data)).html);
}
