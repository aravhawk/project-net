import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseRunnerConfig } from "./config";
import { makeCreateSession } from "./pi";
import { runShipIt } from "./run";
import { EventSender } from "./sender";

/** The most the run waits at its end for queued events to reach the proxy. */
const FLUSH_TIMEOUT_MS = 20_000;

/** Reads run.json from the path given, or from the home directory when the path is relative and not in the working directory. */
async function readConfig(file: string): Promise<unknown> {
  const candidates = path.isAbsolute(file) ? [file] : [path.resolve(file), path.join(os.homedir(), file)];
  let last: unknown;
  for (const candidate of candidates) {
    try {
      return JSON.parse(await readFile(candidate, "utf8"));
    } catch (err) {
      last = err;
    }
  }
  throw new Error(`Could not read ${file}: ${last instanceof Error ? last.message : String(last)}`);
}

/**
 * `pn-runner <path to run.json>`: runs one builder agent run in the current directory and exits 0 when the app is live
 * and 1 when the run failed (after sending an `error` event when it could). The run token is PN_RUN_TOKEN.
 *
 * Two environment variables exist for tests only: RUNNER_BUILD_COMMAND replaces `npm run build` and RUNNER_INSTALL_COMMAND
 * replaces the install of an edit, so a test project can build without the network.
 */
async function main(): Promise<number> {
  const file = process.argv[2];
  const token = process.env.PN_RUN_TOKEN;
  if (!file) {
    process.stderr.write("usage: pn-runner <path to run.json>\n");
    return 1;
  }
  if (!token) {
    process.stderr.write("pn-runner: PN_RUN_TOKEN is not set\n");
    return 1;
  }

  let config;
  try {
    config = parseRunnerConfig(await readConfig(file));
  } catch (err) {
    process.stderr.write(`pn-runner: ${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }

  const sender = new EventSender({ proxyUrl: config.proxyUrl, token });
  const cwd = process.cwd();
  const stop = async () => {
    sender.push({ kind: "error", message: "The build was stopped before it finished.", retryable: true });
    await sender.flush(FLUSH_TIMEOUT_MS);
    process.exit(1);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);

  const ok = await runShipIt({
    config,
    cwd,
    emit: (event) => sender.push(event),
    createSession: makeCreateSession({ proxyUrl: config.proxyUrl, token, cwd }),
    buildCommand: process.env.RUNNER_BUILD_COMMAND || undefined,
    installCommand: process.env.RUNNER_INSTALL_COMMAND || undefined,
  });
  await sender.flush(FLUSH_TIMEOUT_MS);
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    process.stderr.write(`pn-runner: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
    process.exit(1);
  },
);
