import { shellJoin, shellQuote } from "../../../lib/agents/sandbox/shell";
import { memberEnv } from "./env";
import { runCommand, type CommandRunner } from "./exec";

/** Where the tenant's worker identity lives (lib/agents/sandbox/tenancy.ts `describeTenant`). */
export const workerHome = (user: string) => `/home/${user}`;

export type Worker = {
  /** Runs a command as the worker: project code, installs, builds and the model's shell commands. */
  exec: CommandRunner;
  /** Kills every process the worker owns, so nothing it started outlives the step that started it. */
  killAll: () => Promise<void>;
};

/**
 * The controller (this process) holds the run credentials; project code must never run as it. A tenant has a second,
 * unprivileged identity, the worker, and a sudo rule that lets the controller become the worker and nothing else
 * (tenancy.ts). Commands run through `sudo -u <worker>` with an environment built from the allowlist in ./env.ts and the
 * worker's own HOME, so neither the run token in this process's environment nor anything in the controller's home is
 * in reach. The worker's processes are owned by another user, so they are killed through the same rule (`kill -KILL -1`),
 * not with a signal from here.
 */
export function createWorker(user: string, base: CommandRunner = runCommand): Worker {
  const killAll = async () => {
    await base(shellJoin(["sudo", "-n", "-u", user, "--", "kill", "-KILL", "-1"]), { cwd: "/", env: memberEnv(), timeoutMs: 10_000 }).catch(() => undefined);
  };
  const exec: CommandRunner = async (command, options) => {
    const env = { ...(options.env ?? memberEnv()), HOME: workerHome(user) };
    const envArgs = Object.entries(env).flatMap(([name, value]) => (value === undefined ? [] : [`${name}=${value}`]));
    const wrapped = shellJoin(["sudo", "-n", "-u", user, "-H", "--", "env", "-i", ...envArgs, "bash", "-c", `umask 002 && cd ${shellQuote(options.cwd)} && ${command}`]);
    let timedOut = false;
    const stop = () => void killAll();
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          stop();
        }, options.timeoutMs)
      : null;
    options.signal?.addEventListener("abort", stop, { once: true });
    try {
      const result = await base(wrapped, { cwd: options.cwd, env: memberEnv(), onOutput: options.onOutput });
      return { ...result, timedOut: result.timedOut || timedOut };
    } finally {
      if (timer) clearTimeout(timer);
      options.signal?.removeEventListener("abort", stop);
    }
  };
  return { exec, killAll };
}
