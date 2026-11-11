import { describe, expect, it } from "vitest";
import { renderBio, renderMarkdown } from "./markdown";

const html = async (md: string) => (await renderMarkdown(md)).html;

describe("renderMarkdown: basics", () => {
  it("renders paragraphs, emphasis and GFM tables", async () => {
    const out = await html("Hello **world**\n\n| a | b |\n|---|---|\n| 1 | 2 |");
    expect(out).toContain("<strong>world</strong>");
    expect(out).toContain("<table>");
  });

  it("returns empty html for blank input", async () => {
    expect(await renderMarkdown("   ")).toEqual({ html: "", mentions: [] });
  });

  it("rejects input over 20,000 characters", async () => {
    await expect(renderMarkdown("a".repeat(20_001))).rejects.toThrow(/too long/i);
    await expect(renderMarkdown("a".repeat(20_000))).resolves.toBeTruthy();
  });
});

describe("renderMarkdown: sanitization", () => {
  it("drops script tags (leftover text is inert)", async () => {
    const out = await html("hi <script>alert(1)</script> there");
    expect(out).not.toMatch(/<script/i);
    const block = await html("<script>\nalert(1)\n</script>");
    expect(block).not.toMatch(/<script/i);
  });

  it("drops inline event handlers", async () => {
    const out = await html('<img src="/media/abc" onerror="alert(1)"> <b onclick="x()">b</b>');
    expect(out).not.toMatch(/onerror|onclick/i);
  });

  it("neutralizes javascript: URLs in links and images", async () => {
    const out = await html("[x](javascript:alert(1)) ![y](javascript:alert(2)) [z](JaVaScRiPt:alert(3))");
    expect(out).not.toMatch(/javascript:/i);
  });

  it("neutralizes data: URLs", async () => {
    const out = await html("[x](data:text/html;base64,PHNjcmlwdD4=) ![y](data:image/svg+xml;base64,AAAA)");
    expect(out).not.toMatch(/data:/i);
  });

  it("removes iframes, objects and forms", async () => {
    const out = await html('<iframe src="https://evil.test"></iframe><object data="x"></object><form action="/x"><input name="a"></form>');
    expect(out).not.toMatch(/<(iframe|object|form)/i);
  });

  it("removes style attributes and style tags", async () => {
    const out = await html('<p style="position:fixed;inset:0">x</p><style>body{display:none}</style>');
    expect(out).not.toMatch(/style=|<style/i);
  });

  it("does not let raw HTML through at all", async () => {
    const out = await html("<div class=\"x\"><a href=\"https://a.test\">raw</a></div>");
    expect(out).not.toContain("<div");
  });

  it("strips svg and math injection", async () => {
    const out = await html('<svg onload="alert(1)"><script>1</script></svg>');
    expect(out).not.toMatch(/<svg|onload/i);
  });
});

describe("renderMarkdown: links and images", () => {
  it("marks external links", async () => {
    const out = await html("[site](https://example.com/a)");
    expect(out).toContain('href="https://example.com/a"');
    expect(out).toContain('target="_blank"');
    expect(out).toMatch(/rel="nofollow noopener noreferrer ugc"/);
  });

  it("marks protocol-relative links as external", async () => {
    const out = await html("[site](//example.com)");
    expect(out).toContain('target="_blank"');
  });

  it("leaves internal links alone", async () => {
    const out = await html("[entry](/e/123)");
    expect(out).toContain('href="/e/123"');
    expect(out).not.toContain("target=");
  });

  it("keeps images from /media/ and strips all others", async () => {
    const out = await html("![ok](/media/0b9d1c3e-0000-4000-8000-000000000000) ![no](https://evil.test/x.png) ![no2](//evil.test/x.png) ![no3](/other/x.png)");
    expect(out).toContain('src="/media/0b9d1c3e-0000-4000-8000-000000000000"');
    expect(out).toContain('loading="lazy"');
    expect(out).not.toContain("evil.test");
    expect(out).not.toContain("/other/");
    expect((out.match(/<img/g) ?? []).length).toBe(1);
  });
});

describe("renderMarkdown: mentions", () => {
  it("links mentions and collects lowercase handles", async () => {
    const res = await renderMarkdown("Thanks @Ada_L and @grace, see also @ada_l.");
    expect(res.mentions.sort()).toEqual(["ada_l", "grace"]);
    expect(res.html).toContain('<a class="mention" href="/u/ada_l">@Ada_L</a>');
    expect(res.html).toContain('href="/u/grace"');
  });

  it("ignores mentions in code, pre and links", async () => {
    const res = await renderMarkdown("`@inline` and\n\n```\n@block\n```\n\n[@linked](https://example.com)");
    expect(res.mentions).toEqual([]);
    expect(res.html).not.toContain("/u/inline");
    expect(res.html).not.toContain("/u/block");
  });

  it("does not treat email addresses as mentions", async () => {
    const res = await renderMarkdown("write to ada@example.com");
    expect(res.mentions).toEqual([]);
  });

  it("requires a valid handle length", async () => {
    const res = await renderMarkdown("@ab and @abc");
    expect(res.mentions).toEqual(["abc"]);
  });

  it("keeps surrounding text intact", async () => {
    const res = await renderMarkdown("hey @sam, hi.");
    expect(res.html).toBe('<p>hey <a class="mention" href="/u/sam">@sam</a>, hi.</p>');
  });
});

describe("renderMarkdown: code and math", () => {
  it("highlights fenced code with dual themes", async () => {
    const out = await html("```ts\nconst a: number = 1;\n```");
    expect(out).toContain("shiki");
    expect(out).toContain("--shiki-dark");
    expect(out).toContain("github-light");
  });

  it("falls back to plain text for unknown languages", async () => {
    const out = await html("```nonexistent-lang\nhello\n```");
    expect(out).toContain("hello");
    expect(out).toContain("<pre");
  });

  it("renders blocks without a language", async () => {
    const out = await html("```\nplain\n```");
    expect(out).toContain("plain");
  });

  it("typesets inline and display math", async () => {
    const out = await html("Inline $a^2 + b^2$ and\n\n$$\n\\int_0^1 x\\,dx\n$$");
    expect(out).toContain('class="katex"');
    expect(out).toContain("katex-display");
  });

  it("does not execute harmful KaTeX input", async () => {
    const out = await html("$\\href{javascript:alert(1)}{x}$");
    expect(out).not.toMatch(/href="javascript:/i);
  });
});

describe("renderBio", () => {
  it("keeps inline formatting and makes links nofollow and external", async () => {
    const out = await renderBio("I build **tide models**. See [my notes](https://example.org/notes).");
    expect(out).toContain("<strong>tide models</strong>");
    expect(out).toContain('href="https://example.org/notes"');
    expect(out).toContain("nofollow");
    expect(out).toContain('target="_blank"');
  });

  it("turns headings into paragraphs and drops images, tables and code blocks", async () => {
    const out = await renderBio("# Big heading\n\n![x](https://evil.example/x.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nalert(1)\n```");
    expect(out).not.toMatch(/<h1|<img|<table|<pre/);
    expect(out).toContain("Big heading");
  });

  it("strips scripts, event handlers and javascript links", async () => {
    const out = await renderBio('<script>alert(1)</script> [x](javascript:alert(1)) <b onclick="x()">hi</b>');
    expect(out).not.toMatch(/<script|onclick|javascript:/i);
  });

  it("links mentions and returns an empty string for blank bios", async () => {
    expect(await renderBio("Working with @ada_l")).toContain('href="/u/ada_l"');
    expect(await renderBio("   ")).toBe("");
    expect(await renderBio(null)).toBe("");
  });
});
