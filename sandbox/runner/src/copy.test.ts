import { describe, expect, it } from "vitest";
import { parseRunnerConfig } from "./config";
import { cleanCopy, clip, firstSentence } from "./copy";

describe("cleanCopy", () => {
  it("removes dashes, exclamation marks and emoji", () => {
    expect(cleanCopy("Fast \u2014 and simple!")).toBe("Fast, and simple.");
    expect(cleanCopy("2020\u20132024 works")).toBe("2020, 2024 works");
    expect(cleanCopy("Done \ud83c\udf89 now\ud83d\ude80")).toBe("Done now");
    expect(cleanCopy("a != b")).toBe("a != b");
  });
});

describe("clip and firstSentence", () => {
  it("clips on a word boundary", () => {
    expect(clip("one two three four", 12)).toBe("one two");
    expect(clip("short", 12)).toBe("short");
  });

  it("returns the first sentence with a full stop", () => {
    expect(firstSentence("Built a timer with three lengths. It also roasts you.")).toBe("Built a timer with three lengths.");
    expect(firstSentence("No full stop here")).toBe("No full stop here.");
    expect(firstSentence("   ")).toBe("");
    expect(firstSentence("Great!")).toBe("Great.");
    expect(firstSentence("x ".repeat(300), 20).length).toBeLessThanOrEqual(21);
  });
});

describe("parseRunnerConfig", () => {
  const good = {
    runId: "run-1",
    agent: "ship_it",
    mode: "build",
    prompt: "a timer",
    proxyUrl: "https://proxy.test/",
    appsUrl: "https://apps.test",
    appUrl: "https://apps.test/my-app",
    slug: "my-app",
    version: "run-1",
    deployToken: "tok",
    source: null,
    previewUrl: null,
    caps: { steps: 120, minutes: 20 },
    ports: { start: 3000, end: 3099 },
  };

  it("normalises the addresses", () => {
    const c = parseRunnerConfig(good);
    expect(c.proxyUrl).toBe("https://proxy.test");
    expect(c.appUrl).toBe("https://apps.test/my-app/");
    expect(c.previewUrl).toBeNull();
  });

  it("refuses what the runner cannot work with, with a message that names the field", () => {
    expect(() => parseRunnerConfig(null)).toThrow(/JSON object/);
    expect(() => parseRunnerConfig({ ...good, mode: "x" })).toThrow(/mode/);
    expect(() => parseRunnerConfig({ ...good, slug: "A" })).toThrow(/slug/);
    expect(() => parseRunnerConfig({ ...good, proxyUrl: "ftp://x" })).toThrow(/proxyUrl/);
    expect(() => parseRunnerConfig({ ...good, caps: { steps: 0, minutes: 1 } })).toThrow(/caps\.steps/);
    expect(() => parseRunnerConfig({ ...good, mode: "edit", source: null })).toThrow(/needs a source/);
    expect(() => parseRunnerConfig({ ...good, deployToken: "" })).toThrow(/deployToken/);
  });

  it("reads the source of an edit", () => {
    expect(parseRunnerConfig({ ...good, mode: "edit", source: { token: "t", slug: "old-app" } }).source).toEqual({ token: "t", slug: "old-app" });
  });
});
