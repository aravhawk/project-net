import type { R2BucketLike, R2ListResultLike, R2ObjectBodyLike, R2ObjectLike } from "./types";

/** An in-memory stand-in for an R2 bucket, for tests. `pageSize` caps list pages so tests can exercise the cursor. */
export class FakeR2 implements R2BucketLike {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType?: string; uploaded: number }>();
  readonly deleteBatches: string[][] = [];

  constructor(private readonly pageSize = 1000) {}

  /** Makes every object written so far look `ms` older, as if that much time had passed. */
  age(ms: number): void {
    for (const entry of this.objects.values()) entry.uploaded -= ms;
  }

  keys(prefix = ""): string[] {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }

  async get(key: string): Promise<R2ObjectBodyLike | null> {
    const entry = this.objects.get(key);
    if (!entry) return null;
    const bytes = entry.bytes;
    return {
      key,
      size: bytes.byteLength,
      uploaded: new Date(entry.uploaded),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      text: async () => new TextDecoder().decode(bytes),
    };
  }

  async head(key: string): Promise<R2ObjectLike | null> {
    const entry = this.objects.get(key);
    return entry ? { key, size: entry.bytes.byteLength, uploaded: new Date(entry.uploaded) } : null;
  }

  async put(key: string, value: ArrayBuffer | string, options?: { httpMetadata?: { contentType?: string } }): Promise<void> {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value.slice(0));
    this.objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType, uploaded: Date.now() });
  }

  async delete(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    this.deleteBatches.push(list);
    for (const key of list) this.objects.delete(key);
  }

  async list(options: { prefix?: string; cursor?: string; limit?: number } = {}): Promise<R2ListResultLike> {
    const all = this.keys(options.prefix ?? "");
    const start = options.cursor ? Number(options.cursor) : 0;
    const size = Math.min(options.limit ?? this.pageSize, this.pageSize);
    const page = all.slice(start, start + size);
    const truncated = start + size < all.length;
    return {
      objects: page.map((key) => ({ key, size: this.objects.get(key)!.bytes.byteLength, uploaded: new Date(this.objects.get(key)!.uploaded) })),
      truncated,
      cursor: truncated ? String(start + size) : undefined,
    };
  }
}
