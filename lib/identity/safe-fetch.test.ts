import { afterEach, describe, expect, it } from "vitest";
import {
  __setLookupForTests,
  __setTxtForTests,
  isPublicAddress,
  normalizeDomain,
  normalizeHostname,
  resolveTxtRecords,
  safeFetchText,
} from "./safe-fetch";

afterEach(() => {
  __setLookupForTests(null);
  __setTxtForTests(null);
});

describe("isPublicAddress", () => {
  it("allows global unicast addresses", () => {
    for (const a of ["93.184.216.34", "8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e"]) {
      expect(isPublicAddress(a), a).toBe(true);
    }
  });

  it("rejects private, loopback, link-local, metadata, CGNAT, multicast and reserved ranges", () => {
    for (const a of [
      "0.0.0.0", "10.0.0.5", "10.255.255.255", "100.64.0.1", "127.0.0.1", "127.1.2.3", "169.254.169.254",
      "172.16.0.1", "172.31.255.255", "192.168.1.1", "192.0.2.4", "198.18.0.1", "198.51.100.9", "203.0.113.9",
      "224.0.0.1", "239.255.255.250", "240.0.0.1", "255.255.255.255",
      "::", "::1", "fe80::1", "fc00::1", "fd12:3456::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:7f00:1",
      "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::1", "2001:db8::1", "fe80::1%eth0",
    ]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
  });

  it("rejects things that are not addresses", () => {
    for (const a of ["", "example.com", "999.1.1.1", "1.1.1", "0x7f.0.0.1", "2130706433", "localhost"]) {
      expect(isPublicAddress(a), a).toBe(false);
    }
  });
});

describe("normalizeHostname / normalizeDomain", () => {
  it("accepts valid public domains and lowercases them", () => {
    expect(normalizeHostname("Ada.Dev")).toBe("ada.dev");
    expect(normalizeHostname("sub.example.co.uk")).toBe("sub.example.co.uk");
    expect(normalizeHostname("example.com.")).toBe("example.com");
    expect(normalizeHostname("münchen.de")).toBe("xn--mnchen-3ya.de");
  });

  it("rejects IPs, single labels, internal suffixes, shared suffixes, and bad syntax", () => {
    for (const h of [
      "localhost", "127.0.0.1", "[::1]", "10.0.0.1", "1.2.3.4", "intranet", "printer.local", "db.internal",
      "foo.localhost", "a_b.example.com", "-a.example.com", "a-.example.com", "exa mple.com", "example..com",
      "example.c", "example.123", "github.io", "co.uk", "x.test", "x.onion", "x".repeat(64) + ".com", "", "a.b".repeat(100),
    ]) {
      expect(normalizeHostname(h), h).toBeNull();
    }
    expect(normalizeHostname("ada.github.io")).toBe("ada.github.io");
  });

  it("extracts a domain from what members type", () => {
    expect(normalizeDomain("https://www.Ada.dev/about?x=1#y")).toBe("ada.dev");
    expect(normalizeDomain("  ada.dev  ")).toBe("ada.dev");
    expect(normalizeDomain("http://ada.dev")).toBe("ada.dev");
    expect(normalizeDomain("www.ada.dev")).toBe("ada.dev");
    for (const bad of ["ada.dev:8080", "user@ada.dev", "https://127.0.0.1/", "localhost", "ada dev", "", "javascript:alert(1)", "//ada.dev"]) {
      expect(normalizeDomain(bad), bad).toBeNull();
    }
  });
});

describe("safeFetchText refuses unsafe targets before connecting", () => {
  const opts = { maxBytes: 1024, timeoutMs: 1000 };

  it("rejects non-https, ports, credentials, IP literals and internal names", async () => {
    for (const url of [
      "http://example.com/", "ftp://example.com/", "https://example.com:8443/", "https://user:pw@example.com/",
      "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd", "not a url", "https://printer.local/",
    ]) {
      await expect(safeFetchText(url, opts), url).rejects.toMatchObject({ name: "SafeFetchError" });
    }
  });

  it("rejects hosts that resolve to private addresses", async () => {
    for (const addr of ["127.0.0.1", "10.1.2.3", "169.254.169.254", "192.168.0.10", "::1", "fd00::1"]) {
      __setLookupForTests(async () => [{ address: addr, family: addr.includes(":") ? 6 : 4 }]);
      await expect(safeFetchText("https://evil.example.com/", opts), addr).rejects.toMatchObject({ code: "blocked_address" });
    }
  });

  it("rejects mixed public and private answers (rebinding)", async () => {
    __setLookupForTests(async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    await expect(safeFetchText("https://evil.example.com/", opts)).rejects.toMatchObject({ code: "blocked_address" });
  });

  it("reports DNS failure", async () => {
    __setLookupForTests(async () => {
      throw new Error("ENOTFOUND");
    });
    await expect(safeFetchText("https://nope.example.com/", opts)).rejects.toMatchObject({ code: "dns" });
    __setLookupForTests(async () => []);
    await expect(safeFetchText("https://nope.example.com/", opts)).rejects.toMatchObject({ code: "dns" });
  });
});

describe("resolveTxtRecords", () => {
  it("joins chunks, swallows resolver errors, and refuses invalid names", async () => {
    __setTxtForTests(async () => [["pn-verify=", "abc"], ["v=spf1"]]);
    expect(await resolveTxtRecords("_theprojectz.ada.dev")).toEqual(["pn-verify=abc", "v=spf1"]);
    __setTxtForTests(async () => {
      throw new Error("ENODATA");
    });
    expect(await resolveTxtRecords("_theprojectz.ada.dev")).toEqual([]);
    __setTxtForTests(async () => [["x"]]);
    expect(await resolveTxtRecords("_theprojectz.localhost")).toEqual([]);
    expect(await resolveTxtRecords("_theprojectz.127.0.0.1")).toEqual([]);
  });
});
