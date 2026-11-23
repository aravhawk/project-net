import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_TENANT_LIMITS,
  addTenantScript,
  describeTenant,
  estimateQueueWait,
  freeSlot,
  planPlacement,
  LIMITS_EXIT_CODE,
  removeTenantScript,
  runAsTenantCommand,
  stripSudoScript,
  sudoersPath,
  tenantEnv,
  verifyTenantLimitsScript,
  type PlacementSandbox,
} from "./tenancy";

function bashSyntaxOk(script: string): boolean {
  try {
    execFileSync("bash", ["-n"], { input: script });
    return true;
  } catch {
    return false;
  }
}

describe("describeTenant", () => {
  it("gives each slot its own port range", () => {
    const a = describeTenant("run-0001-abcd", 0);
    const b = describeTenant("run-0001-abcd", 1);
    expect([a.portStart, a.portEnd]).toEqual([3000, 3099]);
    expect([b.portStart, b.portEnd]).toEqual([3100, 3199]);
  });

  it("derives a valid Linux user name and a private home from the run id", () => {
    const t = describeTenant("0F3A-9C2B-AAAA-bbbb-cccc-dddd-eeee-ffff", 0);
    expect(t.user).toMatch(/^[a-z_][a-z0-9_]{0,31}$/);
    expect(t.home).toBe(`/home/${t.user}`);
    expect(t.worker).toMatch(/^[a-z_][a-z0-9_]{0,31}$/);
    expect(t.worker).not.toBe(t.user);
    expect(t.workerHome).toBe(`/home/${t.worker}`);
    expect(t.workdir).toBe(`/home/${t.worker}/app`);
  });

  it("rejects ids and slots that could escape", () => {
    for (const id of ["", "abc", "a b c d", "run;rm -rf /", "../../etc", "run\nid1", "x".repeat(65)]) {
      expect(() => describeTenant(id, 0)).toThrow();
    }
    expect(() => describeTenant("run-0001", 2)).toThrow(/slot/);
    expect(() => describeTenant("run-0001", -1)).toThrow(/slot/);
    expect(() => describeTenant("run-0001", 0, { ...DEFAULT_TENANT_LIMITS, memoryMaxMb: 0 })).toThrow(/memoryMaxMb/);
  });
});

describe("addTenantScript", () => {
  const script = addTenantScript("run-0001-abcd", 1);
  const t = describeTenant("run-0001-abcd", 1);

  it("parses as shell", () => {
    expect(bashSyntaxOk(script)).toBe(true);
  });

  it("fails when /proc is not hidden from other tenants instead of carrying on", () => {
    expect(script).toContain("grep -Eq 'hidepid=(2|invisible)' /proc/mounts ||");
    expect(script).toMatch(/hidepid is not active[^\n]*exit 1/);
    expect(bashSyntaxOk(script)).toBe(true);
  });

  it("creates a controller with a private home and a worker that owns the project, never the other way round", () => {
    expect(script).toContain("set -eu");
    expect(script).toContain(`useradd --create-home --home-dir '${t.workerHome}' --shell /bin/bash --user-group '${t.worker}'`);
    expect(script).toContain(`useradd --create-home --home-dir '${t.home}' --shell /bin/bash --user-group --groups '${t.worker}' '${t.user}'`);
    expect(script).toContain(`chmod 700 '${t.home}'`);
    expect(script).toContain(`install -d -o '${t.worker}' -g '${t.worker}' -m 2770 '${t.workdir}'`);
    expect(script).not.toMatch(/wheel|admin/);
  });

  it("lets the controller become the worker through sudo and nothing else", () => {
    expect(script).toContain(`printf '%s\\n%s\\n' 'Defaults:${t.user} !authenticate' '${t.user} ALL=(${t.worker}) ALL' > '${sudoersPath(t)}'`);
    expect(script).toContain(`chmod 0440 '${sudoersPath(t)}'`);
    expect(script).not.toContain("ALL=(ALL)");
    expect(script).not.toContain("ALL=(root)");
  });

  it("gives the tenant its own copy of the warm npm cache, owned by the tenant", () => {
    expect(script).toContain(`cp -a '/opt/npm-cache-seed' '${t.workerHome}/.npm' && chown -R '${t.worker}:${t.worker}' '${t.workerHome}/.npm'`);
  });

  it("sets CPU, memory, process and disk limits from the limits given", () => {
    expect(script).toContain("echo '100000 100000' > '/sys/fs/cgroup/pn-" + t.user + "/cpu.max'");
    expect(script).toContain(`echo ${2048 * 1024 * 1024} > '${t.cgroup}/memory.max'`);
    expect(script).toContain(`echo 512 > '${t.cgroup}/pids.max'`);
    expect(script).toContain(`setquota -u '${t.worker}' ${1536 * 1024} ${1536 * 1024} 0 0 /`);
    const smaller = addTenantScript("run-0001-abcd", 0, { ...DEFAULT_TENANT_LIMITS, cpuPercent: 50, memoryMaxMb: 1024 });
    expect(smaller).toContain("echo '50000 100000'");
    expect(smaller).toContain(`echo ${1024 * 1024 * 1024} >`);
  });

  it("refuses a tenant id that is not plain", () => {
    expect(() => addTenantScript("x'; reboot; '", 0)).toThrow();
  });
});

