import { spawn } from "node:child_process";

export type CommandResult = { code: number; output: string; timedOut: boolean };

export type CommandOptions = {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  onOutput?: (text: string) => void;
  timeoutMs?: number;
  signal?: AbortSignal;
};

/** How much output a result keeps: the end of it, which is where a failure says why. */
const KEEP_CHARS = 32 * 1024;

export type CommandRunner = (command: string, options: CommandOptions) => Promise<CommandResult>;

/** Runs a shell command in its own process group, streams its output, and kills the whole group on a timeout or an abort. */
export const runCommand: CommandRunner = (command, options) =>
  new Promise((resolve) => {
    const child = spawn("bash", ["-c", command], { cwd: options.cwd, env: options.env ?? process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let timedOut = false;
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      output = (output + text).slice(-KEEP_CHARS);
      options.onOutput?.(text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);

    const kill = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // the group is already gone
      }
    };
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          kill();
        }, options.timeoutMs)
      : null;
    options.signal?.addEventListener("abort", kill, { once: true });

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 127, output: `${output}${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? 1, output, timedOut });
    });
  });
