import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ resendApiKey: undefined as string | undefined }));
vi.mock("@/lib/env", () => ({
  get resendApiKey() {
    return env.resendApiKey;
  },
  mailFrom: "The Project Network <hello@example.org>",
}));

import { escapeHtml, htmlEmail, sendMail, sesMessage } from "./mail";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  env.resendApiKey = undefined;
});

const message = { to: "ada@example.com", subject: "Hello", text: "Plain body\nsecond line", html: "<p>Plain body</p>" };

describe("sendMail", () => {
  it("prepares the SES recipient, bodies, and feedback address", () => {
    expect(sesMessage(message)).toEqual({
      FromEmailAddress: "The Project Network <hello@example.org>",
      FeedbackForwardingEmailAddress: "hello@joinpn.com",
      Destination: { ToAddresses: [message.to] },
      Content: { Simple: { Subject: { Data: message.subject, Charset: "UTF-8" }, Body: {
        Text: { Data: message.text, Charset: "UTF-8" }, Html: { Data: message.html, Charset: "UTF-8" },
      } } },
    });
  });
  it("prints to the console when no provider key is set", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendMail(message)).resolves.toEqual({ id: null });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(info.mock.calls.join("\n")).toContain("ada@example.com");
    expect(info.mock.calls.join("\n")).toContain("second line");
  });

  it("posts to Resend with the sender, recipient and both bodies", async () => {
    env.resendApiKey = "re_test";
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ id: "msg_1" }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendMail(message)).resolves.toEqual({ id: "msg_1" });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer re_test");
    expect(JSON.parse(init.body as string)).toEqual({
      from: "The Project Network <hello@example.org>",
      to: ["ada@example.com"],
      subject: "Hello",
      text: message.text,
      html: message.html,
    });
  });

  it("throws without echoing the provider response when Resend rejects", async () => {
    env.resendApiKey = "re_test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("recipient ada@example.com is invalid", { status: 422 })));
    const err = await sendMail(message).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toContain("422");
    expect((err as Error).message).not.toContain("ada@example.com");
  });
});

describe("htmlEmail", () => {
  it("escapes content and renders one action link", () => {
    const html = htmlEmail({ paragraphs: ["Hi <b>there</b> & welcome"], action: { label: "Open", url: "https://example.org/join/PN-AAAA-BBBB?a=1&b=2" }, footer: 'Code "PN"' });
    expect(html).toContain("Hi &lt;b&gt;there&lt;/b&gt; &amp; welcome");
    expect(html).toContain('href="https://example.org/join/PN-AAAA-BBBB?a=1&amp;b=2"');
    expect(html).not.toContain("<b>there</b>");
    expect(escapeHtml(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;");
  });
});
