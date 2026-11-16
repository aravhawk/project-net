import { describe, expect, it } from "vitest";
import { spaceStamp } from "./stamp";

describe("spaceStamp", () => {
  it("uses the first letters of the first two significant words", () => {
    expect(spaceStamp("Software & Systems")).toBe("SS");
    expect(spaceStamp("AI & Machine Learning")).toBe("AM");
    expect(spaceStamp("Hardware & Robotics")).toBe("HR");
    expect(spaceStamp("Science & Research")).toBe("SR");
    expect(spaceStamp("The Art of Computing")).toBe("AC");
  });

  it("uses the first two letters of a single word", () => {
    expect(spaceStamp("Robotics")).toBe("RO");
    expect(spaceStamp("X")).toBe("X");
  });

  it("copes with odd names", () => {
    expect(spaceStamp("  data   science  ")).toBe("DS");
    expect(spaceStamp("3D Printing")).toBe("3P");
    expect(spaceStamp("Éducation & Santé")).toBe("ÉS");
    expect(spaceStamp("& and the")).toBe("?");
    expect(spaceStamp("")).toBe("?");
  });
});
