import { describe, expect, it } from "vitest";
import { parseSavedDraft, serializeDraft } from "./draft-storage";
import type { Draft } from "./entry-form";

const draft: Draft = { spaceId: "s", parentId: "", title: "Purple tide table", summary: "A remix.", projectStatus: "building", links: [], tags: [], cover: null, body: "" };
const RUN = "7c0b25a8-1111-4222-8333-444455556666";

describe("composer draft storage", () => {
  it("restores the finished build together with the content, as when a remix composer is closed and reopened", () => {
    const saved = parseSavedDraft(serializeDraft(draft, RUN, 1));
    expect(saved).toEqual({ draft, runId: RUN });
  });

  it("saves no build for a draft that did not come from one", () => {
    expect(parseSavedDraft(serializeDraft(draft, undefined, 1)).runId).toBeUndefined();
  });

  it("reads drafts saved before the build was kept, and drops a build id that is not an id", () => {
    expect(parseSavedDraft(JSON.stringify({ draft, savedAt: 1 }))).toEqual({ draft, runId: undefined });
    expect(parseSavedDraft(JSON.stringify({ draft, runId: "../x", savedAt: 1 })).runId).toBeUndefined();
  });
});
