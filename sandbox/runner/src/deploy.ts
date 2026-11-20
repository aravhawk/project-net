import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { retryFetch } from "./http";

/** The limits the apps Worker enforces (cloudflare/member-apps/src/types.ts), checked here first so the message is ours. */
export const MAX_DEPLOY_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_DEPLOY_TOTAL_BYTES = 25 * 1024 * 1024;
export const MAX_DEPLOY_FILES = 500;

export type DeployFile = { path: string; absolute: string; bytes: number };

export class DeployError extends Error {}

/** Every file under `dir`, as slash paths relative to it, sorted. */
export async function listFiles(dir: string): Promise<DeployFile[]> {
  const files: DeployFile[] = [];
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (entry.isFile()) files.push({ path: path.relative(dir, absolute).split(path.sep).join("/"), absolute, bytes: (await stat(absolute)).size });
    }
  };
  await walk(dir);
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

/** Throws a plain `DeployError` when the build is over a limit the Worker would refuse. */
export function checkDeployLimits(files: DeployFile[]): void {
  if (files.length === 0) throw new DeployError("The build produced no files to publish.");
  if (!files.some((f) => f.path === "index.html")) throw new DeployError("The build has no index.html, so there is no page to publish.");
  if (files.length > MAX_DEPLOY_FILES) throw new DeployError(`The build has ${files.length} files and an app can have ${MAX_DEPLOY_FILES}.`);
  const big = files.find((f) => f.bytes > MAX_DEPLOY_FILE_BYTES);
  if (big) throw new DeployError(`${big.path} is over 2 MB, the most one file in an app can be. Make it smaller or leave it out.`);
  const total = files.reduce((sum, f) => sum + f.bytes, 0);
  if (total > MAX_DEPLOY_TOTAL_BYTES) throw new DeployError("The build is over 25 MB in all. Make the images smaller or leave some out.");
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function failure(res: Response, what: string): Promise<DeployError> {
  let message = "";
  try {
    message = ((await res.json()) as { error?: { message?: string } }).error?.message ?? "";
  } catch {
    message = "";
  }
  return new DeployError(`Publishing failed while ${what} (${res.status})${message ? `: ${message}` : "."}`);
}

export type DeployOptions = {
  dir: string;
  appsUrl: string;
  slug: string;
  version: string;
  token: string;
  fetch?: typeof fetch;
  concurrency?: number;
  sleep?: (ms: number) => Promise<void>;
  /** The project's source (a .tar.gz). It is staged for this version before the commit, so the version goes live only with its source. */
  source?: Buffer;
  /** Called after each file with the count so far. */
  onProgress?: (done: number, total: number) => void;
};

export type DeployResult = { files: number; bytes: number; url?: string };

/**
 * Uploads every file of `dir` to `<appsUrl>/_deploy/<slug>/<version>/<path>` (a few at a time, each retried on a network
 * error or a 5xx), stages the source at `<appsUrl>/_source/<slug>/<version>`, then posts the commit with the file count,
 * which is what makes the version live. The commit is the only step that changes what people see, and it names the staged
 * source, so a failure anywhere before it leaves the live app and its saved source exactly as they were.
 */
export async function deployDirectory(o: DeployOptions): Promise<DeployResult> {
  const files = await listFiles(o.dir);
  checkDeployLimits(files);
  const headers = { authorization: `Bearer ${o.token}` };
  const base = `${o.appsUrl}/_deploy/${o.slug}/${o.version}`;
  const queue = [...files];
  let done = 0;
  let failed: DeployError | null = null;

  const worker = async () => {
    for (let file = queue.shift(); file && !failed; file = queue.shift()) {
      try {
        const res = await retryFetch(`${base}/${encodePath(file.path)}`, { method: "PUT", headers, body: new Uint8Array(await readFile(file.absolute)) }, { fetch: o.fetch, sleep: o.sleep });
        if (!res.ok) failed ??= await failure(res, `uploading ${file.path}`);
      } catch (err) {
        failed ??= new DeployError(`Publishing failed while uploading ${file.path}: ${err instanceof Error ? err.message : "the connection dropped"}.`);
      }
      o.onProgress?.(++done, files.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.concurrency ?? 4, files.length) }, worker));
  if (failed) throw failed;

  if (o.source) {
    try {
      const saved = await retryFetch(
        `${o.appsUrl}/_source/${o.slug}/${o.version}`,
        { method: "PUT", headers: { ...headers, "content-type": "application/gzip" }, body: new Uint8Array(o.source) },
        { fetch: o.fetch, sleep: o.sleep },
      );
      if (!saved.ok) throw await failure(saved, "saving the source");
    } catch (err) {
      if (err instanceof DeployError) throw err;
      throw new DeployError(`Publishing failed while saving the source: ${err instanceof Error ? err.message : "the connection dropped"}.`);
    }
  }

  let res: Response;
  try {
    res = await retryFetch(`${base}/commit`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ files: files.length, ...(o.source ? { source: true } : {}) }) }, { fetch: o.fetch, sleep: o.sleep });
  } catch (err) {
    throw new DeployError(`Publishing failed at the last step: ${err instanceof Error ? err.message : "the connection dropped"}.`);
  }
  if (!res.ok) throw await failure(res, "finishing");
  const body = (await res.json().catch(() => ({}))) as { url?: string };
  return { files: files.length, bytes: files.reduce((sum, f) => sum + f.bytes, 0), url: body.url };
}
