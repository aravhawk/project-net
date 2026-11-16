import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("invitation links and the invitation email", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://theprojectnet.com");
  });
  afterEach(() => vi.unstubAllEnvs());

  const load = () => import("./email");
  const args = { inviterName: "Heram Nagabhairu", code: "PN-TK6J-1B6F", expiresAt: new Date("2026-11-30T00:00:00Z") };

  it("uses the long link when short links are off", async () => {
    vi.stubEnv("INVITE_LINK_BASE_URL", "");
    const { inviteUrl, buildInviteEmail } = await load();
    expect(inviteUrl("PN-TK6J-1B6F")).toBe("https://theprojectnet.com/join/PN-TK6J-1B6F");
    expect(buildInviteEmail(args).text).toContain("https://theprojectnet.com/join/PN-TK6J-1B6F");
  });

  it("uses the short link, in the app and in the email, when INVITE_LINK_BASE_URL is set", async () => {
    vi.stubEnv("INVITE_LINK_BASE_URL", "https://joinpn.com");
    const { inviteUrl, buildInviteEmail } = await load();
    expect(inviteUrl("PN-TK6J-1B6F")).toBe("https://joinpn.com/PN-TK6J-1B6F");
    const mail = buildInviteEmail(args);
    expect(mail.text).toContain("\nhttps://joinpn.com/PN-TK6J-1B6F\n");
    expect(mail.html).toContain('href="https://joinpn.com/PN-TK6J-1B6F"');
    expect(mail.text).not.toContain("/join/");
  });

  it("ignores an unusable value instead of sending out a broken link", async () => {
    vi.stubEnv("INVITE_LINK_BASE_URL", "joinpn.com/join");
    const { inviteUrl } = await load();
    expect(inviteUrl("PN-TK6J-1B6F")).toBe("https://theprojectnet.com/join/PN-TK6J-1B6F");
  });
});
