import "server-only";
import { getModerationProvider, type ModerationProvider } from "./provider";
import { classifyText, type TextVerdict } from "./thresholds";

/**
 * Optional text moderation for titles, bodies and bios. Never throws: if the provider is down the text is
 * sent to review rather than blocked, since false blocks of real work are worse than a slower queue.
 * "block" is reserved for unmistakably severe content (minors, credible threats).
 */
export async function moderateText(text: string, provider: ModerationProvider = getModerationProvider()): Promise<TextVerdict> {
  if (!provider.moderateText || text.trim().length === 0) return { action: "allow", reasons: [] };
  try {
    return classifyText(await provider.moderateText(text.slice(0, 20_000)));
  } catch {
    return { action: "review", reasons: [] };
  }
}
