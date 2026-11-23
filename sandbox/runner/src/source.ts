import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { retryFetch } from "./http";

export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
/** What a saved source may unpack to: far more than a project without installed packages needs, far less than a disk. */
export const MAX_SOURCE_ENTRIES = 20_000;
export const MAX_SOURCE_EXPANDED_BYTES = 150 * 1024 * 1024;
export const LOCKFILES = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];

/** What leaves the tarball: installed packages, build output and git history. */
const EXCLUDES = ["node_modules", ".git", "./dist", "./_pn"];

function run(command: string, args: string[], options: { cwd?: string } = {}): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(out), stderr: err }));
  });
}

/**
 * Runs `tar` and keeps its output only while it stays within `maxBytes`: the moment it passes the limit the process is
 * killed and `null` is returned, so a large project is never held in memory just to be told it is too large.
 */
function runLimited(args: string[], maxBytes: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", args, { stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let over = false;
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size > maxBytes) {
        over = true;
        child.kill("SIGKILL");
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => (err += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (over) return resolve(null);
      if (code !== 0) return reject(new Error(`Packing the project failed: ${err.trim().slice(0, 300)}`));
      resolve(Buffer.concat(out));
    });
  });
}

export class SourceTooLargeError extends Error {
  constructor() {
    super("The project is over 5 MB without installed packages, so it cannot be saved for edits. Remove large files and try again.");
  }
}

/**
 * Packs the project (everything except node_modules, dist and .git) into a .tar.gz. When it is over 5 MB the lockfiles are
 * dropped and it is packed again; if it is still over, it throws `SourceTooLargeError`.
 */
export async function buildSourceTarball(dir: string, maxBytes = MAX_SOURCE_BYTES): Promise<{ bytes: Buffer; droppedLockfiles: boolean }> {
  const pack = (skipLockfiles: boolean) => runLimited(["-czf", "-", ...EXCLUDES.map((e) => `--exclude=${e}`), ...(skipLockfiles ? LOCKFILES.map((f) => `--exclude=./${f}`) : []), "-C", dir, "."], maxBytes);
  const full = await pack(false);
  if (full) return { bytes: full, droppedLockfiles: false };
  const slim = await pack(true);
  if (!slim) throw new SourceTooLargeError();
  return { bytes: slim, droppedLockfiles: true };
}

/** Unpacks a source tarball into `dir`. Absolute paths, `..` and links are refused, since the tarball came from another run. */
export async function extractSourceTarball(bytes: Buffer, dir: string, limits: { entries?: number; expandedBytes?: number } = {}): Promise<void> {
  const maxEntries = limits.entries ?? MAX_SOURCE_ENTRIES;
  const maxExpanded = limits.expandedBytes ?? MAX_SOURCE_EXPANDED_BYTES;
  const scratch = await mkdtemp(path.join(tmpdir(), "pn-source-"));
  const file = path.join(scratch, "source.tgz");
  try {
    await writeFile(file, bytes);
    await inspectListing(file, maxEntries, maxExpanded);
    const extract = await run("tar", ["-xzf", file, "-C", dir, "--no-same-owner", "--no-same-permissions"]);
    if (extract.code !== 0) throw new Error(`Unpacking the saved source failed: ${extract.stderr.trim().slice(0, 300)}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/**
 * Reads the listing as `tar` writes it, line by line, and stops the process at the first problem: a link or special file, a
 * path outside the project, more entries than `maxEntries`, or a total of file sizes (which the archive cannot exceed when it
 * is unpacked) over `maxExpanded`. The listing is never held whole, so a small archive of a million empty files costs no memory.
 */
function inspectListing(file: string, maxEntries: number, maxExpanded: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("tar", ["-tvzf", file], { stdio: ["ignore", "pipe", "pipe"] });
    let rest = "";
    let entries = 0;
    let expanded = 0;
    let problem: Error | null = null;
    const fail = (message: string) => {
      problem ??= new Error(message);
      child.kill("SIGKILL");
    };
    const check = (line: string) => {
      if (!line || problem) return;
      const match = /^(\S)\S*\s+\S+\s+(\d+)\s+\S+\s+\S+\s?(.*)$/.exec(line);
      if (!match) return fail("The saved source could not be read.");
      const [, type, size, name] = match;
      if (type !== "-" && type !== "d") return fail("The saved source holds a link or a special file, which is not allowed.");
      if (path.isAbsolute(name) || name.split("/").includes("..")) return fail("The saved source holds a path outside the project.");
      if (++entries > maxEntries) return fail("The saved source holds more files than an app can have.");
      expanded += Number(size);
      if (expanded > maxExpanded) fail("The saved source unpacks to far more than an app can be.");
    };
    child.stdout.on("data", (chunk: Buffer) => {
      rest += chunk.toString();
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) check(line);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      check(rest);
      if (problem) return reject(problem);
      if (code !== 0) return reject(new Error("The saved source could not be read."));
      resolve();
    });
  });
}

export async function downloadSource(options: { appsUrl: string; slug: string; token: string; fetch?: typeof fetch }): Promise<Buffer> {
  const res = await retryFetch(`${options.appsUrl}/_source/${options.slug}`, { headers: { authorization: `Bearer ${options.token}` } }, { fetch: options.fetch });
  if (res.status === 404) throw new Error("The source of the app to change is not saved, so it cannot be edited.");
  if (!res.ok) throw new Error(`Downloading the source failed (${res.status}).`);
  const tooBig = () => new Error("The saved source is larger than an app's source may be.");
  if (Number(res.headers.get("content-length") ?? 0) > MAX_SOURCE_BYTES) throw tooBig();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
    size += part.value.byteLength;
    if (size > MAX_SOURCE_BYTES) {
      await reader?.cancel();
      throw tooBig();
    }
    chunks.push(part.value);
  }
  return Buffer.concat(chunks);
}
