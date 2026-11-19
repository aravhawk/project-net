import type { AgentEvent } from "../../../lib/agents/events";

const MIN_SECRET_LENGTH = 6;
const MASK = "[removed]";

/** Every spelling of a secret that could end up in text: as it is, URL encoded, and as the basic auth blob git sends (padded or not). */
export function secretForms(secret: string): string[] {
  const basic = Buffer.from(`x-access-token:${secret}`).toString("base64");
  return [...new Set([secret, encodeURIComponent(secret), basic, basic.replace(/=+$/, "")])];
}

/** Replaces every form of every secret in a text. Longer forms go first, so a blob that holds a secret is removed whole. */
export function scrubText(text: string, secrets: readonly string[]): string {
  const forms = secrets
    .filter((s) => s.length >= MIN_SECRET_LENGTH)
    .flatMap(secretForms)
    .sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of forms) if (out.includes(form)) out = out.split(form).join(MASK);
  return out;
}

function scrubValue(value: unknown, secrets: readonly string[]): unknown {
  if (typeof value === "string") return scrubText(value, secrets);
  if (Array.isArray(value)) return value.map((v) => scrubValue(v, secrets));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubValue(v, secrets)]));
  return value;
}

/** The same event with every secret removed from every text in it. */
export function scrubEvent(event: AgentEvent, secrets: readonly string[]): AgentEvent {
  return scrubValue(event, secrets) as AgentEvent;
}
