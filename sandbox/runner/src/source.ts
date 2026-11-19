import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { retryFetch } from "./http";

export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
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
  const pack = async (skipLockfiles: boolean) => {
    const args = ["-czf", "-", ...EXCLUDES.map((e) => `--exclude=${e}`), ...(skipLockfiles ? LOCKFILES.map((f) => `--exclude=./${f}`) : []), "-C", dir, "."];
    const { code, stdout, stderr } = await run("tar", args);
    if (code !== 0) throw new Error(`Packing the project failed: ${stderr.trim().slice(0, 300)}`);
    return stdout;
  };
  const full = await pack(false);
  if (full.byteLength <= maxBytes) return { bytes: full, droppedLockfiles: false };
  const slim = await pack(true);
  if (slim.byteLength > maxBytes) throw new SourceTooLargeError();
  return { bytes: slim, droppedLockfiles: true };
}

/** Unpacks a source tarball into `dir`. Absolute paths, `..` and links are refused, since the tarball came from another run. */
export async function extractSourceTarball(bytes: Buffer, dir: string): Promise<void> {
  const scratch = await mkdtemp(path.join(tmpdir(), "pn-source-"));
  const file = path.join(scratch, "source.tgz");
  try {
    await writeFile(file, bytes);
    const listing = await run("tar", ["-tvzf", file]);
    if (listing.code !== 0) throw new Error("The saved source could not be read.");
    for (const line of listing.stdout.toString().split("\n").filter(Boolean)) {
      const type = line[0];
      const name = line.replace(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+\s?/, "");
      if (type !== "-" && type !== "d") throw new Error("The saved source holds a link or a special file, which is not allowed.");
      if (path.isAbsolute(name) || name.split("/").includes("..")) throw new Error("The saved source holds a path outside the project.");
    }
    const extract = await run("tar", ["-xzf", file, "-C", dir, "--no-same-owner", "--no-same-permissions"]);
    if (extract.code !== 0) throw new Error(`Unpacking the saved source failed: ${extract.stderr.trim().slice(0, 300)}`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function downloadSource(options: { appsUrl: string; slug: string; token: string; fetch?: typeof fetch }): Promise<Buffer> {
  const res = await retryFetch(`${options.appsUrl}/_source/${options.slug}`, { headers: { authorization: `Bearer ${options.token}` } }, { fetch: options.fetch });
  if (res.status === 404) throw new Error("The source of the app to change is not saved, so it cannot be edited.");
  if (!res.ok) throw new Error(`Downloading the source failed (${res.status}).`);
  return Buffer.from(await res.arrayBuffer());
}

export async function uploadSource(options: { appsUrl: string; slug: string; token: string; bytes: Buffer; fetch?: typeof fetch }): Promise<void> {
  const res = await retryFetch(
    `${options.appsUrl}/_source/${options.slug}`,
    { method: "PUT", headers: { authorization: `Bearer ${options.token}`, "content-type": "application/gzip" }, body: new Uint8Array(options.bytes) },
    { fetch: options.fetch },
  );
  if (res.status !== 204 && !res.ok) throw new Error(`Saving the source failed (${res.status}).`);
}

