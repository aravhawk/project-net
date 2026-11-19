import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AgentEvent } from "../events";
import { LAUNCH_KIT_RECORDING, renderLaunchKitAsset } from "../replay/launch-kit";
import { EDIT_RED_RECORDING, SHIP_IT_RECORDING } from "../replay/ship-it";
import { renderStudyTimerScreenshot } from "../replay/screenshot";
import type { ReplayRecording, ReplayUsage } from "../replay/types";
import { RUN_ID_PLACEHOLDER } from "../replay/types";
import type {
  BackgroundProcess,
  CreatedSandbox,
  ExecOptions,
  ExecResult,
  SandboxCreateOptions,
  SandboxFile,
  SandboxProvider,
} from "./types";

export type FakeSandboxOptions = {
  /** Receives the events of the replay, in order, in batches that share a timestamp. Feed it the same ingestion as the real proxy. */
  onEvents?: (runId: string, events: AgentEvent[]) => void | Promise<void>;
  /** Receives one record per recorded model call, as the proxy's usage report would. */
  onUsage?: (runId: string, usage: ReplayUsage) => void | Promise<void>;
  /** Where sandboxes live on disk. Defaults to a fresh temporary directory. */
  rootDir?: string;
  /** Replay speed. Defaults to PN_AGENT_REPLAY_SPEED, then 1. Zero replays instantly. */
  speed?: number;
  /** Past this many live sandboxes `create` throws a capacity error, to exercise overflow sharing. */
  maxSandboxes?: number;
  recordings?: { shipIt?: ReplayRecording; edit?: ReplayRecording; launchKit?: ReplayRecording };
};

export class FakeCapacityError extends Error {
  constructor() {
    super("Fake sandbox capacity reached.");
    this.name = "FakeCapacityError";
  }
}

type FakeSandbox = {
  id: string;
  dir: string;
  expiresAt: Date;
  envs: Record<string, string>;
  metadata: Record<string, string>;
  runId?: string;
  abort: AbortController;
};

