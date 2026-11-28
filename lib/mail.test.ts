import { afterEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ mailFrom: "The Project Network <hello@example.org>" }));
vi.mock("@/lib/env", () => ({
  get mailFrom() {
    return env.mailFrom;
  },
}));

import { escapeHtml, htmlEmail, sendMail } from "./mail";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  env.mailFrom = "The Project Network <hello@example.org>";
});

const message = { to: "ada@example.com", subject: "Hello", text: "Plain body\nsecond line", html: "<p>Plain body</p>" };

describe("sendMail", () => {
  it("prints to the console when no provider key is set", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", undefined);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendMail(message)).resolves.toEqual({ id: null });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(info.mock.calls.join("\n")).toContain("ada@example.com");
    expect(info.mock.calls.join("\n")).toContain("second line");
  });

  it("posts to Nightmail with the sender, recipient, both bodies and a distinct key per message", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
    const fetchSpy = vi.fn<(request: Request) => Promise<Response>>(async () =>
      Response.json({ id: "msg_1", status: "queued", simulated: false }, { status: 202 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendMail(message)).resolves.toEqual({ id: "msg_1" });
    await sendMail(message);
    const [[first], [second]] = fetchSpy.mock.calls;
    expect(first.url).toBe("https://nightmail.dev/v1/emails/send");
    expect(first.headers.get("Authorization")).toBe("Bearer fake-nightmail-key");
    expect(first.headers.get("Idempotency-Key")).toBeTruthy();
    expect(second.headers.get("Idempotency-Key")).not.toBe(first.headers.get("Idempotency-Key"));
    await expect(first.json()).resolves.toEqual({
      from: "hello@example.org",
      fromName: "The Project Network",
      to: "ada@example.com",
      subject: "Hello",
      text: message.text,
      html: message.html,
      kind: "transactional",
      tracking: false,
    });
  });

  it("sends a retry of the same message under the key the caller gave", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
    const fetchSpy = vi.fn<(request: Request) => Promise<Response>>(async () =>
      Response.json({ id: "msg_1", status: "queued", simulated: false }, { status: 202 }),
    );
    vi.stubGlobal("fetch", fetchSpy);
    await sendMail({ ...message, idempotencyKey: "invite:abc" });
    await sendMail({ ...message, idempotencyKey: "invite:abc" });
    await sendMail({ ...message, idempotencyKey: "invite:def" });
    const keys = fetchSpy.mock.calls.map(([request]) => request.headers.get("Idempotency-Key"));
    expect(keys).toEqual(["invite:abc", "invite:abc", "invite:def"]);
    await expect(fetchSpy.mock.calls[0][0].json()).resolves.not.toHaveProperty("idempotencyKey");
  });

  it("accepts a sender without a display name", async () => {
    env.mailFrom = "hello@example.org";
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
    const fetchSpy = vi.fn<(request: Request) => Promise<Response>>(async () =>
      Response.json({ id: "msg_1", status: "queued", simulated: false }, { status: 202 }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await sendMail(message);
    const body = await fetchSpy.mock.calls[0][0].json();
    expect(body.from).toBe("hello@example.org");
    expect(body).not.toHaveProperty("fromName");
  });

  it("throws without echoing the provider response when Nightmail rejects", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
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
