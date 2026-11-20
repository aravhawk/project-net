import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { shellJoin } from "../../../lib/agents/sandbox/shell";
import { memberEnv } from "./env";
import type { CommandRunner } from "./exec";
import { Skip } from "./failure";

export const FRAME_SIZE = { width: 1280, height: 800 };
export const MAX_FRAMES = 12;
export const GIF_MAX_BYTES = 6 * 1024 * 1024;
export const SECONDS_PER_FRAME = 1.2;
export const GIF_WIDTHS = [800, 640, 480, 360];
/** A frame smaller than this holds next to nothing: a blank 1280 by 800 page from Chromium is 4.7 KB, one with a heading and a button 9 KB. */
export const MIN_FRAME_BYTES = 6 * 1024;
const ENCODE_TIMEOUT_MS = 90_000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type Frame = { file: string; bytes: number; hash: string };

/** Reads a PNG's width and height from its header, or null when the bytes are not a PNG. */
export function pngSize(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The usable frames of a folder (`NN.png`, 1280 by 800), in name order and at most twelve. Anything else is ignored. */
export async function readFrames(dir: string): Promise<Frame[]> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => /^\d+\.png$/.test(n)).sort();
  } catch {
    return [];
  }
  const frames: Frame[] = [];
  for (const name of names) {
    const bytes = await readFile(path.join(dir, name));
    const size = pngSize(bytes);
    if (!size || size.width !== FRAME_SIZE.width || size.height !== FRAME_SIZE.height) continue;
    frames.push({ file: path.join(dir, name), bytes: bytes.length, hash: createHash("sha256").update(bytes).digest("hex") });
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

/** Frames with something on them. File size stands in for how much is on a frame: a blank page is a few kilobytes. */
export const meaningfulFrames = (frames: readonly Frame[]): Frame[] => frames.filter((f) => f.bytes >= MIN_FRAME_BYTES);

/**
 * The two best covers: the largest frame, then the largest of the rest that is not a copy of it (a different image
 * whose size differs by at least 2 percent, so two shots of the same screen are not both picked). Fewer when there are no more.
 */
export function pickCovers(frames: readonly Frame[]): Frame[] {
  const ranked = [...meaningfulFrames(frames)].sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
  const first = ranked[0];
  if (!first) return [];
  const second = ranked.find((f) => f.hash !== first.hash && Math.abs(f.bytes - first.bytes) / first.bytes >= 0.02);
  return second ? [first, second] : [first];
}

/** The ffmpeg arguments that turn numbered PNGs (`pattern`, such as `dir/f%02d.png`) into a looping GIF with its own palette. */
export function gifArgs(o: { pattern: string; out: string; width: number; secondsPerFrame?: number }): string[] {
  const rate = o.secondsPerFrame ?? SECONDS_PER_FRAME;
  return [
    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
    "-framerate", String(Number((1 / rate).toFixed(4))),
    "-i", o.pattern,
    "-vf", `scale=${o.width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle`,
    "-loop", "0",
    o.out,
  ];
}

/** The frames kept at each round: all of them, then every second one, then every third (the first and the last always stay). */
export function thinFrames<T>(frames: readonly T[], every: number): T[] {
  if (every <= 1) return [...frames];
  return frames.filter((_, i) => i % every === 0 || i === frames.length - 1);
}

export type GifResult = { file: string; bytes: number; width: number; frames: number };

/**
 * Builds the demo GIF. It starts at 800 px wide with every frame and, when the file is over the limit, narrows it, then
 * drops frames, until it fits. Answers null when ffmpeg fails or nothing fits. No encoding starts once `remainingMs` is zero
 * (it throws a `Skip`), and none runs longer than what is left.
 */
export async function buildGif(o: { frames: readonly Frame[]; workDir: string; out: string; exec: CommandRunner; maxBytes?: number; remainingMs?: () => number }): Promise<GifResult | null> {
  const max = o.maxBytes ?? GIF_MAX_BYTES;
  const seqDir = path.join(o.workDir, "gif-frames");
  await mkdir(path.dirname(o.out), { recursive: true });
  try {
    for (const every of [1, 2, 3]) {
      const kept = thinFrames(o.frames, every);
      if (kept.length < 2) break;
      await rm(seqDir, { recursive: true, force: true });
      await mkdir(seqDir, { recursive: true });
      for (const [i, frame] of kept.entries()) await copyFile(frame.file, path.join(seqDir, `f${String(i + 1).padStart(2, "0")}.png`));
      for (const width of GIF_WIDTHS) {
        const left = o.remainingMs?.() ?? Infinity;
        if (left <= 0) throw new Skip("the run ran out of time");
        const result = await o.exec(shellJoin(gifArgs({ pattern: path.join(seqDir, "f%02d.png"), out: o.out, width })), { cwd: o.workDir, env: memberEnv(), timeoutMs: Math.min(ENCODE_TIMEOUT_MS, left) });
        if (result.code !== 0) return null;
        const { size } = await stat(o.out);
        if (size <= max) return { file: o.out, bytes: size, width, frames: kept.length };
      }
    }
    return null;
  } finally {
    await rm(seqDir, { recursive: true, force: true });
  }
}
