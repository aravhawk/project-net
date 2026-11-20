import type { EntryKind } from "@/components/entry/kind-mark";

/**
 * Where a composer keeps its unsent draft on the device. Drafts are per member and per kind (per project for updates), and a
 * project made from a finished build has its own, so publishing a build never replaces the project draft someone is writing,
 * and reopening the build's link brings back the edits made to it.
 */
export const draftKey = (viewerId: string, kind: EntryKind, parentId: string, fromRunId?: string) =>
  `pn:draft:v2:${viewerId}:${kind}${kind === "update" && parentId ? `:${parentId}` : ""}${kind === "project" && fromRunId ? `:run:${fromRunId}` : ""}`;
