import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

const ACTIONS = ["opened", "synchronize", "reopened", "ready_for_review"];

const pullRequestEvent = z.object({
  action: z.string(),
  number: z.number().int(),
  repository: z.object({ full_name: z.string() }),
  pull_request: z.object({
    draft: z.boolean(),
    head: z.object({ sha: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  }),
});

export function validSignature(secret: string, body: string, header: string | null): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The pull request to review, or null for events that should not start a review: other events, drafts and forks. */
export function reviewTarget(event: string | null, payload: unknown): { repository: string; number: number; headSha: string } | null {
  if (event !== "pull_request") return null;
  const parsed = pullRequestEvent.safeParse(payload);
  if (!parsed.success || !ACTIONS.includes(parsed.data.action)) return null;
  const { repository, number, pull_request: pull } = parsed.data;
  if (pull.draft || pull.head.repo?.full_name !== repository.full_name) return null;
  return { repository: repository.full_name, number, headSha: pull.head.sha };
}
