import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandRunner } from "./exec";
import { Skip } from "./failure";
import { buildGif, GIF_MAX_BYTES, gifArgs, MIN_FRAME_BYTES, pickCovers, pngSize, readFrames, SECONDS_PER_FRAME, thinFrames, type Frame } from "./gif";
import { makePng } from "./testing/png";

const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-gif-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const frame = (name: string, bytes: number, hash = name): Frame => ({ file: `/frames/${name}.png`, bytes, hash });

describe("gifArgs", () => {
  const args = gifArgs({ pattern: "/tmp/f%02d.png", out: "/tmp/demo.gif", width: 800 });

  it("builds a palette from the frames and uses it, at 800 px wide, about 1.2 seconds a frame, looping forever", () => {
    expect(args[0]).toBe("ffmpeg");
    const vf = args[args.indexOf("-vf") + 1];
    expect(vf).toContain("scale=800:-1");
    expect(vf).toContain("palettegen");
    expect(vf).toContain("paletteuse");
    expect(args[args.indexOf("-framerate") + 1]).toBe(String(Number((1 / SECONDS_PER_FRAME).toFixed(4))));
    expect(Number(args[args.indexOf("-framerate") + 1])).toBeCloseTo(1 / 1.2, 3);
    expect(args[args.indexOf("-loop") + 1]).toBe("0");
    expect(args[args.indexOf("-i") + 1]).toBe("/tmp/f%02d.png");
    expect(args.at(-1)).toBe("/tmp/demo.gif");
    expect(args).toContain("-y");
  });

  it("takes the width it is given", () => {
    expect(gifArgs({ pattern: "p", out: "o", width: 480 }).join(" ")).toContain("scale=480:-1");
  });
});

describe("pickCovers", () => {
  const big = MIN_FRAME_BYTES * 4;

  it("takes the largest frame and then the largest different one", () => {
    const covers = pickCovers([frame("a", big), frame("b", big * 3), frame("c", big * 2), frame("d", big * 2 + 10)]);
    expect(covers.map((f) => f.file)).toEqual(["/frames/b.png", "/frames/d.png"]);
  });

  it("never picks a blank or nearly empty frame", () => {
    expect(pickCovers([frame("a", 900), frame("b", MIN_FRAME_BYTES - 1)])).toEqual([]);
    expect(pickCovers([frame("a", 900), frame("b", big)]).map((f) => f.file)).toEqual(["/frames/b.png"]);
  });

  it("never picks the same image twice, nor two frames of almost the same size", () => {
    expect(pickCovers([frame("a", big, "same"), frame("b", big, "same")])).toHaveLength(1);
    expect(pickCovers([frame("a", big, "x"), frame("b", big + 100, "y")])).toHaveLength(1);
    expect(pickCovers([frame("a", big, "x"), frame("b", Math.round(big * 1.5), "y")])).toHaveLength(2);
  });

  it("is empty for no frames", () => {
    expect(pickCovers([])).toEqual([]);
  });
});

describe("thinFrames", () => {
  it("keeps every frame, then every second, then every third, and always the first and the last", () => {
    const frames = [1, 2, 3, 4, 5, 6, 7];
    expect(thinFrames(frames, 1)).toEqual(frames);
    expect(thinFrames(frames, 2)).toEqual([1, 3, 5, 7]);
    expect(thinFrames(frames, 3)).toEqual([1, 4, 7]);
    expect(thinFrames([1, 2, 3, 4, 5, 6], 3)).toEqual([1, 4, 6]);
  });
});

describe("readFrames", () => {
  it("reads 1280 by 800 PNGs in name order, at most twelve, and ignores anything else", async () => {
    const frames = path.join(dir, "frames");
    mkdirSync(frames);
    for (let i = 1; i <= 14; i++) writeFileSync(path.join(frames, `${String(i).padStart(2, "0")}.png`), makePng({ seed: i, busy: 0.02 }));
    writeFileSync(path.join(frames, "wrong-size.png"), makePng({ width: 100, height: 100 }));
    writeFileSync(path.join(frames, "99.png"), "not a png at all, just text that is long enough to have a header");
    writeFileSync(path.join(frames, "notes.txt"), "x");
    const read = await readFrames(frames);
    expect(read).toHaveLength(12);
    expect(path.basename(read[0].file)).toBe("01.png");
    expect(new Set(read.map((f) => f.hash)).size).toBe(12);
  });

  it("is empty for a folder that is not there", async () => {
    expect(await readFrames(path.join(dir, "nope"))).toEqual([]);
  });

  it("reads the size of a PNG header", () => {
    expect(pngSize(makePng({ width: 64, height: 32 }))).toEqual({ width: 64, height: 32 });
    expect(pngSize(Buffer.from("GIF89a" + "x".repeat(30)))).toBeNull();
  });
});

