import { afterEach, describe, expect, it } from "vitest";
import { __setLookupForTests, __setTxtForTests } from "./safe-fetch";
import { checkDomainOwnership, claimInstructions, htmlToText, newClaimToken } from "./domain";

afterEach(() => {
  __setLookupForTests(null);
  __setTxtForTests(null);
});

describe("claims", () => {
  it("generates unguessable tokens and instructions", () => {
    const a = newClaimToken();
    const b = newClaimToken();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
    expect(claimInstructions("ada.dev", a)).toEqual({
      dnsName: "_theprojectz.ada.dev",
      dnsType: "TXT",
      dnsValue: `pn-verify=${a}`,
      fileUrl: "https://ada.dev/.well-known/theprojectz-verify.txt",
      fileBody: `pn-verify=${a}`,
    });
  });
});

describe("checkDomainOwnership via DNS", () => {
  it("accepts the exact TXT record", async () => {
    __setTxtForTests(async (name) => {
      expect(name).toBe("_theprojectz.ada.dev");
      return [["v=spf1 -all"], ["pn-verify=abc123"]];
    });
    expect(await checkDomainOwnership("ada.dev", "abc123")).toEqual({ ok: true, method: "dns" });
  });

  it("accepts a record split into chunks", async () => {
    __setTxtForTests(async () => [["pn-verify=ab", "c123"]]);
    expect(await checkDomainOwnership("ada.dev", "abc123")).toEqual({ ok: true, method: "dns" });
  });

  it("does not accept a different or longer token", async () => {
    __setLookupForTests(async () => {
      throw new Error("ENOTFOUND");
    });
    for (const rec of ["pn-verify=abc1234", "pn-verify=abc12", "xpn-verify=abc123", "abc123", "pn-verify=ABC123"]) {
      __setTxtForTests(async () => [[rec]]);
      expect(await checkDomainOwnership("ada.dev", "abc123"), rec).toEqual({ ok: false, reason: "unreachable" });
    }
  });
});

describe("htmlToText", () => {
  it("strips scripts, styles, tags and comments and decodes entities", () => {
    const html = `<html><head><style>p{color:red}</style><script>var name="Evil Name"</script></head>
      <body><!-- Hidden Comment --><h1>Ada &amp; Lovelace</h1><p>Hi, I&#39;m <b>Ada</b> L&#x00F6;velace</p></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain("Ada & Lovelace");
    expect(text).toContain("I'm Ada Lövelace");
    expect(text).not.toContain("Evil Name");
    expect(text).not.toContain("Hidden Comment");
    expect(text).not.toContain("color:red");
  });
});
