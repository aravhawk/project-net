import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class SandboxError extends Error {
    statusCode?: number;
    constructor(message?: string, statusCode?: number) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  class RateLimitError extends SandboxError {}
  class ServiceBusyError extends Error {
    readonly statusCode = 503;
  }
  class CommandExitError extends SandboxError {
    constructor(
      readonly exitCode: number,
      readonly stdout: string,
      readonly stderr: string,
    ) {
      super("exit");
    }
  }
  return {
    SandboxError,
    RateLimitError,
    ServiceBusyError,
    CommandExitError,
    create: vi.fn(),
    connect: vi.fn(),
    kill: vi.fn(),
    createSnapshot: vi.fn(),
  };
});

vi.mock("e2b", () => ({
  ALL_TRAFFIC: "0.0.0.0/0",
  SandboxError: mocks.SandboxError,
  RateLimitError: mocks.RateLimitError,
  ServiceBusyError: mocks.ServiceBusyError,
  CommandExitError: mocks.CommandExitError,
  Sandbox: { create: mocks.create, connect: mocks.connect, kill: mocks.kill, createSnapshot: mocks.createSnapshot },
}));

import { E2BSandboxProvider } from "./e2b";
import { e2bConfigFromEnv } from "./index";

function fakeSandbox(id = "sbx-1") {
  return {
    sandboxId: id,
    commands: { run: vi.fn().mockResolvedValue({ exitCode: 0, stdout: "", stderr: "" }) },
    files: { write: vi.fn(), read: vi.fn() },
    getHost: vi.fn((port: number) => `${port}-${id}.e2b.app`),
  };
}

const config = {
  apiKey: "test-key",
  proxyUrl: "https://llm.example.workers.dev/v1",
  appsWorkerUrl: "https://apps.example.workers.dev",
};

