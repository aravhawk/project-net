import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../events";
import { EDIT_RED_RECORDING, SHIP_IT_RECORDING } from "../replay/ship-it";
import type { ReplayUsage } from "../replay/types";
import { FakeCapacityError, FakeSandboxProvider } from "./fake";

const providers: FakeSandboxProvider[] = [];
function fake(options: ConstructorParameters<typeof FakeSandboxProvider>[0] = {}) {
  const events: Array<{ runId: string; events: AgentEvent[] }> = [];
  const usage: Array<{ runId: string; usage: ReplayUsage }> = [];
  const provider = new FakeSandboxProvider({
    speed: 0,
    onEvents: (runId, batch) => void events.push({ runId, events: batch }),
    onUsage: (runId, u) => void usage.push({ runId, usage: u }),
    ...options,
  });
  providers.push(provider);
  return { provider, events, usage, flat: () => events.flatMap((e) => e.events) };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(providers.splice(0).map((p) => p.dispose()));
});

const create = (p: FakeSandboxProvider, metadata?: Record<string, string>) => p.create({ timeoutMs: 3_600_000, metadata });

describe("FakeSandboxProvider files", () => {
  it("writes, reads and lists real files, text and bytes", async () => {
    const { provider } = fake();
    const { id, expiresAt } = await create(provider);
    expect(expiresAt.getTime()).toBeGreaterThan(Date.now());
    await provider.writeFiles(id, [
      { path: "/home/user/app/a.txt", data: "hello" },
      { path: "b/c.bin", data: new Uint8Array([1, 2, 3]) },
    ]);
    expect(await provider.readFile(id, "/home/user/app/a.txt")).toBe("hello");
    expect(await provider.readFileBytes(id, "/home/user/b/c.bin")).toEqual(new Uint8Array([1, 2, 3]));
    expect(existsSync(provider.hostPath(id, "/home/user/app/a.txt"))).toBe(true);
    expect((await provider.exec(id, "ls app")).stdout).toBe("a.txt\n");
    expect((await provider.exec(id, "cat app/a.txt")).stdout).toBe("hello");
  });

  it("refuses paths that leave the sandbox", async () => {
    const { provider } = fake();
    const { id } = await create(provider);
    await expect(provider.writeFiles(id, [{ path: "/home/user/../../../etc/x", data: "x" }])).rejects.toThrow(/escapes/);
    await expect(provider.readFile(id, "../../../etc/passwd")).rejects.toThrow(/escapes/);
    expect((await provider.exec(id, "cat ../../../../etc/passwd")).exitCode).toBe(1);
  });

  it("keeps sandboxes apart", async () => {
    const { provider } = fake();
    const a = await create(provider);
    const b = await create(provider);
    await provider.writeFiles(a.id, [{ path: "/home/user/secret", data: "a" }]);
    await expect(provider.readFile(b.id, "/home/user/secret")).rejects.toThrow();
  });

  it("snapshots and forks the files", async () => {
    const { provider } = fake();
    const a = await create(provider);
    await provider.writeFiles(a.id, [{ path: "/home/user/app/x.txt", data: "one" }]);
    const snap = await provider.snapshot(a.id);
    await provider.writeFiles(a.id, [{ path: "/home/user/app/x.txt", data: "two" }]);
    const forked = await provider.fork(snap, { timeoutMs: 1000 });
    expect(forked.id).not.toBe(a.id);
    expect(await provider.readFile(forked.id, "/home/user/app/x.txt")).toBe("one");
    await expect(provider.fork("nope", { timeoutMs: 1000 })).rejects.toThrow(/snapshot/);
  });

  it("removes the directory on destroy and tolerates a second destroy", async () => {
    const { provider } = fake();
    const { id } = await create(provider);
    const dir = provider.hostPath(id, "/home/user");
    expect(existsSync(dir)).toBe(true);
    await provider.destroy(id);
    expect(existsSync(dir)).toBe(false);
    await provider.destroy(id);
    await expect(provider.readFile(id, "/x")).rejects.toThrow(/No such sandbox/);
  });

  it("reports a capacity error past maxSandboxes", async () => {
    const { provider } = fake({ maxSandboxes: 1 });
    await create(provider);
    const err = await create(provider).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FakeCapacityError);
    expect(provider.isCapacityError(err)).toBe(true);
    expect(provider.isCapacityError(new Error("other"))).toBe(false);
  });
});

