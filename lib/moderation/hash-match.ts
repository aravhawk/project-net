import "server-only";
import { isProductionEnv } from "./provider";

/**
 * Upload-time known-abuse hash matching (SPEC 5.2 step 3). This is the integration point for a vendor that can check an
 * image before it is stored, such as Thorn Safer or PhotoDNA.
 *
 * STATUS: NOT CONNECTED. The only implementation shipped is a no-op that never matches anything. Cloudflare's CSAM
 * Scanning Tool is NOT wired in here: it cannot be, because it hashes images only as they enter Cloudflare's cache,
 * i.e. on first view of an approved image through the media host (MEDIA_BASE_URL, lib/media-sign.ts), never at upload.
 * Matches there are blocked at Cloudflare's edge and the operator is emailed; nothing reaches this code. A provider
 * registered here would add checking at upload time, before anything is stored.
 *
 * Where it runs: `createUpload` in lib/uploads/service.ts calls `getHashMatchProvider().check(...)` right after the
 * image has been validated and re-encoded, BEFORE anything is written to storage and BEFORE the OpenAI scan. On a match:
 *   1. the image is never stored (no blob, full or thumbnail),
 *   2. an `uploads` row is recorded as `rejected` with the match evidence in `scores.hashMatch` (provider, list,
 *      match id, confidence and the SHA-256 of the file, never the pixels),
 *   3. `upload.hash_match` is audited with severity "critical",
 *   4. the member receives the same generic "this image can't be used" outcome as any other rejection.
 * What this code does NOT do: file the legally required report (for example to NCMEC), preserve the original file
 * for law enforcement, or restrict the account. Those need a human process and the vendor's reporting channel.
 *
 * To connect a vendor: implement `HashMatchProvider` (fail by throwing, never by returning `matched: false`),
 * then register it once at startup with `setHashMatchProvider(...)` or return it from `getHashMatchProvider()`.
 * A provider that throws makes the upload fail closed: nothing is stored and the member is asked to try again.
 */
export type HashMatchInput = {
  /** The re-encoded image that would be stored: static WebP, metadata stripped, at most 2400 px on the long edge. */
  image: Buffer;
  /** The bytes as uploaded, for vendors that hash the original file. Never stored. */
  original: Buffer;
  ownerId: string;
  purpose: "avatar" | "cover" | "inline";
};

export type HashMatchResult =
  | { matched: false }
  | {
      matched: true;
      /** Which list matched, for example "csam" or "ncmec". */
      list: string;
      /** The vendor's own identifier for the match, kept as evidence. */
      matchId?: string;
      confidence?: number;
      /** Extra vendor fields worth keeping in the upload row (no image data). */
      evidence?: Record<string, unknown>;
    };

export interface HashMatchProvider {
  readonly name: string;
  /** False for the placeholder. Surfaced so staff can see that matching is not active. */
  readonly configured: boolean;
  /** Throws on vendor failure or timeout. Callers fail closed. */
  check(input: HashMatchInput): Promise<HashMatchResult>;
}

export class HashMatchUnavailableError extends Error {
  constructor(message = "Hash matching is unavailable") {
    super(message);
    this.name = "HashMatchUnavailableError";
  }
}

/** The default: matches nothing. Do not mistake this for protection. */
export const noopHashMatchProvider: HashMatchProvider = {
  name: "none",
  configured: false,
  async check() {
    return { matched: false };
  },
};

let registered: HashMatchProvider | undefined;
let warned = false;

/** Register the vendor implementation (or pass undefined to return to the no-op, as tests do). */
export function setHashMatchProvider(provider: HashMatchProvider | undefined) {
  registered = provider;
}

export function getHashMatchProvider(): HashMatchProvider {
  if (registered) return registered;
  if (!warned && isProductionEnv()) {
    warned = true;
    console.warn("[moderation] No hash-matching provider is connected. Known-abuse imagery is NOT being matched (SPEC 5.2 launch blocker).");
  }
  return noopHashMatchProvider;
}
