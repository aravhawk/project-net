import { describe, expect, it } from "vitest";
import { excerpt } from "./format";

describe("excerpt", () => {
  it("keeps hyphenated words and snake_case names intact", () => {
    expect(excerpt("A low-cost mesh of read_only nodes, p95-ish latency.")).toBe("A low-cost mesh of read_only nodes, p95-ish latency.");
  });

  it("removes emphasis marks without leaving gaps before punctuation", () => {
    expect(excerpt("Three nodes are live on the **jetty**. Battery holds _nine_ days, ~~maybe~~ more.")).toBe(
      "Three nodes are live on the jetty. Battery holds nine days, maybe more.",
    );
  });

  it("drops headings, quotes, list bullets, tables, fences, images and math blocks", () => {
    const md = "## Why\n\n> quoted\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```py\nprint(1)\n```\n\n![alt](/media/x)\n\n$$x^2$$\n\nEnd with [a link](https://example.org) and `code`.";
    expect(excerpt(md)).toBe("Why quoted one two A B 1 2 End with a link and code.");
  });

  it("cuts long text at a word boundary and adds an ellipsis", () => {
    const out = excerpt("word ".repeat(100), 40);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(41);
  });
});
