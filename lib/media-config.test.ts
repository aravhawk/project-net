import { describe, expect, it } from "vitest";
import { isMediaHost, parseMediaBase } from "./media-config";

describe("isMediaHost", () => {
  const https = parseMediaBase("https://media.example.org");
  const local = parseMediaBase("http://media.localhost:3000");

  it("matches the host case-insensitively, with a root dot or the default port", () => {
    for (const h of ["media.example.org", "MEDIA.Example.org", "media.example.org.", "media.example.org:443", " media.example.org "]) {
      expect(isMediaHost(h, https)).toBe(true);
    }
  });

  it("rejects other hosts and ports", () => {
    for (const h of ["example.org", "media.example.org:8443", "media.example.org.evil.test", "xmedia.example.org", "", null, undefined]) {
      expect(isMediaHost(h, https)).toBe(false);
    }
    expect(isMediaHost("media.example.org", null)).toBe(false);
  });

  it("keeps a non-default port significant", () => {
    expect(isMediaHost("media.localhost:3000", local)).toBe(true);
    expect(isMediaHost("media.localhost", local)).toBe(false);
  });
});
