"use server";

import { z } from "zod";
import { getDb } from "@/lib/db";
import { requireActiveMember } from "@/lib/auth/viewer";
import { toResult } from "@/lib/errors";
import { setBookmark, setSignal } from "@/lib/entries/social";

const input = z.object({ entryId: z.uuid(), on: z.boolean() });

export async function signalAction(entryId: string, on: boolean) {
  const viewer = await requireActiveMember();
  const args = input.parse({ entryId, on });
  return toResult(async () => setSignal(await getDb(), viewer.id, args.entryId, args.on));
}

export async function bookmarkAction(entryId: string, on: boolean) {
  const viewer = await requireActiveMember();
  const args = input.parse({ entryId, on });
  return toResult(async () => setBookmark(await getDb(), viewer.id, args.entryId, args.on));
}
