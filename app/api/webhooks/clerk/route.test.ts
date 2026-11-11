import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SECRET_BYTES = Buffer.from("a-test-signing-secret-of-some-length");
const SECRET = `whsec_${SECRET_BYTES.toString("base64")}`;

function signed(body: string, { id = "msg_1", at = Math.floor(Date.now() / 1000), secret = SECRET_BYTES } = {}) {
  const mac = createHmac("sha256", secret).update(`${id}.${at}.${body}`).digest("base64");
  return new Request("http://localhost/api/webhooks/clerk", {
    method: "POST",
    body,
    headers: { "svix-id": id, "svix-timestamp": String(at), "svix-signature": `v1,${mac}`, "content-type": "application/json" },
  });
}
const payload = (type: string, data: object) => JSON.stringify({ type, data, object: "event", timestamp: Date.now(), instance_id: "ins_1", event_attributes: {} });

describe("POST /api/webhooks/clerk", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("answers 503 when no signing secret is configured", async () => {
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", "");
    const { POST } = await import("./route");
    const res = await POST(signed(payload("user.deleted", { id: "user_1", deleted: true })) as never);
    expect(res.status).toBe(503);
  });

  it("rejects unsigned, wrongly signed and stale requests with 400 and touches nothing", async () => {
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", SECRET);
    const { POST } = await import("./route");
    const body = payload("user.deleted", { id: "user_1", deleted: true });
    expect((await POST(new Request("http://localhost/api/webhooks/clerk", { method: "POST", body }) as never)).status).toBe(400);
    expect((await POST(signed(body, { secret: Buffer.from("another-secret-entirely") }) as never)).status).toBe(400);
    expect((await POST(signed(body, { at: Math.floor(Date.now() / 1000) - 3600 }) as never)).status).toBe(400);
  });

  it("accepts a correctly signed event and applies it", async () => {
    vi.stubEnv("CLERK_WEBHOOK_SIGNING_SECRET", SECRET);
    const { getDb } = await import("@/lib/db");
    const { users } = await import("@/lib/db/schema");
    const { eq } = await import("drizzle-orm");
    const db = await getDb();
    const [member] = await db
      .insert(users)
      .values({ email: "hook@example.org", handle: "hook_user", legalName: "Hook User", status: "active", identityId: "user_hook" })
      .returning();

    const { POST } = await import("./route");
    const res = await POST(signed(payload("user.deleted", { id: "user_hook", deleted: true, object: "user" })) as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, action: "deletion_requested" });
    expect((await db.select().from(users).where(eq(users.id, member.id)))[0].deletionRequestedAt).not.toBeNull();
  });
});
