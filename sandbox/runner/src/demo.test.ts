import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import { findFreePort, parseDemoPlan, recordFrames, type DemoSession } from "./demo";
import type { CommandOptions, CommandResult, CommandRunner } from "./exec";
import { Skip } from "./failure";
import { makePng } from "./testing/png";

describe("parseDemoPlan", () => {
  it("takes the install, start and ready path", () => {
    expect(parseDemoPlan('{"install":"npm ci","start":"npm run dev -- --port $PORT","readyPath":"/"}')).toEqual({ install: "npm ci", start: "npm run dev -- --port $PORT", readyPath: "/" });
    expect(parseDemoPlan('{"install":null,"start":"node server.js","readyPath":"/health"}').install).toBeNull();
    expect(parseDemoPlan('{"install":"  ","start":"node server.js","readyPath":"/"}').install).toBeNull();
  });

  it.each([
    ["text that is not JSON", "nope"],
    ["no start command", '{"install":null,"readyPath":"/"}'],
    ["a start command with a newline", '{"start":"a\\nb","readyPath":"/"}'],
    ["a ready path that is a full URL", '{"start":"x","readyPath":"http://evil.test/"}'],
    ["a ready path that starts with two slashes", '{"start":"x","readyPath":"//evil.test/"}'],
    ["a ready path with a space", '{"start":"x","readyPath":"/a b"}'],
    ["no ready path", '{"start":"x"}'],
  ])("refuses %s", (_name, raw) => {
    expect(() => parseDemoPlan(raw)).toThrow(/demo.json/);
  });
});

describe("findFreePort", () => {
  it("skips a port in use and takes the next free one", async () => {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const busy = (holder.address() as { port: number }).port;
    try {
      const port = await findFreePort(busy, busy + 20);
      expect(port).toBeGreaterThan(busy);
    } finally {
      holder.close();
    }
  });

  it("gives any free port for a range that starts at 0, and fails when the range is full", async () => {
    expect(await findFreePort(0, 0)).toBeGreaterThan(0);
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
    const busy = (holder.address() as { port: number }).port;
    try {
      await expect(findFreePort(busy, busy)).rejects.toThrow(/No port was free/);
    } finally {
      holder.close();
    }
  });
});

