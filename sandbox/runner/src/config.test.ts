import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { isGitBranchName, parseRunnerConfig } from "./config";

const kit = { repo: "ada/study-timer", repoId: 7, branch: "main", cloneUrl: "https://github.com/ada/study-timer.git", token: "ghs_token_value", outputs: { readme: true, gif: true, cover: true, posts: true } };

const base = {
  runId: "run-1",
  agent: "launch_kit",
  mode: "build",
  prompt: "Launch kit for ada/study-timer",
  proxyUrl: "https://llm.example.dev/",
  appsUrl: "https://apps.example.dev",
  appUrl: "https://apps.example.dev/lk-abc123/",
  slug: "lk-abc123",
  version: "run-1-1",
  deployToken: "v1.deploy.lk-abc123.1.sig",
  source: null,
  launchKit: kit,
  previewUrl: null,
  caps: { steps: 60, minutes: 10 },
  ports: { start: 3100, end: 3110 },
};

describe("parseRunnerConfig (worker, #1)", () => {
  it("has no worker unless run.json names one", () => {
    expect(parseRunnerConfig(base).worker).toBeNull();
    expect(parseRunnerConfig({ ...base, worker: null }).worker).toBeNull();
  });

  it("takes the worker user the tenant script creates and nothing else", () => {
    expect(parseRunnerConfig({ ...base, worker: { user: "w_0123abcd" } }).worker).toEqual({ user: "w_0123abcd" });
    for (const user of ["root", "t_0123abcd", "w_", "w_x; reboot", "w_UPPER", 5]) {
      expect(() => parseRunnerConfig({ ...base, worker: { user } }), String(user)).toThrow(/worker\.user/);
    }
  });
});

describe("parseRunnerConfig (launchKit)", () => {
  it("accepts a Launch Kit config and passes launchKit through", () => {
    const config = parseRunnerConfig(base);
    expect(config.agent).toBe("launch_kit");
    expect(config.launchKit).toEqual(kit);
    expect(config.proxyUrl).toBe("https://llm.example.dev");
    expect(config.caps).toEqual({ steps: 60, minutes: 10 });
  });

  it("gives a Ship It config launchKit null", () => {
    expect(parseRunnerConfig({ ...base, agent: "ship_it", launchKit: undefined }).launchKit).toBeNull();
  });

  it("rejects a Launch Kit run without launchKit", () => {
    expect(() => parseRunnerConfig({ ...base, launchKit: null })).toThrow(/needs launchKit/);
  });

  it.each([
    ["a repo that is not owner/name", { repo: "study-timer" }, /launchKit.repo/],
    ["a repo with a path in it", { repo: "ada/study/timer" }, /launchKit.repo/],
    ["a clone URL for another repository", { cloneUrl: "https://github.com/eve/other.git" }, /cloneUrl must be/],
    ["a clone URL on another host", { cloneUrl: "https://evil.test/ada/study-timer.git" }, /cloneUrl must be/],
    ["an http clone URL", { cloneUrl: "http://github.com/ada/study-timer.git" }, /cloneUrl must be/],
    ["a clone URL with credentials", { cloneUrl: "https://x:y@github.com/ada/study-timer.git" }, /cloneUrl must be/],
    ["a missing token", { token: "" }, /launchKit.token/],
    ["a missing repository id", { repoId: undefined }, /launchKit.repoId/],
    ["a repository id that is not a positive integer", { repoId: 0 }, /launchKit.repoId/],
    ["a branch that tries to leave the repository", { branch: "../main" }, /branch/],
    ["a branch that starts with a dash", { branch: "-main" }, /branch/],
    ["outputs that ask for nothing", { outputs: { readme: false, gif: false, cover: false, posts: false } }, /asks for nothing/],
    ["an output that is not a boolean", { outputs: { readme: "yes", gif: true, cover: true, posts: true } }, /outputs.readme/],
    ["outputs that are missing", { outputs: undefined }, /outputs/],
  ])("rejects %s", (_name, patch, message) => {
    expect(() => parseRunnerConfig({ ...base, launchKit: { ...kit, ...patch } })).toThrow(message);
  });

  it.each(["_main", "release+stable", "feature/x_y", "v1.2", "dev@home", "ünïcode", "a.b/c"])("accepts the default branch %s, which git accepts", (branch) => {
    expect(parseRunnerConfig({ ...base, launchKit: { ...kit, branch } }).launchKit?.branch).toBe(branch);
  });

  it.each(["", "@", "-x", "a..b", "a b", "a~1", "a^", "a:b", "a?", "a*", "a[b", "a\\b", "a@{b", "a//b", "/a", "a/", "a.", ".a", "a/.b", "a.lock", "a/b.lock/c", "a\u0001b", "a\u007fb"])("rejects the branch %j", (branch) => {
    expect(() => parseRunnerConfig({ ...base, launchKit: { ...kit, branch } })).toThrow(/branch/);
  });

  it("agrees with git check-ref-format on every name in the lists above", () => {
    const git = (name: string) => {
      try {
        execFileSync("git", ["check-ref-format", "--branch", name], { stdio: "ignore" });
        return true;
      } catch {
        return false;
      }
    };
    for (const name of ["_main", "release+stable", "feature/x_y", "v1.2", "dev@home", "a.b/c", "a..b", "a b", "a~1", "a:b", "a@{b", "a//b", "/a", "a/", "a.", ".a", "a/.b", "a.lock", "a/b.lock/c", "a\u0001b"]) {
      expect(isGitBranchName(name), name).toBe(git(name));
    }
  });

  it("rejects launchKit that is not an object", () => {
    expect(() => parseRunnerConfig({ ...base, launchKit: "ada/study-timer" })).toThrow(/launchKit must be an object/);
  });
});