describe("FakeSandboxProvider exec", () => {
  it("runs only the built-ins and never a shell", async () => {
    const { provider } = fake();
    const { id } = await create(provider);
    expect(await provider.exec(id, "echo hi there")).toEqual({ exitCode: 0, stdout: "hi there\n", stderr: "" });
    expect((await provider.exec(id, "pwd", { cwd: "/home/user/app" })).stdout).toBe("/home/user/app\n");
    expect((await provider.exec(id, "rm -rf /")).exitCode).toBe(127);
    expect((await provider.exec(id, "node -e 1")).exitCode).toBe(127);
    for (const evil of ["echo a; touch /tmp/pn-fake-pwned", "echo $(id)", "echo a | cat", "echo a > /tmp/pn-fake-pwned", "echo `id`"]) {
      const result = await provider.exec(id, evil);
      expect(result.exitCode, evil).toBe(2);
    }
    expect(existsSync("/tmp/pn-fake-pwned")).toBe(false);
  });

  it("builds the preview URL on the local dev route, by run id once a run is known", async () => {
    const { provider } = fake();
    const { id } = await create(provider);
    expect(await provider.previewUrl(id)).toBe(`/api/agents/dev-preview/${id}/`);
    const withRun = await create(provider, { runId: "run-abc" });
    expect(await provider.previewUrl(withRun.id)).toBe("/api/agents/dev-preview/run-abc/");
    expect(provider.previewDir("run-abc")).toBe(provider.hostPath(withRun.id, "/home/user/app"));
    expect(provider.previewDir("unknown")).toBeNull();
  });
});

