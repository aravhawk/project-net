import { afterEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.hoisted(() => vi.fn<(m: { idempotencyKey?: string }) => Promise<{ id: null }>>(async () => ({ id: null })));
vi.mock("@/lib/mail", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/mail")>()), sendMail }));

import { sendDeletionNotice } from "./email";

afterEach(() => sendMail.mockClear());

const keys = () => sendMail.mock.calls.map(([m]) => m.idempotencyKey);

describe("sendDeletionNotice", () => {
  const deletesOn = new Date("2026-12-28T00:00:00Z");

  it("sends one notice per deletion request, however often the send is retried", async () => {
    await sendDeletionNotice({ userId: "u1", to: "ada@example.org", deletesOn });
    await sendDeletionNotice({ userId: "u1", to: "ada@example.org", deletesOn });
    expect(keys()[0]).toBe(`account-deletion:u1:${deletesOn.getTime()}`);
    expect(keys()[1]).toBe(keys()[0]);
  });

  it("uses a new key for a later request, after the member cancelled, and for another member", async () => {
    await sendDeletionNotice({ userId: "u1", to: "ada@example.org", deletesOn });
    await sendDeletionNotice({ userId: "u1", to: "ada@example.org", deletesOn: new Date("2027-02-01T00:00:00Z") });
    await sendDeletionNotice({ userId: "u2", to: "bo@example.org", deletesOn });
    expect(new Set(keys()).size).toBe(3);
  });
});
