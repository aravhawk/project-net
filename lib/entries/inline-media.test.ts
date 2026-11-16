import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/mod-fixtures";
import { uploads } from "@/lib/db/schema";
import type { Db } from "@/lib/db";
import { renderMarkdown } from "@/lib/markdown";
import { inlineMediaIds, loadInlineMedia, resolveInlineMedia, resolveTreeMedia, rewriteInlineMedia, type InlineMedia } from "./inline-media";

const A = "0b9d1c3e-0000-4000-8000-00000000000a";
const B = "0b9d1c3e-0000-4000-8000-00000000000b";
const C = "0b9d1c3e-0000-4000-8000-00000000000c";

const signed = (id: string, variant?: "thumb") => `https://media.example.org/m/${id}/${variant ?? "full"}.webp?e=1&s=sig`;

describe("rewriteInlineMedia", () => {
  const media = new Map<string, InlineMedia>([
    [A, { width: 1200, height: 800 }],
    [B, { width: null, height: null }],
  ]);

  it("points approved images at their direct URL and adds their size, keeping every other attribute", () => {
    const html = `<p>Look <img src="/media/${A}" alt="a &#x22;tide&#x22; chart" title="t" loading="lazy" decoding="async"> here</p>`;
    expect(rewriteInlineMedia(html, media, signed)).toBe(
      `<p>Look <img src="https://media.example.org/m/${A}/full.webp?e=1&amp;s=sig" width="1200" height="800" alt="a &#x22;tide&#x22; chart" title="t" loading="lazy" decoding="async"> here</p>`,
    );
  });

  it("leaves ids that are not in the lookup untouched", () => {
    const html = `<p><img src="/media/${C}" alt="" loading="lazy" decoding="async"></p>`;
    expect(rewriteInlineMedia(html, media, signed)).toBe(html);
  });

  it("rewrites every occurrence and leaves the markup around them alone", () => {
    const html = `<h2>One</h2><p><img src="/media/${A}" alt=""></p><pre><code>&#x3C;img src="/media/${A}"></code></pre><p><img src="/media/${C}" alt=""><img src="/media/${A}" alt="again"></p>`;
    const out = rewriteInlineMedia(html, media, signed);
    expect(out.match(/full\.webp/g)).toHaveLength(2);
    expect(out).toContain(`<pre><code>&#x3C;img src="/media/${A}"></code></pre>`);
    expect(out).toContain(`<img src="/media/${C}" alt="">`);
    expect(out).toContain(`width="1200" height="800" alt="again">`);
  });

  it("keeps the thumb variant and gives it no size (stored sizes are the full image's)", () => {
    const out = rewriteInlineMedia(`<img src="/media/${A}?v=thumb" alt="">`, media, signed);
    expect(out).toBe(`<img src="https://media.example.org/m/${A}/thumb.webp?e=1&amp;s=sig" alt="">`);
  });

  it("adds no size when none was recorded", () => {
    expect(rewriteInlineMedia(`<img src="/media/${B}" alt="">`, media, signed)).toBe(`<img src="https://media.example.org/m/${B}/full.webp?e=1&amp;s=sig" alt="">`);
  });

  it("without a media host keeps /media/<id> and only adds the size", () => {
    vi.stubEnv("MEDIA_BASE_URL", "");
    expect(rewriteInlineMedia(`<img src="/media/${A}" alt="">`, media)).toBe(`<img src="/media/${A}" width="1200" height="800" alt="">`);
    vi.unstubAllEnvs();
  });

  it("ignores lookalikes that are not the start of an image tag", () => {
    const html = `<a href="/media/${A}">/media/${A}</a><img alt="" src="/media/${A}"><img src="/media/${A}x">`;
    expect(inlineMediaIds(html)).toEqual([]);
    expect(rewriteInlineMedia(html, media, signed)).toBe(html);
  });

  it("matches what renderMarkdown actually writes", async () => {
    const { html } = await renderMarkdown(`Before\n\n![chart](/media/${A} "Tides") and ![](/media/${C})\n\n\`![](/media/${B})\``);
    expect(inlineMediaIds(html)).toEqual([A, C]);
    const out = rewriteInlineMedia(html, media, signed);
    expect(out).toContain(`<img src="https://media.example.org/m/${A}/full.webp?e=1&amp;s=sig" width="1200" height="800" alt="chart" title="Tides" loading="lazy" decoding="async">`);
    expect(out).toContain(`<img src="/media/${C}" alt="" loading="lazy" decoding="async">`);
    expect(out).toContain(`<code>![](/media/${B})</code>`);
  });
});

describe("loadInlineMedia", () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });
  afterEach(() => vi.unstubAllEnvs());

  const upload = async (ownerId: string, status: "approved" | "held" | "pending" | "rejected") => {
    const [row] = await db
      .insert(uploads)
      .values({ ownerId, purpose: "inline", storageKey: "x", mime: "image/webp", bytes: 1, width: 640, height: 480, status })
      .returning();
    return row.id;
  };

  it("returns approved uploads whose owner is not deleted, in one lookup", async () => {
    const owner = await makeUser(db);
    const gone = await makeUser(db, { status: "deleted" });
    const approved = await upload(owner.id, "approved");
    const held = await upload(owner.id, "held");
    const pending = await upload(owner.id, "pending");
    const rejected = await upload(owner.id, "rejected");
    const orphaned = await upload(gone.id, "approved");
    const media = await loadInlineMedia(db, [approved, held, pending, rejected, orphaned, C]);
    expect([...media.keys()]).toEqual([approved]);
    expect(media.get(approved)).toEqual({ width: 640, height: 480 });
  });

  it("makes no query without ids", async () => {
    const spy = vi.spyOn(db, "select");
    expect((await loadInlineMedia(db, [])).size).toBe(0);
    expect(await resolveInlineMedia(db, "<p>No images</p>")).toBe("<p>No images</p>");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("rewrites a body and a comment tree with signed URLs", async () => {
    vi.stubEnv("MEDIA_BASE_URL", "https://media.example.org");
    const owner = await makeUser(db);
    const ok = await upload(owner.id, "approved");
    const held = await upload(owner.id, "held");
    const body = await resolveInlineMedia(db, `<p><img src="/media/${ok}" alt=""><img src="/media/${held}" alt=""></p>`);
    expect(body).toMatch(new RegExp(`<img src="https://media\\.example\\.org/m/${ok}/full\\.webp\\?e=\\d+&amp;s=[\\w-]+" width="640" height="480" alt="">`));
    expect(body).toContain(`<img src="/media/${held}" alt="">`);

    type Node = { id: string; bodyHtml: string; children: Node[] };
    const tree: Node[] = [
      { id: "1", bodyHtml: `<p><img src="/media/${ok}" alt=""></p>`, children: [{ id: "2", bodyHtml: `<p><img src="/media/${held}" alt=""></p>`, children: [] }] },
      { id: "3", bodyHtml: "", children: [] },
    ];
    const out = await resolveTreeMedia(db, tree);
    expect(out[0].bodyHtml).toContain("https://media.example.org/m/");
    expect(out[0].children[0].bodyHtml).toBe(`<p><img src="/media/${held}" alt=""></p>`);
    expect(out[1]).toEqual(tree[1]);
  });
});
