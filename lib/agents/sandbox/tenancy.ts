/**
 * Overflow sharing (docs/agents.md section 7b) as pure builders: they return shell scripts and commands and never run
 * anything. The caller sends them to the sandbox with `exec(id, script, { user: "root" })`. E2B lets the API run as root
 * without sudo, so the model's own commands (which run as a tenant) have no way up.
 *
 * Each tenant is two unprivileged Linux users. The **controller** (`user`) runs the runner: its home (0700) holds the
 * run configuration and the run token, which nothing the project does can read. The **worker** (`worker`) runs everything
 * the project or the model directs (installs, builds, the model's shell commands) and owns the working directory; the
 * controller may use `sudo` to become the worker and nothing else, and the worker can do nothing as the controller. Each
 * tenant also has a port range of its own, an environment that holds only what a process needs to start, and limits: a
 * cgroup v2 group for CPU and memory, a `prlimit` process cap, and a disk quota where the filesystem supports one.
 * Isolation is the shared kernel's, which is weaker than separate VMs; see section 7b.
 */

import { isEnvName, shellJoin, shellQuote } from "./shell";

export const TENANT_SLOTS = [0, 1] as const;
export type TenantSlot = (typeof TENANT_SLOTS)[number];

export const TENANT_PORT_BASE = 3000;
export const TENANT_PORTS_PER_SLOT = 100;

export type TenantLimits = {
  /** CPU quota in percent of one vCPU (100 is one full core). */
  cpuPercent: number;
  memoryMaxMb: number;
  maxProcesses: number;
  maxOpenFiles: number;
  /** Disk quota for the home directory. Best effort: skipped when the filesystem has no quota support. */
  diskQuotaMb: number;
};

/** Two tenants fit one 2 vCPU, 4 GB sandbox: one core and 2 GB each. */
export const DEFAULT_TENANT_LIMITS: TenantLimits = {
  cpuPercent: 100,
  memoryMaxMb: 2048,
  maxProcesses: 512,
  maxOpenFiles: 4096,
  diskQuotaMb: 1536,
};

export type Tenant = {
  id: string;
  /** The controller: runs the runner and holds its credentials. */
  user: string;
  /** The identity that runs project code and the model's commands. It shares a group with the controller, never the reverse. */
  worker: string;
  slot: TenantSlot;
  home: string;
  workerHome: string;
  /** Owned by the worker, writable by the controller through the shared group. */
  workdir: string;
  cgroup: string;
  portStart: number;
  portEnd: number;
  limits: TenantLimits;
};

/** Where the template user keeps its files (see sandbox/template). */
export const TEMPLATE_USER = "user";

/** A read-only copy of the warm npm cache baked into the template. Each tenant gets its own copy, so none can alter another's. */
export const NPM_CACHE_SEED = "/opt/npm-cache-seed";

const TENANT_ID = /^[A-Za-z0-9-]{4,64}$/;
const CGROUP_ROOT = "/sys/fs/cgroup";
/** The `PATH` every tenant command runs with. The template build checks that `node` resolves to Node 24 under it (sandbox/template). */
export const TENANT_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

function assertSlot(slot: number): asserts slot is TenantSlot {
  if (!(TENANT_SLOTS as readonly number[]).includes(slot)) throw new Error(`Tenant slot must be 0 or 1, got ${slot}.`);
}

function assertLimits(limits: TenantLimits) {
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`Tenant limit ${name} must be a positive integer.`);
  }
}

/** Describes one tenant. The user name is derived from the run id, so it is always a valid Linux name. */
export function describeTenant(tenantId: string, slot: number, limits: TenantLimits = DEFAULT_TENANT_LIMITS): Tenant {
  if (!TENANT_ID.test(tenantId)) throw new Error("A tenant id is 4 to 64 letters, digits or hyphens.");
  assertSlot(slot);
  assertLimits(limits);
  const short = tenantId.replaceAll("-", "").toLowerCase().slice(0, 20);
  const user = `t_${short}`;
  const worker = `w_${short}`;
  const portStart = TENANT_PORT_BASE + slot * TENANT_PORTS_PER_SLOT;
  return {
    id: tenantId,
    user,
    worker,
    slot,
    home: `/home/${user}`,
    workerHome: `/home/${worker}`,
    workdir: `/home/${worker}/app`,
    cgroup: `${CGROUP_ROOT}/pn-${user}`,
    portStart,
    portEnd: portStart + TENANT_PORTS_PER_SLOT - 1,
    limits,
  };
}

