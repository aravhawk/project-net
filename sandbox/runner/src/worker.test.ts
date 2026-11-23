import { describe, expect, it } from "vitest";
import { shellQuote } from "../../../lib/agents/sandbox/shell";
import { createWorker, workerHome } from "./worker";
import type { CommandOptions, CommandRunner } from "./exec";

type Call = { command: string; options: CommandOptions };

function recorder(hold = false) {
  const calls: Call[] = [];
  let release: (() => void) | null = null;
  const base: CommandRunner = async (command, options) => {
    calls.push({ command, options });
    if (hold && !command.includes("kill")) await new Promise<void>((resolve) => (release = resolve));
    if (command.includes("kill")) release?.();
    return { code: command.includes("kill") ? 0 : 137, output: "", timedOut: false };
  };
  return { calls, base };
}

describe("createWorker (#1)", () => {
  it("runs a command as the worker through sudo, with a cleared environment and the worker's own home", async () => {
    const { calls, base } = recorder();
    const worker = createWorker("w_abc123", base);
    await worker.exec("npm install", { cwd: "/home/w_abc123/app", env: { PATH: "/usr/bin", HOME: "/home/t_abc123", CI: "1" } });
    const { command, options } = calls[0];
    expect(command).toContain("'sudo' '-n' '-u' 'w_abc123' '-H' '--' 'env' '-i'");
    expect(command).toContain("'HOME=/home/w_abc123'");
    expect(command).not.toContain("/home/t_abc123");
    expect(command).toContain(shellQuote("umask 002 && cd '/home/w_abc123/app' && npm install"));
    expect(options.env).not.toHaveProperty("PN_RUN_TOKEN");
    expect(options.cwd).toBe("/home/w_abc123/app");
  });

  it("never passes the controller's environment on, so the run token cannot reach a command", async () => {
    const { calls, base } = recorder();
    const keep = process.env.PN_RUN_TOKEN;
    process.env.PN_RUN_TOKEN = "v1.run.super-secret";
    try {
      await createWorker("w_abc123", base).exec("env", { cwd: "/tmp" });
    } finally {
      if (keep === undefined) delete process.env.PN_RUN_TOKEN;
      else process.env.PN_RUN_TOKEN = keep;
    }
    expect(JSON.stringify(calls)).not.toContain("super-secret");
  });

  it("quotes a hostile command into a single argument", async () => {
    const { calls, base } = recorder();
    const evil = "x'; touch pwned; echo '";
    await createWorker("w_abc123", base).exec(evil, { cwd: "/home/w_abc123/app" });
    expect(calls[0].command).toContain(shellQuote(`umask 002 && cd '/home/w_abc123/app' && ${evil}`));
  });

  it("kills everything the worker owns when a command times out, because a signal from the controller cannot reach it", async () => {
    const { calls, base } = recorder(true);
    const result = await createWorker("w_abc123", base).exec("sleep 100", { cwd: "/tmp", timeoutMs: 20 });
    expect(result.timedOut).toBe(true);
    const kill = calls.find((c) => c.command.includes("kill"));
    expect(kill?.command).toBe("'sudo' '-n' '-u' 'w_abc123' '--' 'kill' '-KILL' '-1'");
  });

  it("kills the worker's processes on abort and on killAll", async () => {
    const { calls, base } = recorder(true);
    const abort = new AbortController();
    const running = createWorker("w_abc123", base).exec("sleep 100", { cwd: "/tmp", signal: abort.signal });
    await new Promise((r) => setTimeout(r, 10));
    abort.abort();
    await running;
    expect(calls.filter((c) => c.command.includes("'kill'"))).toHaveLength(1);
    const again = recorder();
    await createWorker("w_abc123", again.base).killAll();
    expect(again.calls[0].command).toContain("'kill' '-KILL' '-1'");
  });

  it("names the worker's home from its user", () => {
    expect(workerHome("w_abc123")).toBe("/home/w_abc123");
  });
});
