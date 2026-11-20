import { describe, expect, it } from "vitest";
import type { AgentEvent } from "./events";
import { withPreviewUrl } from "./preview-url";
import { applyEvent, EMPTY_RUN_VIEW } from "./run-view";

const SANDBOX = "https://3000-abc.e2b.app/";
const LIVE = "https://study-timer-abc123.pnapps.example/";
const fold = (events: AgentEvent[]) => events.reduce((v, e) => applyEvent(v, e), EMPTY_RUN_VIEW);

describe("withPreviewUrl", () => {
  it("frames the sandbox while the run is building", () => {
    const view = fold([{ kind: "preview", url: SANDBOX }]);
    expect(withPreviewUrl(view, null).preview.url).toBe(SANDBOX);
  });

  it("switches to the permanent address once done arrives after the sandbox preview", () => {
    const view = fold([{ kind: "preview", url: SANDBOX }, { kind: "done", liveUrl: LIVE, summary: "Built it." }]);
    expect(view.preview.url).toBe(SANDBOX);
    expect(withPreviewUrl(view, null).preview.url).toBe(LIVE);
  });

  it("falls back to the app a change starts from until the run has its own preview", () => {
    expect(withPreviewUrl(EMPTY_RUN_VIEW, "https://old.pnapps.example/").preview.url).toBe("https://old.pnapps.example/");
    const own = fold([{ kind: "preview", url: SANDBOX, reload: true }]);
    expect(withPreviewUrl(own, "https://old.pnapps.example/").preview.url).toBe(SANDBOX);
  });

  it("leaves a view with no preview and no parent alone", () => {
    expect(withPreviewUrl(EMPTY_RUN_VIEW, null)).toBe(EMPTY_RUN_VIEW);
  });

  it("drops the sandbox address once the run failed, with or without a parent app to show instead", () => {
    const failed = fold([{ kind: "preview", url: SANDBOX }, { kind: "error", message: "It stopped.", retryable: true }]);
    expect(withPreviewUrl(failed, null).preview.url).toBeNull();
    expect(withPreviewUrl(failed, "https://old.pnapps.example/").preview.url).toBe("https://old.pnapps.example/");
  });

  it("drops it for a run the database says is failed or cancelled even though no event said so", () => {
    const view = fold([{ kind: "preview", url: SANDBOX }]);
    for (const status of ["failed", "cancelled", "done"]) expect(withPreviewUrl(view, null, status).preview.url).toBeNull();
    expect(withPreviewUrl(view, null, "running").preview.url).toBe(SANDBOX);
    expect(withPreviewUrl(view, null, "needs_input").preview.url).toBe(SANDBOX);
  });

  it("keeps showing nothing of its own for a done run without an address", () => {
    const view = fold([{ kind: "preview", url: SANDBOX }, { kind: "done" }]);
    expect(withPreviewUrl(view, null).preview.url).toBeNull();
  });
});
