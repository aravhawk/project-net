import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findRootAddresses, rootAddressProblem } from "./base-path";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "pn-base-"));
  mkdirSync(path.join(dir, "assets"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (file: string, text: string) => writeFileSync(path.join(dir, file), text);

describe("findRootAddresses", () => {
  it("flags what a default Vite build writes", () => {
    write("index.html", '<!doctype html><script type="module" crossorigin src="/assets/index-abc.js"></script><link rel="stylesheet" href="/assets/index-abc.css">');
    return expect(findRootAddresses(dir)).resolves.toEqual(["index.html"]);
  });

  it("flags an icon, a url() in a stylesheet and single quotes", async () => {
    write("index.html", "<link rel='icon' href='/favicon.svg'>");
    write("assets/a.css", "body{background:url(/img/bg.png)}");
    expect(await findRootAddresses(dir)).toEqual(["assets/a.css", "index.html"]);
  });

  it("accepts relative addresses, protocol relative and absolute urls, anchors and data urls", async () => {
    write("index.html", '<script src="./assets/a.js"></script><link href="assets/a.css" rel="stylesheet"><a href="#top">x</a><img src="data:image/png;base64,AAAA"><script src="//cdn.test/x.js"></script><a href="https://example.com/a">y</a>');
    write("assets/a.css", "body{background:url(./bg.png)} a{background:url('../x.png')} i{background:url(data:image/png;base64,AAAA)}");
    expect(await findRootAddresses(dir)).toEqual([]);
  });

  it("does not read script text, where a slash in a string is ordinary code", async () => {
    write("index.html", '<script src="./a.js"></script>');
    write("assets/a.js", 'const href="/not-an-address"; fetch("/api")');
    expect(await findRootAddresses(dir)).toEqual([]);
  });
});

describe("rootAddressProblem", () => {
  it("tells the model what to change, in plain words", () => {
    const text = rootAddressProblem(["index.html"], "dist");
    expect(text).toContain("index.html in dist points");
    expect(text).toContain('base: "./"');
    expect(text).not.toMatch(/!|—|–/);
  });
});
