import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findLinks, LinkedOutputError, snapshotOutput } from "./snapshot";

let root: string;
let dist: string;
let secret: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "pn-snap-"));
  dist = path.join(root, "dist");
  secret = path.join(root, "secret.txt");
  mkdirSync(path.join(dist, "assets"), { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<h1>app</h1>");
  writeFileSync(path.join(dist, "assets/app.js"), "console.log(1)");
  writeFileSync(secret, "another tenant's data");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const filesUnder = (dir: string): string[] => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);

describe("snapshotOutput (#2)", () => {
  it("copies regular files into a separate folder, so later changes to the build do not reach the copy", async () => {
    const out = path.join(root, "copy");
    expect(await snapshotOutput(dist, out)).toEqual({ files: 2, bytes: 26 });
    expect(readFileSync(path.join(out, "assets/app.js"), "utf8")).toBe("console.log(1)");
    writeFileSync(path.join(dist, "index.html"), "changed later");
    expect(readFileSync(path.join(out, "index.html"), "utf8")).toBe("<h1>app</h1>");
  });

  it("refuses a link to a file outside the build and publishes none of it", async () => {
    symlinkSync(secret, path.join(dist, "assets/leak.txt"));
    const out = path.join(root, "copy");
    await expect(snapshotOutput(dist, out)).rejects.toBeInstanceOf(LinkedOutputError);
    expect(filesUnder(out).includes("leak.txt")).toBe(false);
  });

  it("refuses a link to a folder, a link in place of the root, and a dangling link", async () => {
    symlinkSync(root, path.join(dist, "up"));
    await expect(snapshotOutput(dist, path.join(root, "a"))).rejects.toBeInstanceOf(LinkedOutputError);
    rmSync(path.join(dist, "up"));
    symlinkSync("/nowhere/at/all", path.join(dist, "gone"));
    await expect(snapshotOutput(dist, path.join(root, "b"))).rejects.toBeInstanceOf(LinkedOutputError);
    const linkedRoot = path.join(root, "dist-link");
    symlinkSync(dist, linkedRoot);
    await expect(snapshotOutput(linkedRoot, path.join(root, "c"))).rejects.toBeInstanceOf(LinkedOutputError);
    expect(existsSync(path.join(root, "c", "index.html"))).toBe(false);
  });
});

describe("findLinks", () => {
  it("lists every link, anywhere in the tree, without following any", async () => {
    expect(await findLinks(dist)).toEqual([]);
    symlinkSync(secret, path.join(dist, "assets/leak.txt"));
    symlinkSync(root, path.join(dist, "up"));
    expect((await findLinks(dist)).sort()).toEqual(["assets/leak.txt", "up"]);
  });
});
