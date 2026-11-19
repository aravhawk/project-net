import { crc32, deflateSync } from "node:zlib";

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

/**
 * A valid 8 bit grayscale PNG for tests. `busy` is the share of rows filled with noise (from `seed`), so a frame with busy 0 is blank
 * and compresses to almost nothing, and a busy one is large and differs from a frame with another seed.
 */
export function makePng(o: { seed?: number; busy?: number; width?: number; height?: number } = {}): Buffer {
  const { width = 1280, height = 800, seed = 1, busy = 0.1 } = o;
  let state = seed >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state & 0xff;
  };
  const stride = 1 + width;
  const raw = Buffer.alloc(stride * height, 0xf4);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    if (y / height < busy) for (let x = 1; x < stride; x++) raw[y * stride + x] = next();
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}
