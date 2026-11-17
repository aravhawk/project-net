import type { Config } from "@netlify/functions";
import { createSandbox } from "../../lib/pr-review/daytona";
import { githubClient } from "../../lib/pr-review/github";
import { reviewPullRequest } from "../../lib/pr-review/review";
import { reviewTarget, validSignature } from "../../lib/pr-review/webhook";

/**
 * GitHub webhook for pull request pushes. A background function: GitHub gets its 202 at once and the review, which
 * runs in a Daytona sandbox, can take up to 15 minutes. Point a repository webhook (content type application/json,
 * event "Pull requests") at /.netlify/functions/pr-review. See docs/deployment.md for the variables, which need the
 * Functions scope. Errors are logged and never thrown, because Netlify would retry a failed background function.
 */
const handlePullRequestEvent = async (req: Request) => {
  const { PR_REVIEW_WEBHOOK_SECRET, PR_REVIEW_GITHUB_TOKEN, MORPH_API_KEY, DAYTONA_API_KEY } = process.env;
  if (!PR_REVIEW_WEBHOOK_SECRET || !PR_REVIEW_GITHUB_TOKEN || !MORPH_API_KEY || !DAYTONA_API_KEY) {
    return console.error("[pr-review] skipped: PR_REVIEW_WEBHOOK_SECRET, PR_REVIEW_GITHUB_TOKEN, MORPH_API_KEY and DAYTONA_API_KEY must all be set for functions.");
  }

  const body = await req.text();
  if (!validSignature(PR_REVIEW_WEBHOOK_SECRET, body, req.headers.get("x-hub-signature-256"))) return console.error("[pr-review] rejected: bad signature");

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return console.error("[pr-review] rejected: body is not JSON");
  }
  const target = reviewTarget(req.headers.get("x-github-event"), payload);
  if (!target) return;

  const label = `${target.repository}#${target.number} ${target.headSha.slice(0, 7)}`;
  const started = Date.now();
  try {
    await reviewPullRequest({
      ...target,
      github: githubClient(PR_REVIEW_GITHUB_TOKEN, target.repository),
      createSandbox: () => createSandbox(DAYTONA_API_KEY),
      morphApiKey: MORPH_API_KEY,
      log: (message) => console.info(`[pr-review] ${label}: ${message}`),
    });
    console.info(`[pr-review] ${label} finished in ${Date.now() - started} ms`);
  } catch (err) {
    console.error(`[pr-review] ${label} failed after ${Date.now() - started} ms:`, err instanceof Error ? err.message : err);
  }
};

export default handlePullRequestEvent;

export const config: Config = { background: true };