/**
 * Creates the tenant: the worker (owner of the working directory, with its own copy of the warm npm cache) and the
 * controller (private home, in the worker's group so it can read and write the project, but nobody gets the other way),
 * a sudo rule that lets the controller run commands as the worker and nothing else, a cgroup and a disk quota.
 * Run as root. It fails loudly (`set -e`) if a user already exists, so a slot is never silently shared. With
 * `strictLimits` (a tenant joining a sandbox that is already in use) a limit that cannot be written ends the script with
 * `LIMITS_EXIT_CODE` instead of being skipped; `verifyTenantLimitsScript` then checks that the limits are in effect.
 */
/** The exit code of a strict `addTenantScript` that could not set the tenant's limits, so the caller can tell that from any other failure. */
export const LIMITS_EXIT_CODE = 42;

export function addTenantScript(tenantId: string, slot: number, limits: TenantLimits = DEFAULT_TENANT_LIMITS, options: { strictLimits?: boolean } = {}): string {
  const t = describeTenant(tenantId, slot, limits);
  const cgroup = shellQuote(t.cgroup);
  const write = (value: string | number, file: string) =>
    options.strictLimits ? `  echo ${value} > ${shellQuote(file)} || { echo 'a tenant limit could not be set' >&2; exit ${LIMITS_EXIT_CODE}; }` : `  { echo ${value} > ${shellQuote(file)}; } 2>/dev/null || true`;
  return [
    "set -eu",
    "command -v sudo >/dev/null 2>&1 || { echo 'sudo is not installed, so the controller cannot start commands as the worker' >&2; exit 1; }",
    `useradd --create-home --home-dir ${shellQuote(t.workerHome)} --shell /bin/bash --user-group ${shellQuote(t.worker)}`,
    `useradd --create-home --home-dir ${shellQuote(t.home)} --shell /bin/bash --user-group --groups ${shellQuote(t.worker)} ${shellQuote(t.user)}`,
    `chmod 700 ${shellQuote(t.home)}`,
    `chmod 710 ${shellQuote(t.workerHome)}`,
    `install -d -o ${shellQuote(t.worker)} -g ${shellQuote(t.worker)} -m 2770 ${shellQuote(t.workdir)}`,
    `if [ -d ${shellQuote(NPM_CACHE_SEED)} ]; then cp -a ${shellQuote(NPM_CACHE_SEED)} ${shellQuote(`${t.workerHome}/.npm`)} && chown -R ${shellQuote(`${t.worker}:${t.worker}`)} ${shellQuote(`${t.workerHome}/.npm`)}; fi`,
    `printf '%s\\n%s\\n' ${shellQuote(`Defaults:${t.user} !authenticate`)} ${shellQuote(`${t.user} ALL=(${t.worker}) ALL`)} > ${shellQuote(sudoersPath(t))}`,
    `chmod 0440 ${shellQuote(sudoersPath(t))}`,
    "mount -o remount,hidepid=2 /proc 2>/dev/null || true",
    "grep -Eq 'hidepid=(2|invisible)' /proc/mounts || { echo 'hidepid is not active on /proc, so tenants could see each other processes' >&2; exit 1; }",
    `if [ -w ${shellQuote(`${CGROUP_ROOT}/cgroup.subtree_control`)} ]; then`,
    write("'+cpu +memory +pids'", `${CGROUP_ROOT}/cgroup.subtree_control`),
    options.strictLimits ? `  mkdir -p ${cgroup} || exit ${LIMITS_EXIT_CODE}` : `  mkdir -p ${cgroup}`,
    write(shellQuote(`${t.limits.cpuPercent * 1000} 100000`), `${t.cgroup}/cpu.max`),
    write(t.limits.memoryMaxMb * 1024 * 1024, `${t.cgroup}/memory.max`),
    write(t.limits.memoryMaxMb * 1024 * 1024, `${t.cgroup}/memory.swap.max`),
    write(t.limits.maxProcesses, `${t.cgroup}/pids.max`),
    options.strictLimits ? `else\n  echo 'cgroup controllers cannot be delegated here, so tenant limits would not hold' >&2\n  exit ${LIMITS_EXIT_CODE}\nfi` : "fi",
    `if command -v setquota >/dev/null 2>&1; then setquota -u ${shellQuote(t.worker)} ${t.limits.diskQuotaMb * 1024} ${t.limits.diskQuotaMb * 1024} 0 0 / 2>/dev/null || true; fi`,
    "",
  ].join("\n");
}

/** Where the sudo rule of a tenant lives: one file per controller, so removing the tenant removes exactly its rule. */
export function sudoersPath(tenant: Pick<Tenant, "user">): string {
  return `/etc/sudoers.d/pn-${tenant.user}`;
}

/**
 * Exits 0 only when the tenant's limits are really in effect: the controllers are delegated, the cgroup holds the
 * CPU, memory and process caps it should, and a process can actually be put in it (what the launch wrapper does, and
 * silently skips when it cannot). A sandbox may host a second tenant only after this passes for the first, and the second
 * tenant is placed only if it passes for it too.
 */