describe("FakeSandboxProvider launch kit replay", () => {
  it("replays the recorded Launch Kit run and keeps its files where readArtifact finds them", async () => {
    const { provider, flat } = fake();
    const { id } = await create(provider);
    const result = await (await provider.exec(id, "pn-runner", { background: true, env: { PN_RUN_ID: "run-lk", PN_RUN_AGENT: "launch_kit" } })).wait();
    expect(result.exitCode).toBe(0);
    const artifacts = flat().filter((e): e is Extract<AgentEvent, { kind: "artifact" }> => e.kind === "artifact");
    expect(artifacts.map((a) => `${a.type}:${a.name}`)).toEqual(["gif:demo.gif", "cover:cover-1.png", "cover:cover-2.png", "chart:chart.png", "readme:readme.md", "posts:posts.json"]);
    expect(flat().at(-1)).toMatchObject({ kind: "done" });

    const gif = await provider.readArtifact("run-lk", "demo.gif");
    expect(gif?.contentType).toBe("image/gif");
    expect(gif?.bytes.subarray(0, 6).toString()).toBe("GIF89a");
    const cover = await provider.readArtifact("run-lk", "cover-1.png");
    expect(cover?.contentType).toBe("image/png");
    expect(cover?.bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(await provider.readArtifact("run-lk", "missing.png")).toBeNull();
    expect(await provider.readArtifact("other-run", "demo.gif")).toBeNull();
    expect(JSON.parse(artifacts.find((a) => a.type === "posts")!.text!)).toHaveProperty("linkedin");
  });
});

describe("FakeSandboxProvider replay", () => {
  it("replays the whole Ship It recording at speed 0 through both callbacks", async () => {
    const { provider, events, usage, flat } = fake();
    const { id } = await create(provider);
    const process = await provider.exec(id, "pn-runner --prompt x", { background: true, env: { PN_RUN_ID: "run-1" } });
    expect(process.pid).toBeGreaterThan(0);
    expect(await process.wait()).toEqual({ exitCode: 0, stdout: "", stderr: "" });

    expect(flat()).toHaveLength(SHIP_IT_RECORDING.events.length);
    expect(flat().map((e) => e.kind)).toEqual(SHIP_IT_RECORDING.events.map((e) => e.event.kind));
    expect(events.every((e) => e.runId === "run-1")).toBe(true);
    expect(events.at(-1)!.events.at(-1)!.kind).toBe("done");
    expect(usage.map((u) => u.usage)).toEqual(SHIP_IT_RECORDING.usage.map((u) => u.usage));
    expect(usage.every((u) => u.runId === "run-1")).toBe(true);
  });

  it("puts the run id into preview, screenshot and done URLs", async () => {
    const { provider, flat } = fake();
    const { id } = await create(provider);
    await (await provider.exec(id, "pn-runner", { background: true, env: { PN_RUN_ID: "run-7" } })).wait();
    const preview = flat().find((e) => e.kind === "preview");
    const screenshot = flat().find((e) => e.kind === "screenshot");
    const done = flat().find((e) => e.kind === "done");
    expect(preview?.kind === "preview" && preview.url).toBe("/api/agents/dev-preview/run-7/");
    expect(screenshot?.kind === "screenshot" && screenshot.url).toBe("/api/agents/dev-preview/run-7/screenshot.png");
    expect(done?.kind === "done" && done.liveUrl).toBe("/api/agents/dev-preview/run-7/");
    expect(JSON.stringify(flat())).not.toContain("{runId}");
  });

  it("writes the real app and a screenshot into the sandbox", async () => {
    const { provider } = fake();
    const { id } = await create(provider);
    await (await provider.exec(id, "pn-runner", { background: true, env: { PN_RUN_ID: "run-2" } })).wait();
    for (const [file, content] of Object.entries(SHIP_IT_RECORDING.files)) {
      expect(await provider.readFile(id, `/home/user/app/${file}`)).toBe(content);
    }
    const png = await provider.readFileBytes(id, "/home/user/app/screenshot.png");
    expect(Array.from(png.slice(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(provider.previewDir("run-2")).toBe(provider.hostPath(id, "/home/user/app"));
  });

  it("replays the edit on top of an earlier build and recolors the screenshot", async () => {
    const { provider, flat } = fake();
    const { id } = await create(provider);
    await (await provider.exec(id, "pn-runner", { background: true })).wait();
    const before = await provider.readFile(id, "/home/user/app/style.css");
    await (await provider.exec(id, "pn-runner --edit", { background: true })).wait();
    const after = await provider.readFile(id, "/home/user/app/style.css");
    expect(before).toContain("--accent: #2f5bd8;");
    expect(after).toBe(EDIT_RED_RECORDING.files["style.css"]);
    expect(flat().filter((e) => e.kind === "done")).toHaveLength(2);
  });

  it("starts an edit in a new sandbox from the app of the run it continues", async () => {
    const { provider } = fake();
    const first = await create(provider);
    await (await provider.exec(first.id, "pn-runner", { background: true, env: { PN_RUN_ID: "run-parent" } })).wait();
    const second = await create(provider);
    await (await provider.exec(second.id, "pn-runner --edit", { background: true, env: { PN_RUN_ID: "run-edit", PN_PARENT_RUN_ID: "run-parent" } })).wait();
    expect(await provider.readFile(second.id, "/home/user/app/index.html")).toBe(await provider.readFile(first.id, "/home/user/app/index.html"));
    expect(await provider.readFile(second.id, "/home/user/app/style.css")).toBe(EDIT_RED_RECORDING.files["style.css"]);
    expect(await provider.readFile(first.id, "/home/user/app/style.css")).toContain("--accent: #2f5bd8;");
  });

  it("uses the run id from the sandbox metadata, then the sandbox id", async () => {
    const { provider, events } = fake();
    const withMeta = await create(provider, { runId: "run-meta" });
    await (await provider.exec(withMeta.id, "pn-runner --edit", { background: true })).wait();
    expect(events[0].runId).toBe("run-meta");
    const bare = await create(provider);
    await (await provider.exec(bare.id, "pn-runner --edit", { background: true })).wait();
    expect(events.at(-1)!.runId).toBe(bare.id);
  });

  it("runs in the foreground too", async () => {
    const { provider, flat } = fake();
    const { id } = await create(provider);
    expect((await provider.exec(id, "pn-runner --edit")).exitCode).toBe(0);
    expect(flat().at(-1)!.kind).toBe("done");
  });

  it("reads the speed from PN_AGENT_REPLAY_SPEED and spaces events in real time", async () => {
    vi.stubEnv("PN_AGENT_REPLAY_SPEED", "20");
    const { provider, flat } = fake({ speed: undefined });
    const { id } = await create(provider);
    const started = Date.now();
    const process = await provider.exec(id, "pn-runner --edit", { background: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(flat().length).toBeGreaterThan(0);
    expect(flat().length).toBeLessThan(EDIT_RED_RECORDING.events.length);
    expect((await process.wait()).exitCode).toBe(0);
    expect(flat()).toHaveLength(EDIT_RED_RECORDING.events.length);
    expect(Date.now() - started).toBeGreaterThanOrEqual((EDIT_RED_RECORDING.events.at(-1)!.atMs / 20) * 0.8);
  });

  it("stops on kill and on destroy, with nothing delivered afterwards", async () => {
    const { provider, flat } = fake({ speed: 100 });
    const a = await create(provider);
    const killed = await provider.exec(a.id, "pn-runner", { background: true });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await killed.kill()).toBe(true);
    expect((await killed.wait()).exitCode).toBe(143);
    const count = flat().length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(SHIP_IT_RECORDING.events.length);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(flat()).toHaveLength(count);

    const b = await create(provider);
    const destroyed = await provider.exec(b.id, "pn-runner --edit", { background: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    await provider.destroy(b.id);
    expect((await destroyed.wait()).exitCode).toBe(143);
    const mid = flat().length;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(flat()).toHaveLength(mid);
  });

  it("fails the run, not the process, when a callback throws", async () => {
    const { provider } = fake({
      onEvents: () => {
        throw new Error("ingest down");
      },
    });
    const { id } = await create(provider);
    const result = await (await provider.exec(id, "pn-runner --edit", { background: true })).wait();
    expect(result).toMatchObject({ exitCode: 1, stderr: "ingest down" });
  });
});