const HOME = "/home/user";
const FORBIDDEN_SHELL = /[;&|`$<>()\\\n"']/;

function replaySpeed(option: number | undefined): number {
  if (option !== undefined) return option;
  const parsed = Number(process.env.PN_AGENT_REPLAY_SPEED ?? "1");
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 1;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * A sandbox on the local disk for development and tests. Files are real: each sandbox is a directory and every sandbox
 * path maps into it, with `..` refused. Commands are simulated: a few read-only built-ins (echo, pwd, ls, cat, mkdir,
 * true) run in JavaScript, nothing is ever handed to a shell, and anything else answers 127. A background command that
 * starts with `pn-runner` replays a recorded run (`--edit` replays the edit), feeding the constructor's callbacks.
 *
 * The run id of a replay is `PN_RUN_ID` from the command's env, else from the sandbox's envs, else `metadata.runId`,
 * else the sandbox id. `previewDir` gives the directory the dev preview route should serve.
 */
export class FakeSandboxProvider implements SandboxProvider {
  readonly name = "fake" as const;
  private readonly sandboxes = new Map<string, FakeSandbox>();
  private readonly snapshots = new Map<string, string>();
  private root: string | undefined;
  private nextPid = 1000;

  constructor(private readonly options: FakeSandboxOptions = {}) {}

  private async rootDir(): Promise<string> {
    this.root ??= this.options.rootDir ?? (await mkdtemp(path.join(tmpdir(), "pn-fake-sandbox-")));
    await mkdir(this.root, { recursive: true });
    return this.root;
  }

  private sandbox(id: string): FakeSandbox {
    const found = this.sandboxes.get(id);
    if (!found) throw new Error(`No such sandbox: ${id}`);
    return found;
  }

  /** Maps a sandbox path to a path on disk, inside the sandbox's directory. Relative paths start at /home/user. */
  hostPath(id: string, sandboxPath: string, cwd = HOME): string {
    const sandbox = this.sandbox(id);
    const absolute = path.posix.isAbsolute(sandboxPath) ? sandboxPath : path.posix.join(cwd, sandboxPath);
    if (sandboxPath.split("/").includes("..")) throw new Error(`Path escapes the sandbox: ${sandboxPath}`);
    return path.join(sandbox.dir, path.posix.normalize(absolute));
  }

  /** The directory the dev preview route serves for a sandbox id or a run id, or null when none matches. */
  previewDir(idOrRunId: string): string | null {
    for (const sandbox of this.sandboxes.values()) {
      if (sandbox.id === idOrRunId || sandbox.runId === idOrRunId) {
        return path.join(sandbox.dir, SHIP_IT_RECORDING.appDir);
      }
    }
    return null;
  }

  private async register(options: Omit<SandboxCreateOptions, "template">, from?: string): Promise<CreatedSandbox> {
    if (this.options.maxSandboxes !== undefined && this.sandboxes.size >= this.options.maxSandboxes) {
      throw new FakeCapacityError();
    }
    const id = `fake-${randomUUID().slice(0, 8)}`;
    const dir = path.join(await this.rootDir(), id);
    if (from) await cp(from, dir, { recursive: true });
    else await mkdir(path.join(dir, HOME), { recursive: true });
    const expiresAt = new Date(Date.now() + options.timeoutMs);
    this.sandboxes.set(id, {
      id,
      dir,
      expiresAt,
      envs: { ...options.envs },
      metadata: { ...options.metadata },
      runId: options.metadata?.runId,
      abort: new AbortController(),
    });
    return { id, expiresAt };
  }

  create(options: SandboxCreateOptions): Promise<CreatedSandbox> {
    return this.register(options);
  }

  exec(id: string, command: string, options: ExecOptions & { background: true }): Promise<BackgroundProcess>;
  exec(id: string, command: string, options?: ExecOptions & { background?: false }): Promise<ExecResult>;
  async exec(id: string, command: string, options: ExecOptions = {}): Promise<ExecResult | BackgroundProcess> {
    const sandbox = this.sandbox(id);
    const words = command.trim().split(/\s+/);
    if (words[0] !== "pn-runner") return this.simulate(sandbox, command, words, options);

    const runId = options.env?.PN_RUN_ID ?? sandbox.envs.PN_RUN_ID ?? sandbox.metadata.runId ?? sandbox.id;
    sandbox.runId = runId;
    const edit = words.includes("--edit") || (options.env?.PN_RUN_MODE ?? sandbox.envs.PN_RUN_MODE) === "edit";
    const launchKit = (options.env?.PN_RUN_AGENT ?? sandbox.envs.PN_RUN_AGENT) === "launch_kit";
    const recording = launchKit
      ? (this.options.recordings?.launchKit ?? LAUNCH_KIT_RECORDING)
      : edit
        ? (this.options.recordings?.edit ?? EDIT_RED_RECORDING)
        : (this.options.recordings?.shipIt ?? SHIP_IT_RECORDING);
    const parentDir = edit ? this.previewDir(options.env?.PN_PARENT_RUN_ID ?? sandbox.envs.PN_PARENT_RUN_ID ?? "") : null;
    // A change starts from the app the earlier run built, as the real runner does from the stored source.
    if (parentDir) await cp(parentDir, path.join(sandbox.dir, recording.appDir), { recursive: true });
    const replay = this.replay(sandbox, recording, runId, options);
    if (!options.background) return replay;
    return {
      pid: this.nextPid++,
      wait: () => replay,
      kill: async () => {
        const wasRunning = !sandbox.abort.signal.aborted;
        sandbox.abort.abort();
        return wasRunning;
      },
    };
  }

  private async replay(sandbox: FakeSandbox, recording: ReplayRecording, runId: string, options: ExecOptions): Promise<ExecResult> {
    const { signal } = sandbox.abort;
    const speed = replaySpeed(this.options.speed);
    const escaped = JSON.stringify(runId).slice(1, -1);
    const resolveUrls = (event: AgentEvent): AgentEvent =>
      JSON.parse(JSON.stringify(event).replaceAll(RUN_ID_PLACEHOLDER, escaped)) as AgentEvent;

    type Item = { atMs: number; event?: AgentEvent; usage?: ReplayUsage };
    const items: Item[] = [
      ...recording.events.map((e): Item => ({ atMs: e.atMs, event: e.event })),
      ...recording.usage.map((u): Item => ({ atMs: u.atMs, usage: u.usage })),
    ].sort((a, b) => a.atMs - b.atMs || Number(Boolean(a.usage)) - Number(Boolean(b.usage)));

    let written = false;
    let clock = 0;
    let batch: AgentEvent[] = [];
    const flush = async () => {
      if (batch.length === 0) return;
      const events = batch;
      batch = [];
      await this.options.onEvents?.(runId, events);
    };

    try {
      for (const item of items) {
        if (item.atMs > clock) {
          await flush();
          if (speed > 0) await sleep((item.atMs - clock) / speed, signal);
          clock = item.atMs;
        }
        if (signal.aborted) return { exitCode: 143, stdout: "", stderr: "Replay stopped." };
        if (!written && item.atMs >= recording.filesAtMs) {
          written = true;
          await this.writeFiles(sandbox.id, Object.entries(recording.files).map(([file, data]) => ({ path: path.posix.join(recording.appDir, file), data })));
        }
        if (item.usage) {
          await flush();
          await this.options.onUsage?.(runId, item.usage);
          continue;
        }
        const event = resolveUrls(item.event!);
        if (event.kind === "screenshot") await this.writeScreenshot(sandbox, recording);
        if (event.kind === "artifact") await this.writeArtifact(runId, event.name);
        batch.push(event);
        const line = `${event.kind}\n`;
        options.onStdout?.(line);
      }
      await flush();
      return { exitCode: 0, stdout: "", stderr: "" };
    } catch (err) {
      return { exitCode: 1, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Where a Launch Kit run's files live, standing in for the apps Worker's /_artifact route. */
  private async artifactPath(runId: string, name: string): Promise<string> {
    return path.join(await this.rootDir(), "artifacts", runId, path.basename(name));
  }

  private async writeArtifact(runId: string, name: string): Promise<void> {
    const bytes = await renderLaunchKitAsset(name);
    if (!bytes) return;
    const file = await this.artifactPath(runId, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, bytes);
  }

  /** A recorded Launch Kit run's file, or null when it made none by that name. */
  async readArtifact(runId: string, name: string): Promise<{ bytes: Buffer; contentType: string } | null> {
    const bytes = await readFile(await this.artifactPath(runId, name)).catch(() => null);
    if (!bytes) return null;
    return { bytes, contentType: name.endsWith(".gif") ? "image/gif" : "image/png" };
  }

  private async writeScreenshot(sandbox: FakeSandbox, recording: ReplayRecording): Promise<void> {
    const css = await readFile(this.hostPath(sandbox.id, path.posix.join(recording.appDir, "style.css")), "utf8").catch(() => "");
    const accent = /--accent:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1] ?? "#2f5bd8";
    const png = await renderStudyTimerScreenshot(accent);
    await this.writeFiles(sandbox.id, [{ path: path.posix.join(recording.appDir, "screenshot.png"), data: png }]);
  }

  private async simulate(sandbox: FakeSandbox, command: string, words: string[], options: ExecOptions): Promise<ExecResult> {
    const cwd = options.cwd ?? HOME;
    const ok = (stdout: string): ExecResult => {
      if (stdout) options.onStdout?.(stdout);
      return { exitCode: 0, stdout, stderr: "" };
    };
    const fail = (exitCode: number, stderr: string): ExecResult => {
      options.onStderr?.(stderr);
      return { exitCode, stdout: "", stderr };
    };
    if (FORBIDDEN_SHELL.test(command)) return fail(2, "The fake sandbox does not run shell syntax.");
    const [name, ...args] = words;
    try {
      switch (name) {
        case "true":
          return ok("");
        case "echo":
          return ok(`${args.join(" ")}\n`);
        case "pwd":
          return ok(`${cwd}\n`);
        case "ls": {
          const names = await readdir(this.hostPath(sandbox.id, args[0] ?? ".", cwd));
          return ok(names.sort().map((n) => `${n}\n`).join(""));
        }
        case "cat":
          return ok((await Promise.all(args.map((file) => readFile(this.hostPath(sandbox.id, file, cwd), "utf8")))).join(""));
        case "mkdir":
          for (const dir of args.filter((arg) => arg !== "-p")) await mkdir(this.hostPath(sandbox.id, dir, cwd), { recursive: true });
          return ok("");
        default:
          return fail(127, `${name}: not available in the fake sandbox`);
      }
    } catch (err) {
      return fail(1, err instanceof Error ? err.message : String(err));
    }
  }

  async writeFiles(id: string, files: SandboxFile[]): Promise<void> {
    for (const file of files) {
      const target = this.hostPath(id, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.data);
    }
  }

  async readFile(id: string, filePath: string): Promise<string> {
    return readFile(this.hostPath(id, filePath), "utf8");
  }

  async readFileBytes(id: string, filePath: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.hostPath(id, filePath)));
  }

  async snapshot(id: string): Promise<string> {
    const sandbox = this.sandbox(id);
    const snapshotId = `fake-snap-${randomUUID().slice(0, 8)}`;
    const dir = path.join(await this.rootDir(), "snapshots", snapshotId);
    await cp(sandbox.dir, dir, { recursive: true });
    this.snapshots.set(snapshotId, dir);
    return snapshotId;
  }

  async fork(snapshotId: string, options: Omit<SandboxCreateOptions, "template">): Promise<CreatedSandbox> {
    const dir = this.snapshots.get(snapshotId);
    if (!dir) throw new Error(`No such snapshot: ${snapshotId}`);
    return this.register(options, dir);
  }

  async previewUrl(id: string): Promise<string> {
    const sandbox = this.sandbox(id);
    return `/api/agents/dev-preview/${encodeURIComponent(sandbox.runId ?? sandbox.id)}/`;
  }

  async destroy(id: string): Promise<void> {
    const sandbox = this.sandboxes.get(id);
    if (!sandbox) return;
    sandbox.abort.abort();
    this.sandboxes.delete(id);
    await rm(sandbox.dir, { recursive: true, force: true });
  }

  isCapacityError(err: unknown): boolean {
    return err instanceof FakeCapacityError;
  }

  /** Destroys every sandbox and removes the temporary directory. For tests. */
  async dispose(): Promise<void> {
    for (const id of [...this.sandboxes.keys()]) await this.destroy(id);
    if (this.root && !this.options.rootDir) await rm(this.root, { recursive: true, force: true });
    this.root = undefined;
  }
}