describe("addTenantScript with strict limits (a tenant joining a used sandbox)", () => {
  const strict = addTenantScript("run-0001-abcd", 1, DEFAULT_TENANT_LIMITS, { strictLimits: true });
  const t = describeTenant("run-0001-abcd", 1);

  it("parses as shell and ends with the limits code instead of skipping a limit it cannot set", () => {
    expect(bashSyntaxOk(strict)).toBe(true);
    expect(strict).toContain(`echo ${2048 * 1024 * 1024} > '${t.cgroup}/memory.max' || { echo 'a tenant limit could not be set' >&2; exit ${LIMITS_EXIT_CODE}; }`);
    expect(strict).toContain(`exit ${LIMITS_EXIT_CODE}\nfi`);
    expect(strict).not.toMatch(/memory\.max'; \} 2>\/dev\/null \|\| true/);
  });

  it("is the best effort script when strict mode is not asked for", () => {
    expect(addTenantScript("run-0001-abcd", 1)).toContain(`{ echo ${2048 * 1024 * 1024} > '${t.cgroup}/memory.max'; } 2>/dev/null || true`);
  });
});

describe("verifyTenantLimitsScript", () => {
  const t = describeTenant("run-0001-abcd", 0);
  const script = verifyTenantLimitsScript("run-0001-abcd", 0);

  it("parses as shell and checks every limit that must be in effect, plus joining the cgroup", () => {
    expect(bashSyntaxOk(script)).toBe(true);
    expect(script).toContain("cgroup.subtree_control");
    expect(script).toContain(`cat '${t.cgroup}/cpu.max'`);
    expect(script).toContain(`cat '${t.cgroup}/memory.max'`);
    expect(script).toContain(`cat '${t.cgroup}/pids.max'`);
    expect(script).toContain("fail membership");
  });

  it("exits nonzero on a machine without that cgroup", () => {
    expect(() => execFileSync("bash", ["-c", script], { stdio: "pipe" })).toThrow();
  });
});

describe("stripSudoScript", () => {
  it("parses as shell and removes every sudo grant", () => {
    const script = stripSudoScript("user");
    expect(bashSyntaxOk(script)).toBe(true);
    expect(script).toContain("gpasswd -d 'user'");
    expect(script).toContain("/etc/sudoers.d");
    expect(script).toContain("/etc/sudoers");
    expect(script).toContain("chmod 700");
    expect(script).toContain("sudo -n true");
  });

  it("refuses a name that is not a Linux user", () => {
    expect(() => stripSudoScript("user; rm -rf /")).toThrow();
    expect(() => stripSudoScript("")).toThrow();
  });
});

describe("removeTenantScript", () => {
  it("kills processes, then removes the user, home and cgroup", () => {
    const t = describeTenant("run-0001-abcd", 0);
    const script = removeTenantScript("run-0001-abcd", 0);
    expect(bashSyntaxOk(script)).toBe(true);
    expect(script.indexOf("pkill -KILL")).toBeLessThan(script.indexOf("userdel"));
    expect(script).toContain(`userdel --remove --force '${t.user}'`);
    expect(script).toContain(`userdel --remove --force '${t.worker}'`);
    expect(script).toContain(`pkill -KILL -u '${t.worker}'`);
    expect(script).toContain(`rm -f -- '${sudoersPath(t)}'`);
    expect(script).toContain(`rm -rf -- '${t.home}' '${t.workerHome}'`);
    expect(script).toContain(`rmdir '${t.cgroup}'`);
  });
});

describe("tenantEnv", () => {
  it("holds the basics and no secret, the run token least of all", () => {
    const t = describeTenant("run-0001-abcd", 1);
    const env = tenantEnv(t);
    expect(Object.keys(env).sort()).toEqual(["HOME", "LOGNAME", "PATH", "PN_PORT_END", "PN_PORT_START", "PORT", "USER"].sort());
    expect(env.PORT).toBe("3100");
  });
});

describe("runAsTenantCommand", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "pn-shims-"));
    for (const name of ["prlimit"]) {
      const file = path.join(dir, name);
      writeFileSync(file, '#!/bin/sh\nprintf "%s\\0" "$@"\n');
      chmodSync(file, 0o755);
    }
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const tenant = describeTenant("run-0001-abcd", 0);

  function argvOf(wrapped: string): string[] {
    const out = execFileSync("bash", ["-c", wrapped], {
      env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
      cwd: dir,
      encoding: "utf8",
    });
    return out.split("\0").slice(0, -1);
  }

  it("runs as the tenant, from its working directory, with a cleared environment", () => {
    const argv = argvOf(runAsTenantCommand(tenant, "npm install"));
    expect(argv.slice(0, 9)).toEqual([
      "--nproc=512",
      "--nofile=4096",
      "--",
      "runuser",
      "-u",
      tenant.user,
      "--",
      "env",
      "-i",
    ]);
    expect(argv.slice(-3)).toEqual(["/bin/bash", "-c", `umask 002 && cd '${tenant.workdir}' && npm install`]);
    const env = argv.slice(9, -3);
    expect(env.some((entry) => entry.startsWith("PN_RUN_TOKEN"))).toBe(false);
    expect(env).toContain(`HOME=${tenant.home}`);
    expect(env.every((entry) => /^[A-Z_]+=/.test(entry))).toBe(true);
  });

  it("keeps a hostile command and hostile values inside single arguments", () => {
    const evil = "x'; touch pwned; echo '";
    const argv = argvOf(runAsTenantCommand(tenant, evil, { env: { EXTRA: "a b; touch pwned" } }));
    expect(argv.at(-1)).toBe(`umask 002 && cd '${tenant.workdir}' && ${evil}`);
    expect(argv).toContain("EXTRA=a b; touch pwned");
    expect(existsSync(path.join(dir, "pwned"))).toBe(false);
  });

  it("reads the run token from its private file inside the tenant's shell, never from the command line", () => {
    const wrapped = runAsTenantCommand(tenant, "pn-runner run.json", { withRunToken: true });
    const file = `${tenant.home}/.pn-run-token`;
    const argv = argvOf(wrapped);
    expect(argv.at(-1)).toBe(`umask 002 && cd '${tenant.workdir}' && export PN_RUN_TOKEN="$(cat '${file}')" && rm -f '${file}' && pn-runner run.json`);
    expect(wrapped).not.toContain("v1.run");
    expect(argv.slice(9, -3).some((entry) => entry.startsWith("PN_RUN_TOKEN"))).toBe(false);
  });

  it("refuses an environment name that could inject", () => {
    expect(() => runAsTenantCommand(tenant, "ls", { env: { "A=B; touch pwned #": "x" } })).toThrow(
      /environment variable name/,
    );
  });
});

