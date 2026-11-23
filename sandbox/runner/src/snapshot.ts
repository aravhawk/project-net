import { constants } from "node:fs";
import { lstat, mkdir, open, readdir } from "node:fs/promises";
import path from "node:path";

/** Build output that holds a link or another kind of special file, which a copy for people to download must never follow. */
export class LinkedOutputError extends Error {}

/** More than any deploy accepts (500 files, 25 MB), so only a runaway build trips it; the deploy limits give the friendly message. */
const MAX_SNAPSHOT_FILES = 5_000;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

const NOFOLLOW = constants.O_RDONLY | constants.O_NOFOLLOW;

/**
 * Every link or special file under `dir` (slash paths), without following anything. The build is told about these so it
 * can write real files instead.
 */
export async function findLinks(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (current: string) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const absolute = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(absolute);
      else if (!entry.isFile()) found.push(path.relative(dir, absolute).split(path.sep).join("/"));
    }
  };
  const root = await lstat(dir);
  if (!root.isDirectory()) return ["."];
  await walk(dir);
  return found;
}

/**
 * Copies the regular files of a build output into `dest`, a folder only the runner can read, and nothing else: the root and
 * every entry are checked with `lstat`, every file is opened with O_NOFOLLOW and confirmed regular after opening, and a link,
 * device, socket or pipe anywhere throws `LinkedOutputError`. The preview server, the screenshot and the deploy all use the
 * copy, so a link written by project code can never expose another file, and nothing the project changes afterwards reaches
 * what people see.
 */
export async function snapshotOutput(src: string, dest: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const root = await lstat(src);
  if (!root.isDirectory()) throw new LinkedOutputError("The build output is not a plain folder.");
  await mkdir(dest, { recursive: true, mode: 0o700 });
  const walk = async (from: string, to: string) => {
    for (const entry of await readdir(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      const rel = path.relative(src, source).split(path.sep).join("/");
      const info = await lstat(source);
      if (info.isDirectory()) {
        await mkdir(target, { mode: 0o700 });
        await walk(source, target);
        continue;
      }
      if (!info.isFile()) throw new LinkedOutputError(`${rel} is a link or a special file, so the build output was not published.`);
      if (++files > MAX_SNAPSHOT_FILES || (bytes += info.size) > MAX_SNAPSHOT_BYTES) throw new LinkedOutputError("The build output is far larger than an app can be.");
      const input = await open(source, NOFOLLOW).catch(() => {
        throw new LinkedOutputError(`${rel} is a link, so the build output was not published.`);
      });
      try {
        if (!(await input.stat()).isFile()) throw new LinkedOutputError(`${rel} is not a regular file.`);
        const output = await open(target, "wx", 0o600);
        try {
          await output.writeFile(await input.readFile());
        } finally {
          await output.close();
        }
      } finally {
        await input.close();
      }
    }
  };
  await walk(src, dest);
  return { files, bytes };
}
