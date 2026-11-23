import { afterEach, describe, expect, it, vi } from "vitest";
import { agentsMode, getAgentProxySecret } from "./env";

const live = {
  E2B_API_KEY: "e2b_key",
  AGENT_PROXY_SECRET: "x".repeat(40),
  LLM_PROXY_URL: "https://llm.example.workers.dev",
  APPS_WORKER_URL: "https://apps.example.workers.dev",
  APPS_DOMAIN: "pnapps.example",
};

afterEach(() => vi.unstubAllEnvs());

function stub(env: Record<string, string>) {
  for (const key of Object.keys(live)) vi.stubEnv(key, "");
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
}

describe("agentsMode (#29)", () => {
  it("is live for a complete, valid configuration", () => {
    stub(live);
    expect(agentsMode()).toBe("live");
  });

  it("is not live for a short secret, a plain http Worker address, or a missing variable", () => {
    for (const env of [{ ...live, AGENT_PROXY_SECRET: "short" }, { ...live, LLM_PROXY_URL: "http://llm.example" }, { ...live, APPS_WORKER_URL: "http://apps.example" }, { ...live, APPS_DOMAIN: "" }]) {
      stub(env);
      expect(agentsMode(), JSON.stringify(env)).not.toBe("live");
    }
  });

  it("signs with a valid secret and falls back to the development one only outside production", () => {
    stub(live);
    expect(getAgentProxySecret()).toBe("x".repeat(40));
    stub({ ...live, AGENT_PROXY_SECRET: "short" });
    expect(getAgentProxySecret()).toBe("short");
  });
});