describe("planPlacement and unverified limits", () => {
  const now = 1_000_000;
  const box = (id: string, shareable?: boolean): PlacementSandbox => ({ id, expiresAt: now + 55 * 60_000, tenantSlots: [0], shareable });

  it("never joins a sandbox whose limits are not verified, and queues instead", () => {
    expect(planPlacement({ sandboxes: [box("a", false)], now, capacityError: true })).toBe("queue");
    expect(planPlacement({ sandboxes: [box("a", false), box("b", true)], now, capacityError: true })).toEqual({ join: "b" });
    expect(planPlacement({ sandboxes: [box("a")], now, capacityError: true })).toEqual({ join: "a" });
  });

  it("still counts an unshareable sandbox against the sandbox limit", () => {
    expect(planPlacement({ sandboxes: [box("a", false)], now, maxSandboxes: 1 })).toBe("queue");
  });
});

describe("planPlacement", () => {
  const now = 1_000_000_000_000;
  const min = 60_000;
  const box = (id: string, slots: number[], minutesLeft: number): PlacementSandbox => ({
    id,
    tenantSlots: slots,
    expiresAt: now + minutesLeft * min,
  });
  const full = (count: number, minutesLeft = 50) =>
    Array.from({ length: count }, (_, i) => box(`sb${i}`, [0], minutesLeft));

  it("opens a new sandbox while there is room", () => {
    expect(planPlacement({ sandboxes: [], now })).toBe("new");
    expect(planPlacement({ sandboxes: full(9), now })).toBe("new");
  });

  it("joins the emptiest sandbox once all ten are busy", () => {
    const sandboxes = [...full(9), box("sb9", [0, 1], 50)];
    expect(planPlacement({ sandboxes, now })).toEqual({ join: "sb0" });
  });

  it("prefers the sandbox with the most life left among equally empty ones", () => {
    const sandboxes = [...full(8, 30), box("long", [1], 55), box("short", [0], 40)];
    expect(planPlacement({ sandboxes, now })).toEqual({ join: "long" });
  });

  it("joins, rather than opening a new sandbox, when the vendor just refused one", () => {
    expect(planPlacement({ sandboxes: full(3), now, capacityError: true })).toEqual({ join: "sb0" });
  });

  it("queues when capacity is refused and nothing can be joined", () => {
    expect(planPlacement({ sandboxes: [], now, capacityError: true })).toBe("queue");
  });

  it("does not join a sandbox with under 25 minutes left", () => {
    const sandboxes = full(10, 24);
    expect(planPlacement({ sandboxes, now })).toBe("queue");
    expect(planPlacement({ sandboxes: full(10, 25), now })).toEqual({ join: "sb0" });
  });

  it("does not join a sandbox whose two slots are taken", () => {
    const sandboxes = Array.from({ length: 10 }, (_, i) => box(`sb${i}`, [0, 1], 50));
    expect(planPlacement({ sandboxes, now })).toBe("queue");
  });

  it("caps concurrent runs at 20 and queues the 21st", () => {
    const twenty = Array.from({ length: 10 }, (_, i) => box(`sb${i}`, [0, 1], 50));
    expect(planPlacement({ sandboxes: twenty, now })).toBe("queue");
    const nineteen = [...twenty.slice(0, 9), box("sb9", [0], 50)];
    expect(planPlacement({ sandboxes: nineteen, now })).toEqual({ join: "sb9" });
  });

  it("honours custom limits", () => {
    expect(planPlacement({ sandboxes: full(2), now, maxSandboxes: 2, maxTenantsPerSandbox: 1 })).toBe("queue");
    expect(planPlacement({ sandboxes: full(2), now, maxSandboxes: 2, maxTenantsPerSandbox: 3 })).toEqual({ join: "sb0" });
  });
});

