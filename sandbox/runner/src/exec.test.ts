import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCommand } from "./exec";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "pn-exec-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("runCommand", () => {
  it("streams stdout and stderr and reports the exit code", async () => {
    const seen: string[] = [];
    const ok = await runCommand("echo out; echo err >&2", { cwd, onOutput: (t) => seen.push(t) });
    expect(ok.code).toBe(0);
    expect(seen.join("")).toContain("out");
    expect(seen.join("")).toContain("err");
    const bad = await runCommand("echo nope; exit 3", { cwd });
    expect(bad).toMatchObject({ code: 3, timedOut: false });
    expect(bad.output).toContain("nope");
  });

  it("runs in the given directory", async () => {
    expect((await runCommand("pwd", { cwd })).output.trim()).toBe(cwd);
  });

  it("kills the whole process group on a timeout", async () => {
    const started = Date.now();
    const result = await runCommand("sleep 30 & sleep 30; echo unreachable", { cwd, timeoutMs: 150 });
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("kills on abort", async () => {
    const controller = new AbortController();
    const pending = runCommand("sleep 30", { cwd, signal: controller.signal });
    setTimeout(() => controller.abort(), 100);
    expect((await pending).code).not.toBe(0);
  });

  it("keeps only the end of very long output", async () => {
    const result = await runCommand("head -c 200000 /dev/zero | tr '\\0' 'a'; echo END", { cwd });
    expect(result.output.length).toBeLessThanOrEqual(32 * 1024);
    expect(result.output.trimEnd().endsWith("END")).toBe(true);
  });
});
