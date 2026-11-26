import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmail } from "./nightmail";

const message = {
  to: "ada@example.com",
  subject: "Your registration is confirmed",
  text: "Your registration was accepted.",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Nightmail sendEmail", () => {
  it("posts a plain transactional email with bearer auth and an idempotency key", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
    const queued = { id: "email_1", status: "queued", simulated: false };
    const fetchSpy = vi.fn<(request: Request) => Promise<Response>>(async () => Response.json(queued, { status: 202 }));
    vi.stubGlobal("fetch", fetchSpy);

    await expect(sendEmail(message, "registration-1")).resolves.toEqual(queued);
    const [request] = fetchSpy.mock.calls[0];
    expect(request.url).toBe("https://nightmail.dev/v1/emails/send");
    expect(request.method).toBe("POST");
    expect(request.headers.get("Authorization")).toBe("Bearer fake-nightmail-key");
    expect(request.headers.get("Idempotency-Key")).toBe("registration-1");
    await expect(request.json()).resolves.toEqual({
      ...message,
      from: "hello@heram-nagabhairus-hf.nightmail.email",
      kind: "transactional",
    });
  });

  it("fails before making a request when the key is missing", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", undefined);
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(sendEmail(message, "registration-1")).rejects.toThrow("NIGHTMAIL_API_KEY is not set");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not include the provider body in failures", async () => {
    vi.stubEnv("NIGHTMAIL_API_KEY", "fake-nightmail-key");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: message.to } }, { status: 422 })));

    await expect(sendEmail(message, "registration-1")).rejects.toThrow(/^Nightmail send failed \(HTTP 422\)$/);
  });
});
