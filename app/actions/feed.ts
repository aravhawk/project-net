"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult, UserError } from "@/lib/errors";
import { feedScopeSchema, feedViewer, loadFeedPage } from "@/lib/feed/scope";

const input = z.object({ scope: feedScopeSchema, cursor: z.string().min(1).max(400) });

/** "Load more": the next page of cards for a feed the first page already rendered. */
export async function loadMoreAction(scope: unknown, cursor: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const parsed = input.safeParse({ scope, cursor });
    if (!parsed.success) throw new UserError("That page couldn’t be loaded.", "invalid");
    return loadFeedPage(await getDb(), feedViewer(viewer), parsed.data.scope, parsed.data.cursor);
  });
}
