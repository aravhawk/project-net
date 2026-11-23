import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

/**
 * A check for the file tools the model uses: a path must resolve, with every link followed, to somewhere inside `root`. The
 * model's shell runs as the unprivileged worker, but these tools run in the runner itself, so they may only touch the
 * project: not the runner's own files, not /proc, not a place a link in the project points to. A name that does not exist
 * yet is judged by its nearest existing parent, and a link that points nowhere is refused, since writing through it would
 * create a file at its target.
 */
export async function confinedTo(root: string): Promise<(target: string) => Promise<void>> {
  const realRoot = await realpath(root);
  return async (target) => {
    const absolute = path.resolve(root, target);
    const link = await lstat(absolute).catch(() => null);
    if (link?.isSymbolicLink() && !(await realpath(absolute).catch(() => null))) throw new Error("That path is a link that points nowhere, and links may not be used to leave the project.");
    let probe = absolute;
    let real: string | null = null;
    while (real === null) {
      real = await realpath(probe).catch(() => null);
      if (real !== null) break;
      const parent = path.dirname(probe);
      if (parent === probe) throw new Error("That path is outside the project.");
      probe = parent;
    }
    const resolved = path.join(real, path.relative(probe, absolute));
    if (resolved !== realRoot && !resolved.startsWith(`${realRoot}${path.sep}`)) throw new Error("That path is outside the project, so it cannot be used.");
  };
}