describe("E2BSandboxProvider", () => {
  beforeEach(() => vi.clearAllMocks());

  it("creates from the template with the egress lock, resources and metadata", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    const provider = new E2BSandboxProvider(config);
    const before = Date.now();
    const created = await provider.create({
      template: "pn-builder-test",
      cpuCount: 2,
      memoryMb: 4096,
      timeoutMs: 3_600_000,
      envs: { NODE_ENV: "production" },
      metadata: { runId: "run-1" },
    });

    expect(created.id).toBe("sbx-1");
    expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 3_600_000);
    const [template, opts] = mocks.create.mock.calls[0];
    expect(template).toBe("pn-builder-test");
    expect(opts).toMatchObject({
      apiKey: "test-key",
      timeoutMs: 3_600_000,
      envs: { NODE_ENV: "production" },
      metadata: { runId: "run-1" },
      allowPublicTraffic: true,
    });
    expect(opts).not.toHaveProperty("memoryMb");
    expect(opts).not.toHaveProperty("cpuCount");
    expect(opts.network.denyOut).toEqual(["0.0.0.0/0"]);
    expect(opts.network.dnsServers).toEqual([]);
    expect(opts.network.allowOut).toEqual([
      "registry.npmjs.org",
      "github.com",
      "*.github.com",
      "codeload.github.com",
      "githubusercontent.com",
      "*.githubusercontent.com",
      "llm.example.workers.dev",
      "apps.example.workers.dev",
    ]);
  });

  it("pins every allowed host in /etc/hosts as root, because the sandbox has no DNS server", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    await new E2BSandboxProvider(config).create({ timeoutMs: 1000 });
    expect(sandbox.commands.run).toHaveBeenCalledTimes(1);
    const [command, opts] = sandbox.commands.run.mock.calls[0];
    expect(opts).toMatchObject({ user: "root" });
    expect(command).toContain(">> /etc/hosts");
    for (const host of ["registry.npmjs.org", "github.com", "codeload.github.com", "objects.githubusercontent.com", "llm.example.workers.dev", "apps.example.workers.dev"]) {
      expect(command).toContain(`'1.1.1.1 ${host}'`);
    }
  });

  it("writes one hosts line per host when the command really runs", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    await new E2BSandboxProvider(config).create({ timeoutMs: 1000 });
    const dir = mkdtempSync(join(tmpdir(), "hosts-"));
    const file = join(dir, "hosts");
    execFileSync("bash", ["-c", sandbox.commands.run.mock.calls[0][0].replace("/etc/hosts", file)]);
    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toContain("1.1.1.1 registry.npmjs.org");
    expect(lines).toContain("1.1.1.1 llm.example.workers.dev");
    expect(lines.every((line) => /^1\.1\.1\.1 [a-z0-9.-]+$/.test(line))).toBe(true);
    rmSync(dir, { recursive: true });
  });

  it("destroys a sandbox whose hosts could not be pinned instead of handing it out", async () => {
    const sandbox = fakeSandbox("sbx-bad");
    sandbox.commands.run.mockRejectedValue(new Error("read-only file system"));
    mocks.create.mockResolvedValue(sandbox);
    mocks.kill.mockResolvedValue(true);
    await expect(new E2BSandboxProvider(config).create({ timeoutMs: 1000 })).rejects.toThrow("read-only file system");
    expect(mocks.kill).toHaveBeenCalledWith("sbx-bad", { apiKey: "test-key" });
  });

  it("defaults the template to pn-builder and the config template when set", async () => {
    mocks.create.mockResolvedValue(fakeSandbox());
    await new E2BSandboxProvider({ apiKey: "k" }).create({ timeoutMs: 1000 });
    expect(mocks.create.mock.calls[0][0]).toBe("pn-builder");
    await new E2BSandboxProvider({ apiKey: "k", template: "custom" }).create({ timeoutMs: 1000 });
    expect(mocks.create.mock.calls[1][0]).toBe("custom");
  });

  it("allows only the base hosts when no PN hosts are configured", async () => {
    mocks.create.mockResolvedValue(fakeSandbox());
    await new E2BSandboxProvider({ apiKey: "k" }).create({ timeoutMs: 1000 });
    expect(mocks.create.mock.calls[0][1].network.allowOut).toHaveLength(6);
  });

  it("runs a command as the given user and returns the result", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    sandbox.commands.run.mockResolvedValue({ exitCode: 0, stdout: "ok\n", stderr: "" });
    const provider = new E2BSandboxProvider(config);
    await provider.create({ timeoutMs: 1000 });
    const onStdout = vi.fn();
    const result = await provider.exec("sbx-1", "npm test", {
      user: "root",
      cwd: "/home/t_x/app",
      env: { A: "1" },
      timeoutMs: 5000,
      onStdout,
    });
    expect(result).toEqual({ exitCode: 0, stdout: "ok\n", stderr: "" });
    expect(sandbox.commands.run).toHaveBeenCalledWith("npm test", {
      user: "root",
      cwd: "/home/t_x/app",
      envs: { A: "1" },
      timeoutMs: 5000,
      onStdout,
      onStderr: undefined,
    });
  });

  it("returns the exit code of a failing command instead of throwing", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    const provider = new E2BSandboxProvider(config);
    await provider.create({ timeoutMs: 1000 });
    sandbox.commands.run.mockRejectedValue(new mocks.CommandExitError(2, "out", "boom"));
    expect(await provider.exec("sbx-1", "false")).toEqual({ exitCode: 2, stdout: "out", stderr: "boom" });
  });

  it("lets other errors through", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    const provider = new E2BSandboxProvider(config);
    await provider.create({ timeoutMs: 1000 });
    sandbox.commands.run.mockRejectedValue(new Error("network down"));
    await expect(provider.exec("sbx-1", "ls")).rejects.toThrow("network down");
  });

  it("starts a background command and exposes pid, wait and kill", async () => {
    const sandbox = fakeSandbox();
    mocks.create.mockResolvedValue(sandbox);
    const handle = {
      pid: 4242,
      wait: vi.fn().mockRejectedValue(new mocks.CommandExitError(1, "", "died")),
      kill: vi.fn().mockResolvedValue(true),
    };
    sandbox.commands.run.mockResolvedValue(handle);
    const provider = new E2BSandboxProvider(config);
    await provider.create({ timeoutMs: 1000 });
    const process = await provider.exec("sbx-1", "pn-runner", { background: true, user: "root" });
    expect(sandbox.commands.run).toHaveBeenCalledWith(
      "pn-runner",
      expect.objectContaining({ background: true, user: "root" }),
    );
    expect(process.pid).toBe(4242);
    expect(await process.wait()).toEqual({ exitCode: 1, stdout: "", stderr: "died" });
    expect(await process.kill()).toBe(true);
  });

  it("connects by id when the sandbox was created elsewhere", async () => {
    const sandbox = fakeSandbox("sbx-9");
    mocks.connect.mockResolvedValue(sandbox);
    sandbox.files.write.mockResolvedValue([]);
    sandbox.files.read.mockResolvedValueOnce("hello").mockResolvedValueOnce(new Uint8Array([1, 2]));
    const provider = new E2BSandboxProvider(config);
    await provider.writeFiles("sbx-9", [{ path: "/a.txt", data: "x" }, { path: "/b.bin", data: new Uint8Array([1]) }], {
      user: "t_x",
    });
    expect(mocks.connect).toHaveBeenCalledWith("sbx-9", { apiKey: "test-key" });
    expect(sandbox.files.write).toHaveBeenCalledWith(
      [
        { path: "/a.txt", data: "x" },
        { path: "/b.bin", data: new Uint8Array([1]) },
      ],
      { user: "t_x" },
    );
    expect(await provider.readFile("sbx-9", "/a.txt")).toBe("hello");
    expect(sandbox.files.read).toHaveBeenLastCalledWith("/a.txt", { format: "text", user: undefined });
    expect(await provider.readFileBytes("sbx-9", "/b.bin", { user: "t_x" })).toEqual(new Uint8Array([1, 2]));
    expect(sandbox.files.read).toHaveBeenLastCalledWith("/b.bin", { format: "bytes", user: "t_x" });
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  it("snapshots, and forks a snapshot with the same egress lock", async () => {
    mocks.createSnapshot.mockResolvedValue({ snapshotId: "snap-1:latest", names: [] });
    mocks.create.mockResolvedValue(fakeSandbox("sbx-fork"));
    const provider = new E2BSandboxProvider(config);
    expect(await provider.snapshot("sbx-1")).toBe("snap-1:latest");
    expect(mocks.createSnapshot).toHaveBeenCalledWith("sbx-1", { apiKey: "test-key" });

    const forked = await provider.fork("snap-1:latest", { timeoutMs: 600_000, metadata: { runId: "r2" } });
    expect(forked.id).toBe("sbx-fork");
    const [template, opts] = mocks.create.mock.calls[0];
    expect(template).toBe("snap-1:latest");
    expect(opts.network.denyOut).toEqual(["0.0.0.0/0"]);
    expect(opts.network.dnsServers).toEqual([]);
    expect(opts).toMatchObject({ timeoutMs: 600_000, metadata: { runId: "r2" } });
  });

  it("builds the preview URL from the sandbox host and destroys by id", async () => {
    mocks.create.mockResolvedValue(fakeSandbox());
    mocks.kill.mockResolvedValue(true);
    const provider = new E2BSandboxProvider(config);
    await provider.create({ timeoutMs: 1000 });
    expect(await provider.previewUrl("sbx-1", 3100)).toBe("https://3100-sbx-1.e2b.app");
    await provider.destroy("sbx-1");
    expect(mocks.kill).toHaveBeenCalledWith("sbx-1", { apiKey: "test-key" });
    mocks.connect.mockResolvedValue(fakeSandbox());
    await provider.previewUrl("sbx-1", 3000);
    expect(mocks.connect).toHaveBeenCalledTimes(1);
  });

  describe("isCapacityError", () => {
    const provider = new E2BSandboxProvider(config);

    it("recognises rate limits, busy service and 429 or 503 statuses", () => {
      expect(provider.isCapacityError(new mocks.RateLimitError("slow down"))).toBe(true);
      expect(provider.isCapacityError(new mocks.ServiceBusyError("busy"))).toBe(true);
      expect(provider.isCapacityError(new mocks.SandboxError("x", 429))).toBe(true);
      expect(provider.isCapacityError(new mocks.SandboxError("x", 503))).toBe(true);
    });

    it("recognises CPU, RAM and concurrency limit messages", () => {
      for (const message of [
        "Your team has reached the concurrent sandbox limit",
        "CPU limit exceeded for this team",
        "Not enough RAM available to start the sandbox",
        "memory quota exceeded",
        "Rate limit exceeded",
        "Too many requests",
      ]) {
        expect(provider.isCapacityError(new Error(message))).toBe(true);
      }
    });

    it("does not treat ordinary failures as capacity", () => {
      expect(provider.isCapacityError(new Error("template not found"))).toBe(false);
      expect(provider.isCapacityError(new mocks.SandboxError("bad request", 400))).toBe(false);
      expect(provider.isCapacityError(new mocks.CommandExitError(1, "", ""))).toBe(false);
      expect(provider.isCapacityError("rate limit")).toBe(false);
      expect(provider.isCapacityError(null)).toBe(false);
    });
  });
});

describe("e2bConfigFromEnv", () => {
  it("is null without a key and maps the variables with one", () => {
    expect(e2bConfigFromEnv({})).toBeNull();
    expect(
      e2bConfigFromEnv({
        E2B_API_KEY: "k",
        E2B_TEMPLATE: "t",
        LLM_PROXY_URL: "https://p.example",
        APPS_WORKER_URL: "https://a.example",
      }),
    ).toEqual({ apiKey: "k", template: "t", proxyUrl: "https://p.example", appsWorkerUrl: "https://a.example" });
    expect(e2bConfigFromEnv({ E2B_API_KEY: "k" })).toEqual({
      apiKey: "k",
      template: undefined,
      proxyUrl: undefined,
      appsWorkerUrl: undefined,
    });
  });
});
