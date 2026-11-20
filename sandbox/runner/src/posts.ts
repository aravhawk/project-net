import { chatComplete, type ChatMessage, type CompleteOptions } from "./complete";
import type { Facts } from "./facts";
import { postsSystemPrompt, postsUserPrompt, retryPrompt } from "./launch-kit-prompts";

export type Posts = { pn: string; x: string; linkedin: string };

export const X_MAX = 270;
export const LINKEDIN_MIN = 600;
export const LINKEDIN_MAX = 1200;

const EMOJI = /\p{Extended_Pictographic}/u;
const SENTENCE_END = /[.?](?=\s|$)/g;

/** Takes the first JSON object in a model answer, which may sit inside a code fence or after a sentence. */
function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

function styleViolations(name: string, text: string): string[] {
  const found: string[] = [];
  if (EMOJI.test(text)) found.push(`${name} has an emoji.`);
  if (text.includes("!")) found.push(`${name} has an exclamation mark.`);
  if (/[\u2013\u2014]/.test(text)) found.push(`${name} has an em or en dash. Use a comma or a full stop.`);
  if (/(^|\s)#\w/.test(text)) found.push(`${name} has a hashtag.`);
  return found;
}

/** Checks the answer of the posts call against every rule. `violations` is empty when `posts` is set. */
export function validatePosts(text: string, repoUrl: string): { posts?: Posts; violations: string[] } {
  const value = extractJson(text) as Record<string, unknown> | null;
  if (!value || typeof value.pn !== "string" || typeof value.x !== "string" || typeof value.linkedin !== "string") {
    return { violations: ['Answer with only a JSON object shaped as {"pn": string, "x": string, "linkedin": string}.'] };
  }
  const pn = value.pn.trim();
  const x = value.x.trim();
  const linkedin = value.linkedin.trim();
  const violations: string[] = [];
  const sentences = (pn.match(SENTENCE_END) ?? []).length;
  if (sentences < 2 || sentences > 4) violations.push(`pn has ${sentences} sentences and needs 2 to 4.`);
  if (x.length > X_MAX) violations.push(`x is ${x.length} characters and can be at most ${X_MAX}.`);
  if (!x.endsWith(repoUrl)) violations.push(`x must end with ${repoUrl}.`);
  if (linkedin.length < LINKEDIN_MIN || linkedin.length > LINKEDIN_MAX) violations.push(`linkedin is ${linkedin.length} characters and needs ${LINKEDIN_MIN} to ${LINKEDIN_MAX}.`);
  for (const [name, post] of [["pn", pn], ["x", x], ["linkedin", linkedin]] as const) violations.push(...styleViolations(name, post));
  return violations.length ? { violations } : { posts: { pn, x, linkedin }, violations };
}

export type PostsInput = {
  facts: Facts;
  readme: string;
  repo: string;
  repoUrl: string;
};

/**
 * One plain completion, and one retry that sends the violations back, both inside the run's remaining time (a call that
 * would start after it throws a `cap` failure). A failure of the model call itself throws (a 402
 * must reach the run); a second answer that still breaks the rules answers null, so the posts are skipped.
 */
export async function writePosts(o: PostsInput & Pick<CompleteOptions, "proxyUrl" | "token" | "fetch" | "sleep" | "remainingMs">): Promise<{ posts: Posts | null; violations: string[] }> {
  const messages: ChatMessage[] = [
    { role: "system", content: postsSystemPrompt() },
    { role: "user", content: postsUserPrompt(o) },
  ];
  let violations: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const answer = await chatComplete({ proxyUrl: o.proxyUrl, token: o.token, role: "write", messages, remainingMs: o.remainingMs, fetch: o.fetch, sleep: o.sleep });
    const result = validatePosts(answer, o.repoUrl);
    if (result.posts) return { posts: result.posts, violations: [] };
    violations = result.violations;
    messages.push({ role: "assistant", content: answer }, { role: "user", content: retryPrompt(violations) });
  }
  return { posts: null, violations };
}