describe("buildGif with a stand-in for ffmpeg", () => {
  const frames: Frame[] = Array.from({ length: 6 }, (_, i) => ({ file: path.join("/nonexistent", `${i}.png`), bytes: 1, hash: String(i) }));
  const withFiles = async () => {
    const real: Frame[] = [];
    for (const [i, f] of frames.entries()) {
      const file = path.join(dir, `src-${i}.png`);
      writeFileSync(file, "x");
      real.push({ ...f, file });
    }
    return real;
  };

  /** A fake ffmpeg that writes a file of the size the test gives for each width. */
  const fake = (sizes: Record<number, number>, calls: string[] = []): CommandRunner => async (command) => {
    calls.push(command);
    const width = Number(/scale=(\d+):/.exec(command)![1]);
    const out = /'([^']+\.gif)'$/.exec(command)![1];
    writeFileSync(out, Buffer.alloc(sizes[width] ?? 0));
    return { code: 0, output: "", timedOut: false };
  };

  it("uses 800 px and every frame when that fits", async () => {
    const calls: string[] = [];
    const result = await buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "out", "demo.gif"), exec: fake({ 800: 1000 }, calls) });
    expect(result).toMatchObject({ width: 800, frames: 6, bytes: 1000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("f%02d.png");
  });

  it("lowers the width when the file is too big", async () => {
    const calls: string[] = [];
    const result = await buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "demo.gif"), exec: fake({ 800: GIF_MAX_BYTES + 1, 640: GIF_MAX_BYTES + 1, 480: 2000 }, calls) });
    expect(result).toMatchObject({ width: 480, frames: 6 });
    expect(calls.map((c) => /scale=(\d+)/.exec(c)![1])).toEqual(["800", "640", "480"]);
  });

  it("drops frames, and starts again at 800 px, when no width fits", async () => {
    const exec: CommandRunner = async (command) => {
      const pattern = /'([^']*f%02d\.png)'/.exec(command)![1];
      const count = readdirSync(path.dirname(pattern)).length;
      const out = /'([^']+\.gif)'$/.exec(command)![1];
      writeFileSync(out, Buffer.alloc(count > 4 ? GIF_MAX_BYTES + 1 : 1500));
      return { code: 0, output: "", timedOut: false };
    };
    const result = await buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "demo.gif"), exec });
    expect(result).toMatchObject({ width: 800, frames: 4, bytes: 1500 });
  });

  it("answers null when ffmpeg fails, and when nothing fits at all", async () => {
    const failing: CommandRunner = async () => ({ code: 1, output: "boom", timedOut: false });
    expect(await buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "demo.gif"), exec: failing })).toBeNull();
    expect(await buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "demo.gif"), exec: fake({ 800: GIF_MAX_BYTES + 1, 640: GIF_MAX_BYTES + 1, 480: GIF_MAX_BYTES + 1, 360: GIF_MAX_BYTES + 1 }) })).toBeNull();
  });

  it("starts no encoding once the run has no time left, and never lets one run longer than what is left", async () => {
    const timeouts: Array<number | undefined> = [];
    let left = 40_000;
    const exec: CommandRunner = async (command, o) => {
      timeouts.push(o.timeoutMs);
      left = 0;
      writeFileSync(/'([^']+\.gif)'$/.exec(command)![1], Buffer.alloc(GIF_MAX_BYTES + 1));
      return { code: 0, output: "", timedOut: false };
    };
    await expect(buildGif({ frames: await withFiles(), workDir: dir, out: path.join(dir, "demo.gif"), exec, remainingMs: () => left })).rejects.toThrow(Skip);
    expect(timeouts).toEqual([40_000]);
  });

  it("needs at least two frames", async () => {
    expect(await buildGif({ frames: (await withFiles()).slice(0, 1), workDir: dir, out: path.join(dir, "demo.gif"), exec: fake({ 800: 10 }) })).toBeNull();
  });
});

describe.skipIf(!hasFfmpeg)("buildGif with real ffmpeg", () => {
  it("makes a looping GIF from PNG frames: 800 px wide, one palette, under 6 MB", async () => {
    const frames: Frame[] = [];
    for (let i = 1; i <= 5; i++) {
      const file = path.join(dir, `${i}.png`);
      writeFileSync(file, makePng({ seed: i * 7, busy: 0.05 }));
      frames.push({ file, bytes: statSync(file).size, hash: String(i) });
    }
    const out = path.join(dir, "out", "demo.gif");
    const { runCommand } = await import("./exec");
    const result = await buildGif({ frames, workDir: dir, out, exec: runCommand });
    expect(result).not.toBeNull();
    const bytes = readFileSync(out);
    expect(bytes.subarray(0, 6).toString()).toBe("GIF89a");
    expect(bytes.readUInt16LE(6)).toBe(result!.width);
    expect(result!.width).toBe(800);
    expect(bytes.readUInt16LE(8)).toBe(500);
    expect(bytes.length).toBeLessThan(GIF_MAX_BYTES);
    expect(bytes.includes(Buffer.from("NETSCAPE2.0"))).toBe(true);
    const frameCount = execFileSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", out], { encoding: "utf8" }).trim();
    expect(Number(frameCount)).toBe(5);
    const duration = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", out], { encoding: "utf8" }).trim();
    expect(Number(duration)).toBeGreaterThan(5.5);
    expect(Number(duration)).toBeLessThan(6.5);
  }, 60_000);
});
