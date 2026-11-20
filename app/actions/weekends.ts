"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActiveMember, requireAdministrator } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult, UserError } from "@/lib/errors";
import { createRoom, createWeekend, deleteWeekend, joinWeekend, leaveWeekend, submitEntry, withdrawEntry } from "@/lib/agents/weekends";
import { agentsMode } from "@/lib/agents/env";

const id = z.uuid();
const paths = () => revalidatePath("/build/weekends");

function available() {
  if (agentsMode() === "off") throw new UserError("Build Weekends are not available yet.", "unavailable");
}

/** Joins the current weekend alone, or in a room that has a free place. */
export async function joinWeekendAction(input: { weekendId: string; roomId?: string | null }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    available();
    const weekendId = id.safeParse(input.weekendId);
    const roomId = input.roomId ? id.safeParse(input.roomId) : null;
    if (!weekendId.success || (roomId && !roomId.success)) throw new UserError("That weekend was not found.", "not_found");
    await joinWeekend(await getDb(), viewer.id, weekendId.data, roomId?.success ? roomId.data : null);
    paths();
  });
}

export async function startRoomAction(input: { weekendId: string; name: string }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    available();
    const weekendId = id.safeParse(input.weekendId);
    if (!weekendId.success) throw new UserError("That weekend was not found.", "not_found");
    await createRoom(await getDb(), viewer.id, weekendId.data, String(input.name ?? ""));
    paths();
  });
}

export async function leaveWeekendAction(weekendId: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const parsed = id.safeParse(weekendId);
    if (!parsed.success) throw new UserError("That weekend was not found.", "not_found");
    await leaveWeekend(await getDb(), viewer.id, parsed.data);
    paths();
  });
}

export async function submitEntryAction(input: { weekendId: string; entryId: string }) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const weekendId = id.safeParse(input.weekendId);
    const entryId = id.safeParse(input.entryId);
    if (!weekendId.success || !entryId.success) throw new UserError("Choose one of your own published projects.", "invalid");
    await submitEntry(await getDb(), viewer.id, weekendId.data, entryId.data);
    paths();
  });
}

export async function withdrawEntryAction(weekendId: string) {
  const viewer = await requireActiveMember();
  return toResult(async () => {
    const parsed = id.safeParse(weekendId);
    if (!parsed.success) throw new UserError("That weekend was not found.", "not_found");
    await withdrawEntry(await getDb(), viewer.id, parsed.data);
    paths();
  });
}

/** Administrators schedule a weekend. The times arrive as ISO strings the form built from the administrator's own clock. */
export async function createWeekendAction(input: { theme: string; brief: string; startsAt: string; endsAt: string; votingEndsAt: string }) {
  const admin = await requireAdministrator();
  return toResult(async () => {
    await createWeekend(await getDb(), admin.id, {
      theme: String(input.theme ?? ""),
      brief: String(input.brief ?? ""),
      startsAt: new Date(String(input.startsAt)),
      endsAt: new Date(String(input.endsAt)),
      votingEndsAt: new Date(String(input.votingEndsAt)),
    });
    paths();
    revalidatePath("/admin/weekends");
  });
}

export async function deleteWeekendAction(weekendId: string) {
  const admin = await requireAdministrator();
  return toResult(async () => {
    const parsed = id.safeParse(weekendId);
    if (!parsed.success) throw new UserError("That weekend was not found.", "not_found");
    await deleteWeekend(await getDb(), admin.id, parsed.data);
    paths();
    revalidatePath("/admin/weekends");
  });
}
