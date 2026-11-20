import type { RunView } from "./run-view";

/**
 * The view the run page frames. The sandbox's preview address stops answering when the run ends, so a finished run frames
 * the permanent address it was deployed to, both as `done` arrives and when the page is opened later. Until the run has a
 * preview of its own, a change frames the app it starts from.
 */
export function withPreviewUrl(view: RunView, parentLiveUrl: string | null): RunView {
  const url = view.terminal === "done" && view.result?.liveUrl ? view.result.liveUrl : view.preview.url || parentLiveUrl;
  return url === view.preview.url ? view : { ...view, preview: { ...view.preview, url } };
}