export function verifyTenantLimitsScript(tenantId: string, slot: number, limits: TenantLimits = DEFAULT_TENANT_LIMITS): string {
  const t = describeTenant(tenantId, slot, limits);
  const expect = (file: string, value: string) => `[ "$(cat ${shellQuote(`${t.cgroup}/${file}`)} 2>/dev/null)" = ${shellQuote(value)} ] || fail ${shellQuote(file)}`;
  return [
    "set -u",
    'fail() { echo "tenant limit $1 is not in effect" >&2; exit 1; }',
    `for controller in cpu memory pids; do grep -qw "$controller" ${shellQuote(`${CGROUP_ROOT}/cgroup.subtree_control`)} 2>/dev/null || fail "$controller"; done`,
    expect("cpu.max", `${t.limits.cpuPercent * 1000} 100000`),
    expect("memory.max", String(t.limits.memoryMaxMb * 1024 * 1024)),
    expect("pids.max", String(t.limits.maxProcesses)),
    `bash -c ${shellQuote(`echo $$ > ${shellQuote(`${t.cgroup}/cgroup.procs`)} && grep -q ${shellQuote(`pn-${t.user}`)} /proc/self/cgroup`)} 2>/dev/null || fail membership`,
    "",
  ].join("\n");
}


/**
 * Removes the sudo rights of the template user and closes its home to other users. Run as root while building the
 * template, and again on a fresh sandbox if the template cannot be trusted. Idempotent.
 */
export function stripSudoScript(templateUser: string = TEMPLATE_USER): string {
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(templateUser)) throw new Error("Not a valid Linux user name.");
  const user = shellQuote(templateUser);
  return [
    "set -eu",
    `for group in sudo wheel admin; do gpasswd -d ${user} "$group" >/dev/null 2>&1 || true; done`,
    "if [ -d /etc/sudoers.d ]; then find /etc/sudoers.d -type f -exec rm -f {} +; fi",
    `if [ -f /etc/sudoers ]; then sed -i -e "/^[[:space:]]*${templateUser}[[:space:]]/d" -e '/^%sudo/d' -e '/^%wheel/d' -e '/^%admin/d' /etc/sudoers; fi`,
    `chmod 700 "$(getent passwd ${user} | cut -d: -f6)"`,
    `if su -s /bin/sh ${user} -c 'sudo -n true' >/dev/null 2>&1; then echo "sudo still works for ${templateUser}" >&2; exit 1; fi`,
    "",
  ].join("\n");
}

/** Kills everything either user of the tenant owns, then deletes both users, their homes, the sudo rule and the cgroup. Run as root the moment the run ends. */
export function removeTenantScript(tenantId: string, slot: number): string {
  const t = describeTenant(tenantId, slot);
  const user = shellQuote(t.user);
  const worker = shellQuote(t.worker);
  return [
    "set -u",
    `rm -f -- ${shellQuote(sudoersPath(t))}`,
    `for _ in 1 2 3; do pkill -KILL -u ${user} 2>/dev/null || true; pkill -KILL -u ${worker} 2>/dev/null || true; sleep 0.2; done`,
    `rmdir ${shellQuote(t.cgroup)} 2>/dev/null || true`,
    `userdel --remove --force ${user} 2>/dev/null || true`,
    `userdel --remove --force ${worker} 2>/dev/null || true`,
    `rm -rf -- ${shellQuote(t.home)} ${shellQuote(t.workerHome)}`,
    "",
  ].join("\n");
}

/** Where the run token is kept for the tenant: a file in its private home, written by root and readable only by the tenant. */
export function runTokenPath(tenant: Tenant): string {
  return `${tenant.home}/.pn-run-token`;
}

/**
 * The environment a tenant command sees: the few values a process needs to start. Nothing else is inherited
 * (`env -i`), so the sandbox's own variables and the other tenant's token never leak in. The run token is not here:
 * anything in this list is on a command line that every process of the sandbox could list (see runAsTenantCommand).
 */
export function tenantEnv(tenant: Tenant, extra: Record<string, string> = {}): Record<string, string> {
  return {
    HOME: tenant.home,
    USER: tenant.user,
    LOGNAME: tenant.user,
    PATH: TENANT_PATH,
    PN_PORT_START: String(tenant.portStart),
    PN_PORT_END: String(tenant.portEnd),
    PORT: String(tenant.portStart),
    ...extra,
  };
}

/**
 * Wraps `command` so that, started as root, it runs as the tenant in its working directory, inside its cgroup, with its
 * process and file caps and the clean environment. Every dynamic piece is quoted, and `command` is passed to bash as
 * one argument, so nothing in it can alter the wrapper. The command itself runs with the tenant's own rights.
 *
 * The returned string is itself an argument of a root process that lives as long as the command, so it never holds a
 * secret. With `withRunToken` the tenant's shell reads the token from `runTokenPath(tenant)` (written beforehand, mode
 * 0400, owned by the tenant), puts it in `PN_RUN_TOKEN` and deletes the file, so the command sees it only in its
 * environment.
 */
