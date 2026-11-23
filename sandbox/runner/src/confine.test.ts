import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confinedTo } from "./confine";

let root: string;
let project: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pn-confine-"));
  project = path.join(root, "app");
  mkdirSync(path.join(project, "src"), { recursive: true });
  writeFileSync(path.join(project, "src/main.ts"), "x");
  writeFileSync(path.join(root, "outside.txt"), "o");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("confinedTo (#1)", () => {
  it("allows the project, a file that does not exist yet and a new folder inside it", async () => {
    const inside = await confinedTo(project);
    await expect(inside(path.join(project, "src/main.ts"))).resolves.toBeUndefined();
    await expect(inside("src/new/deep/file.ts")).resolves.toBeUndefined();
    await expect(inside(project)).resolves.toBeUndefined();
  });

  it("refuses paths that leave the project, including the runner's own files and /proc", async () => {
    const inside = await confinedTo(project);
    for (const target of [path.join(root, "outside.txt"), "../outside.txt", "/etc/passwd", "/proc/self/environ", "src/../../outside.txt"]) {
      await expect(inside(target), target).rejects.toThrow(/outside the project/);
    }
  });

  it("refuses a link that points out of the project, and a link that points nowhere", async () => {
    const inside = await confinedTo(project);
    symlinkSync(path.join(root, "outside.txt"), path.join(project, "leak.txt"));
    symlinkSync(root, path.join(project, "up"));
    symlinkSync(path.join(root, "not-yet.txt"), path.join(project, "dangling.txt"));
    await expect(inside("leak.txt")).rejects.toThrow(/outside the project/);
    await expect(inside("up/outside.txt")).rejects.toThrow(/outside the project/);
    await expect(inside("dangling.txt")).rejects.toThrow(/points nowhere/);
  });

  it("allows a link that stays inside the project", async () => {
    const inside = await confinedTo(project);
    symlinkSync(path.join(project, "src/main.ts"), path.join(project, "alias.ts"));
    await expect(inside("alias.ts")).resolves.toBeUndefined();
  });
});
