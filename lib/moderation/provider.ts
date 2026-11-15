import "server-only";
import { z } from "zod";
import { deployContext, openaiApiKey } from "@/lib/env";

/**
 * Moderation provider abstraction (SPEC 5.2). OpenAI is the first implementation; Hive, Sightengine or
 * Rekognition can be swapped in by implementing this interface and returning it from getModerationProvider().
 *
 * TODO(launch blocker, SPEC 5.2 step 3): known-abuse hash matching is NOT connected. The seam exists
 * (`HashMatchProvider` in lib/moderation/hash-match.ts, called from `createUpload` before storage and before this
 * provider) but the only implementation is a no-op that never matches. A vendor (Thorn Safer, PhotoDNA or Cloudflare's
 * CSAM Scanning Tool) still has to be contracted and wired in, along with the legal reporting process.
 */
export type ModerationResult = {
  provider: string;
  /** Category scores in 0..1 (OpenAI category names, e.g. "sexual", "sexual/minors", "violence/graphic"). */
  categories: Record<string, number>;
  /** The provider's own overall flag. Treated as at least "held". */
  flagged: boolean;
  /** Set by providers that cannot score at all (not configured): forces the outcome instead of thresholds. */
  override?: "approve" | "hold";
};

export interface ModerationProvider {
  readonly name: string;
  /** `webp` is a downscaled WebP of the upload. Throws on provider failure or timeout (callers fail closed). */
  moderateImage(webp: Buffer): Promise<ModerationResult>;
  moderateText?(text: string): Promise<ModerationResult>;
}

export class ModerationProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModerationProviderError";
  }
}

const responseSchema = z.object({
  results: z
    .array(
      z.object({
        flagged: z.boolean(),
        category_scores: z.record(z.string(), z.number()),
      }),
    )
    .min(1),
});

const ENDPOINT = "https://api.openai.com/v1/moderations";
const MODEL = "omni-moderation-latest";
const TIMEOUT_MS = 15_000;

export function createOpenAIProvider(apiKey: string, fetchImpl: typeof fetch = fetch): ModerationProvider {
  async function call(input: unknown): Promise<ModerationResult> {
    let res: Response;
    try {
      res = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ model: MODEL, input }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new ModerationProviderError(err instanceof Error ? err.message : "request failed");
    }
    if (!res.ok) throw new ModerationProviderError(`OpenAI moderation responded ${res.status}`);
    const parsed = responseSchema.safeParse(await res.json().catch(() => null));
    if (!parsed.success) throw new ModerationProviderError("Unexpected moderation response");
    const [r] = parsed.data.results;
    return { provider: "openai", categories: r.category_scores, flagged: r.flagged };
  }
  return {
    name: "openai",
    moderateImage: (webp) =>
      call([{ type: "image_url", image_url: { url: `data:image/webp;base64,${webp.toString("base64")}` } }]),
    moderateText: (text) => call(text),
  };
}

/** Used when no provider key is configured: never scores, so the outcome is forced by environment. */
export function createUnconfiguredProvider(mode: "approve" | "hold"): ModerationProvider {
  const result = async (): Promise<ModerationResult> => ({
    provider: "none",
    categories: {},
    flagged: false,
    override: mode,
  });
  return { name: "none", moderateImage: result, moderateText: result };
}

/** No OPENAI_API_KEY: development auto-approves; any production deployment holds everything for human review. */
export function isProductionEnv() {
  return process.env.NODE_ENV === "production" || deployContext === "production";
}

let cached: ModerationProvider | undefined;

export function getModerationProvider(): ModerationProvider {
  cached ??= openaiApiKey
    ? createOpenAIProvider(openaiApiKey)
    : createUnconfiguredProvider(isProductionEnv() ? "hold" : "approve");
  return cached;
}
