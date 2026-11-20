import type { Draft } from "./entry-form";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What autosave keeps on the device: the form, and the finished build it was filled in from, so closing and reopening keeps the two together. */
export function serializeDraft(draft: Draft, runId: string | undefined, savedAt: number): string {
  return JSON.stringify({ draft, ...(runId ? { runId } : {}), savedAt });
}

/** Reads what `serializeDraft` wrote. A saved build id that is not an id is dropped; the server checks the run again either way. */
export function parseSavedDraft(raw: string): { draft?: Partial<Draft>; runId?: string } {
  const parsed = JSON.parse(raw) as { draft?: Partial<Draft>; runId?: unknown };
  return { draft: parsed.draft, runId: typeof parsed.runId === "string" && UUID.test(parsed.runId) ? parsed.runId : undefined };
}