export function runAsTenantCommand(
  tenant: Tenant,
  command: string,
  options: { withRunToken?: boolean; env?: Record<string, string> } = {},
): string {
  const env = tenantEnv(tenant, options.env);
  for (const name of Object.keys(env)) {
    if (!isEnvName(name)) throw new Error(`Not a valid environment variable name: ${name}`);
  }
  const envArgs = Object.entries(env).map(([name, value]) => `${name}=${value}`);
  const launch = shellJoin([
    "prlimit",
    `--nproc=${tenant.limits.maxProcesses}`,
    `--nofile=${tenant.limits.maxOpenFiles}`,
    "--",
    "runuser",
    "-u",
    tenant.user,
    "--",
    "env",
    "-i",
    ...envArgs,
    "/bin/bash",
    "-c",
    `umask 002 && cd ${shellQuote(tenant.workdir)} && ${options.withRunToken ? `export PN_RUN_TOKEN="$(cat ${shellQuote(runTokenPath(tenant))})" && rm -f ${shellQuote(runTokenPath(tenant))} && ` : ""}${command}`,
  ]);
  const joinCgroup = `{ echo $$ > ${shellQuote(`${tenant.cgroup}/cgroup.procs`)}; } 2>/dev/null || true`;
  return shellJoin(["/bin/bash", "-c", `${joinCgroup}; exec ${launch}`]);
}

export type PlacementSandbox = {
  id: string;
  /** When the sandbox's own lifetime ends, in epoch milliseconds. */
  expiresAt: number;
  /** Slots held by running tenants. */
  tenantSlots: readonly number[];
  /** False when the sandbox's tenant limits were not verified to be in effect: it counts as a sandbox but never takes a second tenant. Defaults to true. */
  shareable?: boolean;
};

export type Placement = "new" | { join: string } | "queue";

export const MAX_SANDBOXES = 10;
export const MAX_TENANTS_PER_SANDBOX = 2;
export const MIN_REMAINING_MS = 25 * 60 * 1000;

/**
 * Where a new run goes. A fresh sandbox while there is room and the vendor has not just refused one
 * (`capacityError`); otherwise the emptiest sandbox that still has a free slot and at least `minRemainingMs` of life;
 * otherwise the queue. All sandboxes full means 10 sandboxes with 2 tenants each, so 20 runs at once.
 */
export function planPlacement(input: {
  sandboxes: readonly PlacementSandbox[];
  now: number;
  capacityError?: boolean;
  maxSandboxes?: number;
  maxTenantsPerSandbox?: number;
  minRemainingMs?: number;
}): Placement {
  const maxSandboxes = input.maxSandboxes ?? MAX_SANDBOXES;
  const maxTenants = input.maxTenantsPerSandbox ?? MAX_TENANTS_PER_SANDBOX;
  const minRemainingMs = input.minRemainingMs ?? MIN_REMAINING_MS;
  if (input.sandboxes.length < maxSandboxes && !input.capacityError) return "new";
  const joinable = input.sandboxes
    .filter((s) => s.shareable !== false && s.tenantSlots.length < maxTenants && s.expiresAt - input.now >= minRemainingMs)
    .sort((a, b) => a.tenantSlots.length - b.tenantSlots.length || b.expiresAt - a.expiresAt);
  return joinable.length > 0 ? { join: joinable[0].id } : "queue";
}

/** The lowest slot a joining tenant can take, or null when the sandbox is full. */
export function freeSlot(taken: readonly number[], maxTenants = MAX_TENANTS_PER_SANDBOX): TenantSlot | null {
  return TENANT_SLOTS.slice(0, maxTenants).find((slot) => !taken.includes(slot)) ?? null;
}

export const DEFAULT_MEDIAN_RUN_MS = 12 * 60 * 1000;

/**
 * Milliseconds until a queued run is expected to start, from the median run length. With `capacity` runs going at once,
 * a place frees up about every `median / capacity`, so position `p` waits `p` of those intervals. Rounded up to a whole
 * minute and never below one, because the screen shows minutes.
 */
export function estimateQueueWait(input: { position: number; medianRunMs?: number | null; capacity?: number }): number {
  const capacity = input.capacity ?? MAX_SANDBOXES * MAX_TENANTS_PER_SANDBOX;
  const median = input.medianRunMs && input.medianRunMs > 0 ? input.medianRunMs : DEFAULT_MEDIAN_RUN_MS;
  const position = Math.max(1, Math.floor(input.position));
  const minutes = Math.ceil((position * median) / capacity / 60000);
  return Math.max(1, minutes) * 60000;
}
