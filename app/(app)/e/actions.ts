"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActiveMember } from "@/lib/auth/viewer";
import { getDb } from "@/lib/db";
import { toResult } from "@/lib/errors";
import { rateLimit } from "@/lib/rate-limit";
import { acceptAnswer, addCollaborator, deleteEntry, removeCollaborator, updateEntry } from "@/lib/entries/service";
import { setWatch } from "@/lib/entries/watch";
import { toFormResult } from "@/lib/entries/action-result";
import { createComment, deleteComment, editComment } from "@/lib/comments/service";

const id = z.uuid();

export async function updateEntryAction(entryId: string, input: unknown) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  return toFormResult(async () => {
    const db = await getDb();
    await rateLimit(db, "edit", viewer.id);
    const res = await updateEntry(db, viewer, eid, input);
    revalidatePath(`/e/${eid}`);
    revalidatePath("/home");
    return res;
  });
}

export async function deleteEntryAction(entryId: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  return toResult(async () => {
    await deleteEntry(await getDb(), viewer, eid);
    revalidatePath(`/e/${eid}`);
    revalidatePath("/home");
  });
}

export async function watchProjectAction(projectId: string, on: boolean) {
  const viewer = await requireActiveMember();
  const pid = id.parse(projectId);
  return toResult(async () => {
    await setWatch(await getDb(), viewer.id, pid, z.boolean().parse(on));
    revalidatePath(`/e/${pid}`);
  });
}

export async function addCollaboratorAction(projectId: string, handle: string) {
  const viewer = await requireActiveMember();
  const pid = id.parse(projectId);
  return toResult(async () => {
    await addCollaborator(await getDb(), viewer, pid, z.string().max(64).parse(handle));
    revalidatePath(`/e/${pid}`);
  });
}

export async function removeCollaboratorAction(projectId: string, userId: string) {
  const viewer = await requireActiveMember();
  const pid = id.parse(projectId);
  const uid = id.parse(userId);
  return toResult(async () => {
    await removeCollaborator(await getDb(), viewer, pid, uid);
    revalidatePath(`/e/${pid}`);
  });
}

export async function acceptAnswerAction(entryId: string, commentId: string | null) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  const cid = commentId === null ? null : id.parse(commentId);
  return toResult(async () => {
    await acceptAnswer(await getDb(), viewer, eid, cid);
    revalidatePath(`/e/${eid}`);
  });
}

export async function createCommentAction(entryId: string, parentId: string | null, body: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  const pid = parentId === null ? null : id.parse(parentId);
  return toFormResult(async () => {
    const res = await createComment(await getDb(), viewer, { entryId: eid, parentId: pid, body });
    revalidatePath(`/e/${eid}`);
    return res;
  });
}

export async function editCommentAction(entryId: string, commentId: string, body: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  const cid = id.parse(commentId);
  return toFormResult(async () => {
    const res = await editComment(await getDb(), viewer, cid, body);
    revalidatePath(`/e/${eid}`);
    return res;
  });
}

export async function deleteCommentAction(entryId: string, commentId: string) {
  const viewer = await requireActiveMember();
  const eid = id.parse(entryId);
  const cid = id.parse(commentId);
  return toResult(async () => {
    await deleteComment(await getDb(), viewer, cid);
    revalidatePath(`/e/${eid}`);
  });
}
