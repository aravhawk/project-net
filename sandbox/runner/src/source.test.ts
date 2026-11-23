import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSourceTarball, downloadSource, extractSourceTarball, MAX_SOURCE_BYTES, SourceTooLargeError } from "./source";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

let dir: string;
let out: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-src-"));
  out = mkdtempSync(path.join(tmpdir(), "pn-out-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

const put = (file: string, content: string | Buffer) => {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
};
const listing = (bytes: Buffer) => {
  const file = path.join(out, "listing.tgz");
  writeFileSync(file, bytes);
  return execFileSync("tar", ["-tzf", file], { encoding: "utf8" }).split("\n").filter(Boolean).map((n) => n.replace(/^\.\//, "")).filter((n) => n && !n.endsWith("/")).sort();
};

describe("source archive bounds (#18)", () => {
  it("stops packing the moment the archive passes the limit instead of holding it", async () => {
    put("big.bin", randomBytes(3_000_000));
    vi.mocked(spawn).mockClear();
    await expect(buildSourceTarball(dir, 100_000)).rejects.toBeInstanceOf(SourceTooLargeError);
    const packers = vi.mocked(spawn).mock.results.map((r) => r.value as { killed: boolean });
    expect(packers.length).toBeGreaterThan(0);
    expect(packers.every((p) => p.killed)).toBe(true);
  });

  it("refuses to unpack an archive of more entries than the limit, without unpacking any", async () => {
    for (let i = 0; i < 30; i++) put(`many/f${i}.txt`, "x");
    const { bytes } = await buildSourceTarball(dir);
    await expect(extractSourceTarball(bytes, out, { entries: 10 })).rejects.toThrow(/more files/);
    expect(existsSync(path.join(out, "many"))).toBe(false);
  });

  it("refuses to unpack an archive that expands past the byte limit even though it is tiny when compressed", async () => {
    put("zeros.bin", Buffer.alloc(8_000_000));
    const { bytes } = await buildSourceTarball(dir);
    expect(bytes.byteLength).toBeLessThan(100_000);
    await expect(extractSourceTarball(bytes, out, { expandedBytes: 1_000_000 })).rejects.toThrow(/unpacks to far more/);
    expect(existsSync(path.join(out, "zeros.bin"))).toBe(false);
    await expect(extractSourceTarball(bytes, out, { expandedBytes: 20_000_000 })).resolves.toBeUndefined();
    expect(readFileSync(path.join(out, "zeros.bin")).byteLength).toBe(8_000_000);
  });

  it("stops reading a download that passes the limit, by its length header or by its body", async () => {
    const big = new Uint8Array(MAX_SOURCE_BYTES + 1000);
    const byHeader = vi.fn(async () => new Response(big, { headers: { "content-length": String(big.byteLength) } })) as unknown as typeof fetch;
    await expect(downloadSource({ appsUrl: "https://apps.test", slug: "abc", token: "t", fetch: byHeader })).rejects.toThrow(/larger/);
    const chunked = vi.fn(async () => new Response(new ReadableStream({ start(c) { c.enqueue(big.slice(0, MAX_SOURCE_BYTES / 2)); c.enqueue(big.slice(0, MAX_SOURCE_BYTES / 2 + 10)); c.close(); } }))) as unknown as typeof fetch;
    await expect(downloadSource({ appsUrl: "https://apps.test", slug: "abc", token: "t", fetch: chunked })).rejects.toThrow(/larger/);
    const ok = vi.fn(async () => new Response(Buffer.from("small"))) as unknown as typeof fetch;
    expect((await downloadSource({ appsUrl: "https://apps.test", slug: "abc", token: "t", fetch: ok })).toString()).toBe("small");
  });
});

describe("buildSourceTarball", () => {
  it("packs the project without node_modules, dist and .git", async () => {
    put("package.json", "{}");
    put("index.html", "<h1>x</h1>");
    put("src/main.js", "console.log(1)");
    put("node_modules/react/index.js", "x");
    put("dist/index.html", "built");
    put(".git/HEAD", "ref");
    put("src/node_modules/inner/a.js", "x");
    put("_pn/cover.png", "png");
    const { bytes, droppedLockfiles } = await buildSourceTarball(dir);
    expect(droppedLockfiles).toBe(false);
    expect(listing(bytes)).toEqual(["index.html", "package.json", "src/main.js"]);
    expect(bytes[0]).toBe(0x1f);
    expect(bytes[1]).toBe(0x8b);
  });

  it("keeps a source folder that merely has dist in its name", async () => {
    put("src/dist-tools/a.js", "x");
    put("distribution.md", "x");
    expect(listing((await buildSourceTarball(dir)).bytes)).toEqual(["distribution.md", "src/dist-tools/a.js"]);
  });

  it("drops lockfiles when the project is over the limit, then fits", async () => {
    put("package.json", "{}");
    put("package-lock.json", randomBytes(40_000));
    put("pnpm-lock.yaml", randomBytes(40_000));
    put("index.html", "<h1>x</h1>");
    const small = await buildSourceTarball(dir, 50_000);
    expect(small.droppedLockfiles).toBe(true);
    expect(listing(small.bytes)).toEqual(["index.html", "package.json"]);
  });

  it("keeps the lockfiles when the project fits with them", async () => {
    put("package.json", "{}");
    put("package-lock.json", "{}");
    const { bytes, droppedLockfiles } = await buildSourceTarball(dir);
    expect(droppedLockfiles).toBe(false);
    expect(listing(bytes)).toContain("package-lock.json");
  });

  it("fails with a plain error when it is over 5 MB even without lockfiles", async () => {
    put("package.json", "{}");
    put("big.bin", randomBytes(200_000));
    await expect(buildSourceTarball(dir, 50_000)).rejects.toThrow(SourceTooLargeError);
    await expect(buildSourceTarball(dir, 50_000)).rejects.toThrow(/over 5 MB/);
    expect(MAX_SOURCE_BYTES).toBe(5 * 1024 * 1024);
  });
});

describe("extractSourceTarball", () => {
  it("restores the files", async () => {
    put("package.json", '{"name":"x"}');
    put("src/a.js", "a");
    const { bytes } = await buildSourceTarball(dir);
    await extractSourceTarball(bytes, out);
    expect(readFileSync(path.join(out, "package.json"), "utf8")).toBe('{"name":"x"}');
    expect(readFileSync(path.join(out, "src/a.js"), "utf8")).toBe("a");
  });

  it("refuses a tarball with a link, so the saved source of another app cannot point outside the project", async () => {
    put("a.txt", "a");
    symlinkSync("/etc/passwd", path.join(dir, "evil"));
    const file = path.join(out, "evil.tgz");
    execFileSync("tar", ["-czf", file, "-C", dir, "."]);
    const target = mkdtempSync(path.join(tmpdir(), "pn-target-"));
    await expect(extractSourceTarball(readFileSync(file), target)).rejects.toThrow(/link/);
    expect(existsSync(path.join(target, "a.txt"))).toBe(false);
    rmSync(target, { recursive: true, force: true });
  });

  it("refuses paths that climb out of the folder", async () => {
    put("inner/a.txt", "a");
    const file = path.join(out, "up.tgz");
    execFileSync("tar", ["-czf", file, "-C", path.join(dir, "inner"), "--transform=s,^,../,", "a.txt"]);
    const target = mkdtempSync(path.join(tmpdir(), "pn-target-"));
    await expect(extractSourceTarball(readFileSync(file), target)).rejects.toThrow(/outside/);
    rmSync(target, { recursive: true, force: true });
  });

  it("refuses bytes that are not a tarball", async () => {
    await expect(extractSourceTarball(Buffer.from("not a tarball"), out)).rejects.toThrow(/could not be read/);
  });
});

describe("downloadSource", () => {
  it("downloads from <appsUrl>/_source/<slug> with the source token", async () => {
    const fetchStub = vi.fn(async () => new Response(new Uint8Array([1, 2, 3]))) as unknown as typeof fetch;
    const bytes = await downloadSource({ appsUrl: "https://apps.test", slug: "old-app", token: "tok-old", fetch: fetchStub });
    expect([...bytes]).toEqual([1, 2, 3]);
    const [url, init] = (fetchStub as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://apps.test/_source/old-app");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer tok-old");
  });

  it("says plainly when no source is saved", async () => {
    const fetchStub = vi.fn(async () => new Response("{}", { status: 404 })) as unknown as typeof fetch;
    await expect(downloadSource({ appsUrl: "https://apps.test", slug: "old-app", token: "t", fetch: fetchStub })).rejects.toThrow(/not saved/);
  });
});
