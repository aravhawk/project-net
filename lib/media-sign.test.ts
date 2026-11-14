import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MEDIA_WINDOW_SECONDS as W,
  approvedMediaUrl,
  liveMediaExpiries,
  mediaExpiry,
  parseMediaFile,
  signMedia,
  signedMediaUrl,
  verifyMedia,
} from "./media-sign";

const ID = "7d1f3c52-0b4e-4c7a-9a52-1f0d3d4a8b11";
const OTHER = "11111111-2222-4333-8444-555555555555";
const at = (unixSeconds: number) => unixSeconds * 1000;

afterEach(() => vi.unstubAllEnvs());

describe("expiry buckets", () => {
  it("expires at the end of the next six hour window, so a URL lives 6 to 12 hours", () => {
    const windowStart = 300 * W;
    for (const offset of [0, 1, W / 2, W - 1]) {
      const now = windowStart + offset;
      expect(mediaExpiry(at(now))).toBe(windowStart + 2 * W);
      const lifetime = mediaExpiry(at(now)) - now;
      expect(lifetime).toBeGreaterThan(W);
      expect(lifetime).toBeLessThanOrEqual(2 * W);
    }
    // the first second of the next window moves the bucket
    expect(mediaExpiry(at(windowStart + W))).toBe(windowStart + 3 * W);
  });

  it("is stable for everyone within a window (cacheable) and lists the two buckets that can be live", () => {
    const windowStart = 280 * W;
    expect(mediaExpiry(at(windowStart + 10))).toBe(mediaExpiry(at(windowStart + W - 10)));
    expect(liveMediaExpiries(at(windowStart + 5))).toEqual([windowStart + W, windowStart + 2 * W]);
    // every URL issued in the last window or this one is covered
    expect(liveMediaExpiries(at(windowStart + 5))).toContain(mediaExpiry(at(windowStart - 5)));
    expect(liveMediaExpiries(at(windowStart + 5))).toContain(mediaExpiry(at(windowStart + 5)));
  });
});

describe("signing", () => {
  const now = at(1_900_000_000);
  const expiry = mediaExpiry(now);

  it("verifies a good signature", () => {
    expect(verifyMedia(ID, "full", expiry, signMedia(ID, "full", expiry), now)).toBe(true);
    expect(verifyMedia(ID, "thumb", expiry, signMedia(ID, "thumb", expiry), now)).toBe(true);
  });

  it("is deterministic, so every viewer gets the same cacheable URL", () => {
    expect(signMedia(ID, "full", expiry)).toBe(signMedia(ID, "full", expiry));
    expect(signMedia(ID, "full", expiry)).not.toBe(signMedia(ID, "thumb", expiry));
  });

  it("rejects a tampered id, variant, expiry or signature", () => {
    const sig = signMedia(ID, "full", expiry);
    expect(verifyMedia(OTHER, "full", expiry, sig, now)).toBe(false);
    expect(verifyMedia(ID, "thumb", expiry, sig, now)).toBe(false);
    expect(verifyMedia(ID, "full", expiry + W, sig, now)).toBe(false);
    expect(verifyMedia(ID, "full", expiry, sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A"), now)).toBe(false);
    expect(verifyMedia(ID, "full", expiry, "", now)).toBe(false);
    expect(verifyMedia(ID, "full", expiry, `${sig}x`, now)).toBe(false);
  });

  it("rejects an expired URL, even with a valid signature", () => {
    const sig = signMedia(ID, "full", expiry);
    expect(verifyMedia(ID, "full", expiry, sig, at(expiry - 1))).toBe(true);
    expect(verifyMedia(ID, "full", expiry, sig, at(expiry))).toBe(false);
    expect(verifyMedia(ID, "full", expiry, sig, at(expiry + 100))).toBe(false);
    expect(verifyMedia(ID, "full", Number.NaN, sig, now)).toBe(false);
  });

  it("depends on the session secret", () => {
    const sig = signMedia(ID, "full", expiry);
    vi.stubEnv("PN_SESSION_SECRET", "a-different-secret-of-sufficient-length-1234");
    expect(verifyMedia(ID, "full", expiry, sig, now)).toBe(false);
    expect(signMedia(ID, "full", expiry)).not.toBe(sig);
  });
});

describe("URLs", () => {
  it("parses only the two file names", () => {
    expect(parseMediaFile("full.webp")).toBe("full");
    expect(parseMediaFile("thumb.webp")).toBe("thumb");
    expect(parseMediaFile("full.png")).toBeNull();
    expect(parseMediaFile("../full.webp")).toBeNull();
  });

  it("builds a signed media host URL when MEDIA_BASE_URL is set, and null when not", () => {
    expect(signedMediaUrl(ID)).toBeNull();
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org/");
    const now = at(1_900_000_000);
    const url = new URL(signedMediaUrl(ID, "thumb", now)!);
    expect(url.origin).toBe("https://media.example.org");
    expect(url.pathname).toBe(`/m/${ID}/thumb.webp`);
    expect(Number(url.searchParams.get("e"))).toBe(mediaExpiry(now));
    expect(verifyMedia(ID, "thumb", Number(url.searchParams.get("e")), url.searchParams.get("s")!, now)).toBe(true);
  });

  it("falls back to the login-gated /media route without a media host", () => {
    expect(approvedMediaUrl(ID)).toBe(`/media/${ID}`);
    expect(approvedMediaUrl(ID, "thumb")).toBe(`/media/${ID}?v=thumb`);
    expect(approvedMediaUrl(null)).toBeNull();
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    expect(approvedMediaUrl(ID)).toMatch(/^https:\/\/media\.example\.org\/m\/.+\/full\.webp\?e=\d+&s=/);
    expect(approvedMediaUrl(ID, "thumb")).toContain("/thumb.webp?");
  });
});
