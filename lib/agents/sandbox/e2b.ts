import { ALL_TRAFFIC, CommandExitError, RateLimitError, Sandbox, SandboxError, ServiceBusyError } from "e2b";
import { buildEgressAllowlist, buildHostsEntries } from "./egress";
import { shellJoin } from "./shell";
import type {
  BackgroundProcess,
  CreatedSandbox,
  ExecOptions,
  ExecResult,
  FileOptions,
  SandboxCreateOptions,
  SandboxFile,
  SandboxProvider,
} from "./types";

export const DEFAULT_E2B_TEMPLATE = "pn-builder";

export type E2BProviderConfig = {
  apiKey: string;
  /** Template name. Defaults to `pn-builder` (sandbox/template). */
  template?: string;
  /** LLM_PROXY_URL: its host joins the egress allowlist. */
  proxyUrl?: string;
  /** APPS_WORKER_URL: its host joins the egress allowlist. */
  appsWorkerUrl?: string;
};

const CAPACITY_MESSAGE =
  /rate.?limit|too many (requests|sandboxes)|concurrent|(cpu|ram|memory|vcpu)[^.]{0,40}(limit|quota|exceed|unavailable)|(limit|quota|exceed)[^.]{0,40}(cpu|ram|memory|vcpu|sandboxes)|not enough (cpu|ram|memory|capacity|resources)/i;

/**
 * The E2B adapter. It holds no connection of its own: every call reaches the sandbox by id (`Sandbox.connect`), because
 * the app runs in short lived serverless functions that cannot keep an object between requests. Instances created or
 * connected in this process are reused until the sandbox is destroyed.
 *
 * Egress is closed to everything except the allowlist in ./egress.ts (`denyOut` of all traffic, `allowOut` the hosts,
 * and `dnsServers: []` so the default open resolver 8.8.8.8 is not reachable). E2B matches allowed domains by name, but
 * programs still have to look the name up, and with no resolver nothing resolves: every new sandbox gets its allowed hosts
 * pinned in /etc/hosts (`pinHosts`) before it is handed out.
 */
export class E2BSandboxProvider implements SandboxProvider {
  readonly name = "e2b" as const;
  private readonly open = new Map<string, Sandbox>();

  constructor(private readonly config: E2BProviderConfig) {}

  private sandboxOptions(options: Omit<SandboxCreateOptions, "template">) {
    return {
      apiKey: this.config.apiKey,
      timeoutMs: options.timeoutMs,
      envs: options.envs,
      metadata: options.metadata,
      allowPublicTraffic: true,
      network: {
        allowOut: buildEgressAllowlist(this.config),
        denyOut: [ALL_TRAFFIC],
        dnsServers: [],
      },
    };
  }

  /** Makes the allowed hosts resolvable. A sandbox that cannot be set up is destroyed, so it is not left running unused. */
  private async created(sandbox: Sandbox, timeoutMs: number): Promise<CreatedSandbox> {
    try {
      await sandbox.commands.run(String.raw`printf '%s\n' ${shellJoin(buildHostsEntries(this.config))} >> /etc/hosts`, { user: "root", timeoutMs: 15_000 });
    } catch (err) {
      await Sandbox.kill(sandbox.sandboxId, { apiKey: this.config.apiKey }).catch(() => undefined);
      throw err;
    }
    this.open.set(sandbox.sandboxId, sandbox);
    return { id: sandbox.sandboxId, expiresAt: new Date(Date.now() + timeoutMs) };
  }

  private async get(id: string): Promise<Sandbox> {
    const known = this.open.get(id);
    if (known) return known;
    const sandbox = await Sandbox.connect(id, { apiKey: this.config.apiKey });
    this.open.set(id, sandbox);
    return sandbox;
  }

  async create(options: SandboxCreateOptions): Promise<CreatedSandbox> {
    const template = options.template ?? this.config.template ?? DEFAULT_E2B_TEMPLATE;
    const sandbox = await Sandbox.create(template, this.sandboxOptions(options));
    return await this.created(sandbox, options.timeoutMs);
  }

  exec(id: string, command: string, options: ExecOptions & { background: true }): Promise<BackgroundProcess>;
  exec(id: string, command: string, options?: ExecOptions & { background?: false }): Promise<ExecResult>;
  async exec(id: string, command: string, options: ExecOptions = {}): Promise<ExecResult | BackgroundProcess> {
    const sandbox = await this.get(id);
    const run = {
      user: options.user,
      cwd: options.cwd,
      envs: options.env,
      timeoutMs: options.timeoutMs,
      onStdout: options.onStdout,
      onStderr: options.onStderr,
    };
    if (!options.background) return settle(sandbox.commands.run(command, run));
    const handle = await sandbox.commands.run(command, { ...run, background: true });
    return {
      pid: handle.pid,
      wait: () => settle(handle.wait()),
      kill: () => handle.kill(),
    };
  }

  async writeFiles(id: string, files: SandboxFile[], options: FileOptions = {}): Promise<void> {
    const sandbox = await this.get(id);
    await sandbox.files.write(
      files.map((file) => ({ path: file.path, data: file.data })),
      { user: options.user },
    );
  }

  async readFile(id: string, path: string, options: FileOptions = {}): Promise<string> {
    const sandbox = await this.get(id);
    return sandbox.files.read(path, { format: "text", user: options.user });
  }

  async readFileBytes(id: string, path: string, options: FileOptions = {}): Promise<Uint8Array> {
    const sandbox = await this.get(id);
    return sandbox.files.read(path, { format: "bytes", user: options.user });
  }

  async snapshot(id: string): Promise<string> {
    const snapshot = await Sandbox.createSnapshot(id, { apiKey: this.config.apiKey });
    return snapshot.snapshotId;
  }

  async fork(snapshotId: string, options: Omit<SandboxCreateOptions, "template">): Promise<CreatedSandbox> {
    const sandbox = await Sandbox.create(snapshotId, this.sandboxOptions(options));
    return await this.created(sandbox, options.timeoutMs);
  }

  async previewUrl(id: string, port: number): Promise<string> {
    const sandbox = await this.get(id);
    return `https://${sandbox.getHost(port)}`;
  }

  async destroy(id: string): Promise<void> {
    this.open.delete(id);
    await Sandbox.kill(id, { apiKey: this.config.apiKey });
  }

  isCapacityError(err: unknown): boolean {
    if (err instanceof RateLimitError || err instanceof ServiceBusyError) return true;
    if (err instanceof SandboxError && (err.statusCode === 429 || err.statusCode === 503)) return true;
    return err instanceof Error && CAPACITY_MESSAGE.test(err.message);
  }
}

/** E2B rejects with `CommandExitError` on a non-zero exit; callers of `exec` get the exit code instead. */
async function settle(pending: Promise<{ exitCode: number; stdout: string; stderr: string }>): Promise<ExecResult> {
  try {
    const { exitCode, stdout, stderr } = await pending;
    return { exitCode, stdout, stderr };
  } catch (err) {
    if (err instanceof CommandExitError) return { exitCode: err.exitCode, stdout: err.stdout, stderr: err.stderr };
    throw err;
  }
}