describe("recordFrames", () => {
  let repoDir: string;
  let secrets: Array<[string, string | undefined]>;
  beforeEach(() => {
    repoDir = mkdtempSync(path.join(tmpdir(), "pn-demo-"));
    mkdirSync(path.join(repoDir, ".pn"));
    secrets = [["PN_RUN_TOKEN", process.env.PN_RUN_TOKEN], ["GITHUB_TOKEN", process.env.GITHUB_TOKEN]];
    process.env.PN_RUN_TOKEN = "run-secret-token";
    process.env.GITHUB_TOKEN = "ghs_secret";
  });
  afterEach(() => {
    rmSync(repoDir, { recursive: true, force: true });
    for (const [key, value] of secrets) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  type Call = { command: string; options: CommandOptions };
  const writeFrames = (count: number, busy = 0.05) => {
    mkdirSync(path.join(repoDir, ".pn", "frames"), { recursive: true });
    for (let i = 1; i <= count; i++) writeFileSync(path.join(repoDir, ".pn", "frames", `${String(i).padStart(2, "0")}.png`), makePng({ seed: i, busy }));
  };

  function session(o: { install?: CommandResult; script?: (calls: Call[]) => CommandResult; fetchStatuses?: number[]; appExits?: boolean; clock?: { t: number } } = {}) {
    const calls: Call[] = [];
    const events: AgentEvent[] = [];
    const clock = o.clock ?? { t: 0 };
    let aborted = false;
    const exec: CommandRunner = (command, options) => {
      calls.push({ command, options });
      if (command === "npm ci") return Promise.resolve(o.install ?? { code: 0, output: "", timedOut: false });
      if (command.startsWith("node .pn/demo.mjs")) return Promise.resolve(o.script ? o.script(calls) : { code: 0, output: "", timedOut: false });
      if (o.appExits) return Promise.resolve({ code: 1, output: "boom", timedOut: false });
      return new Promise((resolve) => {
        options.signal?.addEventListener("abort", () => {
          aborted = true;
          resolve({ code: 137, output: "", timedOut: false });
        });
      });
    };
    const statuses = [...(o.fetchStatuses ?? [200])];
    const fetched: string[] = [];
    const s: DemoSession = {
      repoDir,
      plan: { install: "npm ci", start: "npm run dev -- --port $PORT", readyPath: "/health" },
      ports: { start: 0, end: 0 },
      exec,
      emit: (e) => events.push(e),
      shell: async (spec) => {
        const result = await exec(spec.command, { cwd: spec.cwd, env: spec.env, timeoutMs: spec.timeoutMs });
        return result;
      },
      step: async (_spec, fn) => fn(),
      playwrightPath: "/usr/lib/node_modules/playwright/index.js",
      browsersPath: "/opt/pw-browsers",
      fetch: (async (url: string) => {
        fetched.push(url);
        const status = statuses.length > 1 ? statuses.shift()! : statuses[0];
        if (status === 0) throw new Error("ECONNREFUSED");
        return new Response("ok", { status });
      }) as unknown as typeof fetch,
      sleep: async (ms) => {
        clock.t += ms;
      },
      now: () => clock.t,
      remainingMs: () => 10 * 60_000,
    };
    return { s, calls, events, fetched, wasAborted: () => aborted };
  }

  it("installs, starts the app on a free port, waits for the ready path, runs the script and kills the app", async () => {
    const t = session({ fetchStatuses: [0, 503, 200], script: () => (writeFrames(4), { code: 0, output: "", timedOut: false }) });
    const frames = await recordFrames(t.s);
    expect(frames).toHaveLength(4);
    expect(t.calls.map((c) => c.command)).toEqual(["npm ci", "npm run dev -- --port $PORT", "node .pn/demo.mjs"]);
    expect(t.fetched).toHaveLength(3);
    expect(t.fetched[0]).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/health$/);
    expect(t.wasAborted()).toBe(true);
    expect(t.events.filter((e) => e.kind === "status").map((e) => (e as { verb: string }).verb)).toEqual(["Installing packages", "Starting the app", "Recording the demo"]);
  });

  it("runs every command of the member with an environment from the allowlist only", async () => {
    const t = session({ script: () => (writeFrames(2), { code: 0, output: "", timedOut: false }) });
    await recordFrames(t.s);
    expect(t.calls).toHaveLength(3);
    for (const call of t.calls) {
      const env = call.options.env!;
      expect(env).toBeDefined();
      expect(Object.keys(env).filter((k) => !["PATH", "HOME", "LANG", "TERM", "NODE_ENV", "PORT", "PN_DEMO_URL", "PN_PLAYWRIGHT", "PLAYWRIGHT_BROWSERS_PATH"].includes(k))).toEqual([]);
      expect(JSON.stringify(env)).not.toMatch(/run-secret-token|ghs_secret/);
    }
    const [install, start, script] = t.calls.map((c) => c.options.env!);
    expect(install.PORT).toBeUndefined();
    expect(start.PORT).toMatch(/^\d+$/);
    expect(start.PN_DEMO_URL).toBe(`http://127.0.0.1:${start.PORT}/`);
    expect(start.PN_PLAYWRIGHT).toBeUndefined();
    expect(script.PN_DEMO_URL).toBe(start.PN_DEMO_URL);
    expect(script.PN_PLAYWRIGHT).toBe("/usr/lib/node_modules/playwright/index.js");
    expect(script.PLAYWRIGHT_BROWSERS_PATH).toBe("/opt/pw-browsers");
  });

  it("limits the install to 3 minutes and the script to 90 seconds", async () => {
    const t = session({ script: () => (writeFrames(2), { code: 0, output: "", timedOut: false }) });
    await recordFrames(t.s);
    expect(t.calls[0].options.timeoutMs).toBe(180_000);
    expect(t.calls[2].options.timeoutMs).toBe(90_000);
  });

  it("skips the demo when the install fails, without starting the app", async () => {
    const t = session({ install: { code: 1, output: "ERR", timedOut: false } });
    await expect(recordFrames(t.s)).rejects.toThrow(Skip);
    expect(t.calls.map((c) => c.command)).toEqual(["npm ci"]);
  });

  it("skips the demo when the app never answers within a minute, and still kills it", async () => {
    const t = session({ fetchStatuses: [0] });
    await expect(recordFrames(t.s)).rejects.toThrow(/did not answer within a minute/);
    expect(t.wasAborted()).toBe(true);
    expect(t.calls.some((c) => c.command.startsWith("node "))).toBe(false);
  });

  it("skips the demo at once when the app exits before it is ready", async () => {
    const t = session({ appExits: true, fetchStatuses: [0] });
    await expect(recordFrames(t.s)).rejects.toThrow(/stopped before it was ready/);
  });

  it("treats a 404 on the ready path as not ready", async () => {
    const t = session({ fetchStatuses: [404] });
    await expect(recordFrames(t.s)).rejects.toThrow(/did not answer/);
  });

  it("uses the frames a script that failed late has already written, and skips when there are fewer than two", async () => {
    const some = session({ script: () => (writeFrames(3), { code: 1, output: "click failed", timedOut: false }) });
    expect(await recordFrames(some.s)).toHaveLength(3);
    const one = session({ script: () => (writeFrames(1), { code: 1, output: "click failed", timedOut: false }) });
    await expect(recordFrames(one.s)).rejects.toThrow(/demo script failed/);
    const timedOut = session({ script: () => ({ code: 137, output: "", timedOut: true }) });
    await expect(recordFrames(timedOut.s)).rejects.toThrow(/took too long/);
  });

  it("ignores frames left in the folder before the run", async () => {
    writeFrames(5);
    const t = session({ script: () => (writeFrames(2), { code: 0, output: "", timedOut: false }) });
    expect(await recordFrames(t.s)).toHaveLength(2);
  });

  it("skips when Playwright is not installed", async () => {
    const t = session();
    await expect(recordFrames({ ...t.s, playwrightPath: null })).rejects.toThrow(/Playwright is not installed/);
    expect(t.calls).toEqual([]);
  });
});
