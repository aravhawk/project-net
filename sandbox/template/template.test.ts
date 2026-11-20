import { describe, expect, it } from "vitest";
import { BUNDLE_PATH } from "../runner/build.mjs";
import { PN_RUNNER_DIST_FILE } from "./template";

describe("sandbox template", () => {
  it("looks for the runner bundle where the runner build writes it", () => {
    expect(PN_RUNNER_DIST_FILE).toBe(BUNDLE_PATH);
  });
});