describe("freeSlot", () => {
  it("returns the lowest free slot or null", () => {
    expect(freeSlot([])).toBe(0);
    expect(freeSlot([0])).toBe(1);
    expect(freeSlot([1])).toBe(0);
    expect(freeSlot([0, 1])).toBeNull();
  });
});

describe("estimateQueueWait", () => {
  const min = 60_000;
  it("falls back to a 12 minute median", () => {
    expect(estimateQueueWait({ position: 1 })).toBe(1 * min);
    expect(estimateQueueWait({ position: 20, medianRunMs: null })).toBe(12 * min);
  });

  it("scales with position and the median run length", () => {
    expect(estimateQueueWait({ position: 10, medianRunMs: 10 * min })).toBe(5 * min);
    expect(estimateQueueWait({ position: 40, medianRunMs: 10 * min })).toBe(20 * min);
  });

  it("rounds up to a whole minute and never below one", () => {
    expect(estimateQueueWait({ position: 1, medianRunMs: 1000 })).toBe(min);
    expect(estimateQueueWait({ position: 3, medianRunMs: 7 * min })).toBe(2 * min);
  });

  it("treats a bad position or median as the defaults", () => {
    expect(estimateQueueWait({ position: 0, medianRunMs: 0 })).toBe(1 * min);
    expect(estimateQueueWait({ position: -5, medianRunMs: -1 })).toBe(1 * min);
  });
});
