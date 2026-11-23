/**
 * What the app hands the runner inside a sandbox (written to the tenant's run.json by lib/agents/scheduler.ts). Import-free
 * so the runner package can share it. The run token itself is not here: it is the PN_RUN_TOKEN environment variable.
 */
export type RunnerConfig = {
  runId: string;
  agent: "ship_it" | "remix" | "launch_kit";
  /** "build" starts a new app; "edit" changes the app a finished run made, from its stored source. */
  mode: "build" | "edit";
  prompt: string;
  /** The model gateway: the LLM proxy Worker's origin. Model calls go to `<proxyUrl>/v1/chat/completions`, events to `<proxyUrl>/events`. */
  proxyUrl: string;
  /** The member-apps Worker's origin, the deploy address. */
  appsUrl: string;
  /** Where the finished app is served for people (https://<slug>.<domain>/ or <workers.dev>/<slug>/), with a trailing slash. */
  appUrl: string;
  slug: string;
  /** The version id to upload this run's files under, unique per run (lowercase letters, digits and hyphens). */
  version: string;
  /** Bearer token for uploads to `slug` on the member-apps Worker (`artifact` scope for Launch Kit, `deploy` otherwise). */
  deployToken: string;
  /** The slug and bearer token to download saved source (`source` scope for a remix, `deploy` for an edit). */
  source: { token: string; slug: string } | null;
  /** A URL the member's browser can load for the dev server port while the build runs, or null when there is none. */
  previewUrl: string | null;
  /**
   * Launch Kit only: the repository to read and what to make from it. `token` is a GitHub App installation token that can
   * only read this one repository's contents, minted after GitHub confirmed the repository is still public; the sandbox
   * never gets a token that can write. The runner asks GitHub again, with that token, right before each git command that
   * uses it, and stops the run when the repository is no longer public or shared. Only the runner holds the token, never the
   * worker that runs project code. Results leave as `artifact` events, and the app opens the pull request itself.
   */
  launchKit: {
    repo: string;
    /** GitHub's id of the repository, so a repository deleted and recreated under the same name is not mistaken for it. */
    repoId: number;
    branch: string;
    cloneUrl: string;
    token: string;
    outputs: { readme: boolean; gif: boolean; cover: boolean; posts: boolean };
  } | null;
  caps: { steps: number; minutes: number };
  /**
   * The unprivileged user that runs project code and the model's commands, set when the run has a tenant of its own in a
   * shared sandbox. The runner itself keeps the credentials; null runs member commands as the runner (development, tests).
   */
  worker: { user: string } | null;
  /** The tenant's own port range, for the dev server and the screenshot server. */
  ports: { start: number; end: number };
};
