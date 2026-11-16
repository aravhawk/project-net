import { describe, expect, it } from "vitest";
import { SHORT_CODE_PATH, inviteLinkPrefix, parseInviteLinkBase } from "./link";

describe("parseInviteLinkBase", () => {
  it("accepts an https origin and normalises it", () => {
    expect(parseInviteLinkBase("https://joinpn.com")).toBe("https://joinpn.com");
    expect(parseInviteLinkBase("  https://joinpn.com/  ")).toBe("https://joinpn.com");
    expect(parseInviteLinkBase("https://JoinPN.com")).toBe("https://joinpn.com");
  });

  it("treats unset as off", () => {
    expect(parseInviteLinkBase(undefined)).toBeNull();
    expect(parseInviteLinkBase("")).toBeNull();
    expect(parseInviteLinkBase("   ")).toBeNull();
  });

  it("rejects anything that is not just an https origin, so a typo can never send people somewhere odd", () => {
    for (const bad of ["joinpn.com", "http://joinpn.com", "https://joinpn.com/join", "https://joinpn.com/?x=1", "https://joinpn.com/#a", "https://u:p@joinpn.com", "not a url"]) {
      expect(parseInviteLinkBase(bad), bad).toBeNull();
    }
  });
});

describe("inviteLinkPrefix", () => {
  it("is the short form when a base is set and the long form otherwise", () => {
    expect(`${inviteLinkPrefix("https://joinpn.com", "https://theprojectnet.com")}PN-TK6J-1B6F`).toBe("https://joinpn.com/PN-TK6J-1B6F");
    expect(`${inviteLinkPrefix(null, "https://theprojectnet.com")}PN-TK6J-1B6F`).toBe("https://theprojectnet.com/join/PN-TK6J-1B6F");
    expect(`${inviteLinkPrefix(null, "http://localhost:3000")}PN-TK6J-1B6F`).toBe("http://localhost:3000/join/PN-TK6J-1B6F");
  });
});

describe("SHORT_CODE_PATH", () => {
  it("matches only a bare code as the whole path", () => {
    expect(SHORT_CODE_PATH.exec("/PN-TK6J-1B6F")?.[1]).toBe("PN-TK6J-1B6F");
    expect(SHORT_CODE_PATH.exec("/PN-TK6J-1B6F/")?.[1]).toBe("PN-TK6J-1B6F");
    expect(SHORT_CODE_PATH.exec("/pn-tk6j-1b6f")?.[1]).toBe("pn-tk6j-1b6f");
    for (const other of ["/", "/home", "/join/PN-TK6J-1B6F", "/PN-TK6J-1B6F/extra", "/PN-TK6J", "/PN-TK6J-1B6FX", "/XPN-TK6J-1B6F", "/PN-TK6J-1B6F.png"]) {
      expect(SHORT_CODE_PATH.test(other), other).toBe(false);
    }
  });
});
