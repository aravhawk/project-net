import { describe, expect, it } from "vitest";
import { allowanceToPct, buildGoRequest, goHeaders, parseGoResponse, parseGoUsage } from "./go-client";
import { getModel, isRole, MODEL_CONFIG, ROLES } from "./models";

describe("roles", () => {
  it("configures every role with a model and effort", () => {
    for (const role of ROLES) {
      const route = getModel(role);
      expect(route.model).toBeTruthy();
      expect(route.effort).toBeTruthy();
      expect(route.fallbacks.length).toBeGreaterThan(0);
    }
    expect(Object.keys(MODEL_CONFIG).sort()).toEqual([...ROLES].sort());
  });

  it("recognises roles only", () => {
    expect(isRole("build")).toBe(true);
    expect(isRole("deepseek-v4.1-flash")).toBe(false);
  });
});

describe("go client", () => {
  it("rewrites the role into a provider model and keeps usage on for streams", () => {
    const out = buildGoRequest({ model: "build", stream: true, max_tokens: 100, messages: [] }, { model: "m", effort: "high" });
    expect(out).toMatchObject({ model: "m", reasoning_effort: "high", stream_options: { include_usage: true } });
    expect(out.max_tokens as number).toBeGreaterThanOrEqual(32_000);
  });

  it("limits what a sandbox may ask of one call", () => {
    const out = buildGoRequest({ model: "build", n: 5, max_tokens: 9_000_000, max_completion_tokens: 9_000_000, messages: [] }, { model: "m", effort: "high" });
    expect(out).not.toHaveProperty("n");
    expect(out).not.toHaveProperty("max_completion_tokens");
    expect(out.max_tokens).toBe(32_000);
  });

  it("sends the session and user agent headers", () => {
    expect(goHeaders("k", "run-1")).toMatchObject({ authorization: "Bearer k", "x-opencode-session": "run-1", "user-agent": "projectnet-agents/1.0" });
  });

  it("reads openai style usage with cached tokens and the allowance", () => {
    const usage = parseGoUsage({
      usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 600 } },
      opencode: { allowance: 0.012 },
    });
    expect(usage).toEqual({ tokens: { in: 400, out: 200, cacheRead: 600, cacheWrite: 0 }, allowance: 0.012 });
  });

  it("reads deepseek style cache hits and a missing allowance", () => {
    const usage = parseGoUsage({ usage: { prompt_tokens: 50, completion_tokens: 5, prompt_cache_hit_tokens: 20 } });
    expect(usage).toEqual({ tokens: { in: 30, out: 5, cacheRead: 20, cacheWrite: 0 }, allowance: null });
    expect(parseGoUsage({})).toBeNull();
  });

  it("converts the allowance to percent of the pool", () => {
    expect(allowanceToPct(0.5)).toBe(0.5);
    expect(allowanceToPct(0.005, "fraction")).toBeCloseTo(0.5);
  });
});

describe("parseGoResponse (#46)", () => {
  it("reads every cache field the provider may use, so the proxy and the app count cached tokens alike", () => {
    expect(parseGoResponse({ usage: { prompt_tokens: 50, completion_tokens: 5, prompt_cache_hit_tokens: 20 } }).tokens).toEqual({ in: 30, out: 5, cacheRead: 20, cacheWrite: 0 });
    expect(parseGoResponse({ usage: { prompt_tokens: 50, prompt_tokens_details: { cached_tokens: 15, cache_creation_tokens: 5 } } }).tokens).toEqual({ in: 30, out: 0, cacheRead: 15, cacheWrite: 5 });
    expect(parseGoResponse({ usage: { input_tokens: 9, output_tokens: 4, cache_read_input_tokens: 3 } }).tokens).toEqual({ in: 9, out: 4, cacheRead: 3, cacheWrite: 0 });
  });

  it("reads the allowance as a number or a numeric string from any of its places, and tokens may be absent", () => {
    expect(parseGoResponse({ opencode: { allowance: "0.5" } })).toEqual({ allowance: 0.5, tokens: null });
    expect(parseGoResponse({ usage: { opencode: { allowance: 2 } } }).allowance).toBe(2);
    expect(parseGoResponse({ allowance: -1 }).allowance).toBeNull();
    expect(parseGoUsage({ opencode: { allowance: 1 } })).toBeNull();
  });
});
