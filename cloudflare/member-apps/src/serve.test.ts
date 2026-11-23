import { describe, expect, it } from "vitest";
import { isContentAddressed } from "./serve";

describe("isContentAddressed", () => {
  it("accepts names that carry a content hash", () => {
    for (const path of ["assets/index-DiwrgTda.js", "assets/logo.3f9a1c7e.svg", "assets/vendor-4f9c2a7e.css", "assets/chunks/a-b-9Zx_Q1-2.js", "assets/font.deadbeef12.woff2"]) expect(isContentAddressed(path), path).toBe(true);
  });

  it("rejects stable names, words that only look long, and anything outside assets/", () => {
    for (const path of ["assets/logo.svg", "assets/illustration-background.svg", "assets/my-long-lowercase-name.png", "assets/app.js", "index-DiwrgTda.js", "static/index-DiwrgTda.js", "assets/"]) expect(isContentAddressed(path), path).toBe(false);
  });
});
