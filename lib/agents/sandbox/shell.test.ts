import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { isEnvName, shellJoin, shellQuote } from "./shell";

const hostile = [
  "plain",
  "",
  "with space",
  "it's",
  "'; touch pwned; '",
  "$(touch pwned)",
  "`touch pwned`",
  "a\\b\\'c",
  "line one\nline two",
  "*?[a-z]~ !history && || ; | > < & #",
  "-rf --no-preserve-root",
  "\"double\" ${HOME} $HOME",
  "tab\there",
  "unicode \u00e9 \u2603",
];

function roundTrip(quoted: string): string {
  return execFileSync("bash", ["-c", `printf %s ${quoted}`], { encoding: "utf8", cwd: "/" });
}

describe("shellQuote", () => {
  it.each(hostile)("keeps %j as one literal word", (value) => {
    expect(roundTrip(shellQuote(value))).toBe(value);
  });

  it("rejects a NUL byte", () => {
    expect(() => shellQuote("a\0b")).toThrow(/NUL/);
  });

  it("joins words so each stays separate", () => {
    const argv = execFileSync("bash", ["-c", `printf '%s\\n' ${shellJoin(["a b", "c'd", "$(x)"])}`], { encoding: "utf8" });
    expect(argv).toBe("a b\nc'd\n$(x)\n");
  });
});

describe("isEnvName", () => {
  it("accepts shell identifiers only", () => {
    expect(isEnvName("PN_RUN_TOKEN")).toBe(true);
    expect(isEnvName("_x1")).toBe(true);
    expect(isEnvName("1X")).toBe(false);
    expect(isEnvName("A=B")).toBe(false);
    expect(isEnvName("A B")).toBe(false);
    expect(isEnvName("")).toBe(false);
  });
});
