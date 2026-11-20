import type { RunView } from "./run-view";

/**
 * The view the run page frames. The sandbox's preview address stops answering when the run ends, and a shared sandbox can
 * give the same host and port to the next run, so a run that has ended never keeps it: a finished run frames the permanent
 * address it was deployed to (as `done` arrives and when the page is opened later), and a failed or stopped one frames
 * nothing of its own. Until the run has a preview, a change frames the app it starts from. `status` is the run's status in the
 * database, which can be failed or cancelled without an event saying so.
 */
export function withPreviewUrl(view: RunView, parentLiveUrl: string | null, status?: string): RunView {
  const ended = view.terminal === "done" || view.terminal === "error" || status === "done" || status === "failed" || status === "cancelled";
  const url = ended ? (view.result?.liveUrl ?? parentLiveUrl) : view.preview.url || parentLiveUrl;
  return url === view.preview.url ? view : { ...view, preview: { ...view.preview, url } };
}
