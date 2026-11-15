import sharp from "sharp";
import { UserError } from "@/lib/errors";

/**
 * Serverless sizing. libvips keeps an operation cache and spreads each pipeline over every core; on a small Netlify
 * instance that only costs memory. Keep the cache tiny (no file handles, a few items) and run one libvips thread per
 * pipeline unless SHARP_CONCURRENCY says otherwise. Uploads are rare and small enough that latency is unaffected.
 */
sharp.cache({ memory: 32, files: 0, items: 16 });
// Netlify Functions run on AWS Lambda, which sets AWS_LAMBDA_FUNCTION_NAME in every function instance.
sharp.concurrency(Number(process.env.SHARP_CONCURRENCY) || (process.env.AWS_LAMBDA_FUNCTION_NAME ? 1 : 2));

export type UploadPurpose = "avatar" | "cover" | "inline";
export type ImageFormat = "jpeg" | "png" | "gif" | "webp" | "avif";

/**
 * Upload ceiling. Uploads go through our route, and Netlify Functions (AWS Lambda) cap a request at 6 MB, with binary
 * bodies base64-encoded: about 4.5 MB of binary in practice. 4 MB of image plus multipart overhead stays under it.
 */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
/** Decoded pixel ceiling (about 40 megapixels). Blocks decompression bombs before any pixel is decoded. */
export const MAX_INPUT_PIXELS = 40_000_000;
const MAX_ORIGINAL_EDGE = 2400;
const MAX_THUMB_EDGE = 480;
const AVATAR_FULL = 512;
const AVATAR_THUMB = 128;
const MODERATION_EDGE = 1024;

/** Identify an image from its leading bytes. The client-supplied mime type is never consulted. */
export function sniffImage(b: Buffer): ImageFormat | null {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  const head6 = b.subarray(0, 6).toString("latin1");
  if (head6 === "GIF87a" || head6 === "GIF89a") return "gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (b.subarray(4, 8).toString("latin1") === "ftyp") {
    const boxEnd = Math.min(b.readUInt32BE(0) || 32, 64, b.length);
    const brands = b.subarray(8, boxEnd).toString("latin1");
    if (brands.includes("avif") || brands.includes("avis")) return "avif";
  }
  return null;
}

const SHARP_FORMAT: Record<ImageFormat, string> = { jpeg: "jpeg", png: "png", gif: "gif", webp: "webp", avif: "heif" };

export type ProcessedImage = { full: Buffer; thumb: Buffer; width: number; height: number };

const invalid = (message = "That file isn’t a supported image. Use JPEG, PNG, WebP, GIF or AVIF.") =>
  new UserError(message, "invalid_image");

/**
 * Validate, decode and re-encode an upload. Re-encoding through sharp is the safety boundary:
 * it neutralizes polyglot payloads, applies EXIF orientation, and drops ALL metadata (EXIF, GPS, ICC, XMP, comments),
 * because sharp only keeps metadata when asked to. Output is always static WebP (first frame only for animations).
 */
export async function processImage(bytes: Buffer, purpose: UploadPurpose): Promise<ProcessedImage> {
  const format = sniffImage(bytes);
  if (!format) throw invalid();

  const open = () => sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" });
  let meta: Awaited<ReturnType<ReturnType<typeof open>["metadata"]>>;
  try {
    meta = await open().metadata();
  } catch {
    throw invalid("That image couldn’t be read or is too large.");
  }
  if (meta.format !== SHARP_FORMAT[format] || (format === "avif" && meta.compression !== "av1")) throw invalid();
  if (!meta.width || !meta.height) throw invalid();
  if (meta.width * meta.height > MAX_INPUT_PIXELS) throw invalid("That image is too large. Use one under 40 megapixels.");
  if ((meta.pages ?? 1) > 1 && purpose !== "inline") {
    throw invalid("Animated images can’t be used here. Choose a still image.");
  }

  try {
    // One decode at a time. The thumbnail is derived from the (already small) full-size WebP instead of decoding the
    // original a second time in parallel, which is what keeps a 40 megapixel upload from doubling peak memory.
    const resize = (edge: number) => ({ width: edge, height: edge, fit: "inside" as const, withoutEnlargement: true });
    const fullPipe = sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error", sequentialRead: true }).rotate();
    const full = await (
      purpose === "avatar"
        ? fullPipe.resize({ width: AVATAR_FULL, height: AVATAR_FULL, fit: "cover", position: sharp.strategy.attention })
        : fullPipe.resize(resize(MAX_ORIGINAL_EDGE))
    )
      .webp({ quality: 82, effort: 4 })
      .toBuffer({ resolveWithObject: true });

    const thumbPipe = sharp(full.data, { limitInputPixels: MAX_INPUT_PIXELS });
    const thumb = await (
      purpose === "avatar"
        ? thumbPipe.resize({ width: AVATAR_THUMB, height: AVATAR_THUMB, fit: "cover" })
        : thumbPipe.resize(resize(MAX_THUMB_EDGE))
    )
      .webp({ quality: 80, effort: 4 })
      .toBuffer();
    return { full: full.data, thumb, width: full.info.width, height: full.info.height };
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw invalid("That image couldn’t be processed. Try a different file.");
  }
}

/** Downscaled WebP sent to the moderation provider (keeps the request small). Works on already-clean stored output. */
export async function moderationImage(full: Buffer): Promise<Buffer> {
  return sharp(full, { limitInputPixels: MAX_INPUT_PIXELS })
    .resize({ width: MODERATION_EDGE, height: MODERATION_EDGE, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 80, effort: 2 })
    .toBuffer();
}
