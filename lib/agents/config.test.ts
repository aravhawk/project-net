import { describe, expect, it } from "vitest";
import { checkAgentEnv } from "./config";

const full = {
  E2B_API_KEY: "e2b_key",
  AGENT_PROXY_SECRET: "x".repeat(40),
  LLM_PROXY_URL: "https://llm.example.workers.dev",
  APPS_WORKER_URL: "https://apps.example.workers.dev",
  APPS_DOMAIN: "pnapps.example",
};

describe("checkAgentEnv", () => {
  it("is off with nothing set and on with everything set", () => {
    expect(checkAgentEnv({})).toEqual({ state: "off", problems: [] });
    expect(checkAgentEnv(full)).toEqual({ state: "on", problems: [] });
  });

  it("names what a half configuration lacks", () => {
    const report = checkAgentEnv({ E2B_API_KEY: "k" });
    expect(report.state).toBe("partial");
    expect(report.problems[0]).toContain("AGENT_PROXY_SECRET");
  });

  it("is partial without the apps domain, since no app address could be made", () => {
    const report = checkAgentEnv({ ...full, APPS_DOMAIN: " " });
    expect(report.state).toBe("partial");
    expect(report.problems[0]).toContain("APPS_DOMAIN");
  });

  it("rejects a short secret and a non-https proxy", () => {
    const report = checkAgentEnv({ ...full, AGENT_PROXY_SECRET: "short", LLM_PROXY_URL: "http://llm.example" });
    expect(report.state).toBe("invalid");
    expect(report.problems).toHaveLength(2);
  });
});
