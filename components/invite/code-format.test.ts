import { describe, expect, it } from "vitest";
import { formatCode, isCompleteCode, joinPath, parseCodeInput } from "./code-format";

describe("parseCodeInput", () => {
  it("upper-cases and strips separators", () => {
    expect(parseCodeInput("7k2m qx9d")).toBe("7K2MQX9D");
    expect(parseCodeInput("7k2m-qx9d")).toBe("7K2MQX9D");
  });

  it("drops a pasted PN prefix", () => {
    expect(parseCodeInput("PN-7K2M-QX9D")).toBe("7K2MQX9D");
    expect(parseCodeInput("pn-7k2m-qx9d")).toBe("7K2MQX9D");
    expect(parseCodeInput("PN7K2MQX9D")).toBe("7K2MQX9D");
  });

  it("extracts the code from a join link", () => {
    expect(parseCodeInput("https://theprojectnet.com/join/PN-7K2M-QX9D")).toBe("7K2MQX9D");
    expect(parseCodeInput("  http://localhost:3000/join/pn-7k2m-qx9d?ref=email#top ")).toBe("7K2MQX9D");
    expect(parseCodeInput("/join/PN-7K2M-QX9D/")).toBe("7K2MQX9D");
    expect(parseCodeInput("https://theprojectnet.com/join/PN-7K2M-QX9D%20")).toBe("7K2MQX9D");
  });

  it("extracts the code from a short link", () => {
    expect(parseCodeInput("https://joinpn.com/PN-7K2M-QX9D")).toBe("7K2MQX9D");
    expect(parseCodeInput("joinpn.com/pn-7k2m-qx9d")).toBe("7K2MQX9D");
    expect(parseCodeInput(" https://joinpn.com/PN-7K2M-QX9D/?ref=email#top ")).toBe("7K2MQX9D");
    expect(parseCodeInput("http://localhost:3000/PN-7K2M-QX9D")).toBe("7K2MQX9D");
  });

  it("does not mistake a typed code for a short link", () => {
    expect(parseCodeInput("PN-7K2M-QX9D")).toBe("7K2MQX9D");
    expect(parseCodeInput("7K2M/QX9D")).toBe("7K2MQX9D");
    expect(parseCodeInput("PN/7K2M-QX9D")).toBe("7K2MQX9D");
  });

  it("keeps a body that starts with PN when it is a complete code", () => {
    expect(parseCodeInput("PN-PN12-ABCD")).toBe("PN12ABCD");
    expect(parseCodeInput("PN12ABCD")).toBe("PN12ABCD");
  });

  it("handles the field re-parsing its own formatted value while typing", () => {
    // The field shows "PN-" + body; a new keystroke arrives as the whole value.
    expect(parseCodeInput("PN-7")).toBe("7");
    expect(parseCodeInput("PN-7K2M-Q")).toBe("7K2MQ");
    expect(parseCodeInput("PN-7K2M-")).toBe("7K2M");
    expect(parseCodeInput("PN-")).toBe("");
    expect(parseCodeInput("")).toBe("");
  });

  it("recovers when the prefix is typed by hand", () => {
    // P, N, then eight characters of the body.
    expect(parseCodeInput("PN-PN7K2M-QX9")).toBe("7K2MQX9");
    expect(parseCodeInput("PN-PN7K2M-QX9D")).toBe("7K2MQX9D");
  });

  it("truncates extra characters and ignores malformed links", () => {
    expect(parseCodeInput("7K2MQX9DZZZ")).toBe("7K2MQX9D");
    expect(() => parseCodeInput("https://theprojectnet.com/join/%E0%A4%A")).not.toThrow();
    expect(parseCodeInput("!!!")).toBe("");
  });
});

describe("formatCode", () => {
  it("adds hyphens as characters arrive", () => {
    expect(formatCode("")).toBe("");
    expect(formatCode("7")).toBe("PN-7");
    expect(formatCode("7K2M")).toBe("PN-7K2M");
    expect(formatCode("7K2MQ")).toBe("PN-7K2M-Q");
    expect(formatCode("7K2MQX9D")).toBe("PN-7K2M-QX9D");
  });
});

describe("isCompleteCode / joinPath", () => {
  it("requires eight characters", () => {
    expect(isCompleteCode("7K2MQX9")).toBe(false);
    expect(isCompleteCode("7K2MQX9D")).toBe(true);
    expect(joinPath("7K2MQX9D")).toBe("/join/PN-7K2M-QX9D");
  });
});
