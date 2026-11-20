/**
 * The sandbox seam of the builder agents (docs/agents.md section 3). Nothing outside lib/agents/sandbox names a vendor:
 * the app talks to a `SandboxProvider`, chosen by `getSandboxProvider()` in ./index.ts. Free of imports so it can be
 * shared with scripts and tests.
 */

export type SandboxCreateOptions = {
  /** Template name or id. Defaults to the provider's own (E2B_TEMPLATE, `pn-builder`). */
  template?: string;
  /** Advisory. E2B fixes CPU and memory in the template (sandbox/template/build.ts), and a team without resizable templates is refused when a size is sent, so the adapter sends neither. */
  cpuCount?: number;
  memoryMb?: number;
  /** Lifetime of the sandbox. E2B Hobby allows at most one hour. */
  timeoutMs: number;
  /** Environment of every command in the sandbox. Never put secrets here: per-run values go in exec `env`. */
  envs?: Record<string, string>;
  metadata?: Record<string, string>;
};

export type CreatedSandbox = { id: string; expiresAt: Date };

export type ExecOptions = {
  /** Linux user to run as. Tenant commands are started as `root` and drop to the tenant (see ./tenancy.ts). */
  user?: string;
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  background?: boolean;
  onStdout?: (data: string) => void;
  onStderr?: (data: string) => void;
};

export type ExecResult = { exitCode: number; stdout: string; stderr: string };

/** A command started with `background: true`. `wait` resolves when it exits; it never rejects on a non-zero exit. */
export type BackgroundProcess = {
  pid: number;
  wait(): Promise<ExecResult>;
  kill(): Promise<boolean>;
};

export type SandboxFile = { path: string; data: string | Uint8Array };

export type FileOptions = {
  /** Linux user whose permissions and relative paths apply. */
  user?: string;
};

export interface SandboxProvider {
  readonly name: "e2b" | "fake";
  create(options: SandboxCreateOptions): Promise<CreatedSandbox>;
  exec(id: string, command: string, options: ExecOptions & { background: true }): Promise<BackgroundProcess>;
  exec(id: string, command: string, options?: ExecOptions & { background?: false }): Promise<ExecResult>;
  writeFiles(id: string, files: SandboxFile[], options?: FileOptions): Promise<void>;
  readFile(id: string, path: string, options?: FileOptions): Promise<string>;
  readFileBytes(id: string, path: string, options?: FileOptions): Promise<Uint8Array>;
  /** Persists the sandbox and returns an id that `fork` accepts. */
  snapshot(id: string): Promise<string>;
  /** A new running sandbox from a snapshot, with the same egress rules as `create`. */
  fork(snapshotId: string, options: Omit<SandboxCreateOptions, "template">): Promise<CreatedSandbox>;
  /** A URL the member's browser can load for a port inside the sandbox. */
  previewUrl(id: string, port: number): Promise<string>;
  destroy(id: string): Promise<void>;
  /** True when `err` means the vendor has no CPU, RAM or rate budget right now, so the scheduler should try overflow sharing instead of failing. */
  isCapacityError(err: unknown): boolean;
}
