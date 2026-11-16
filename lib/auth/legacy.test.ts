import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { users } from "@/lib/db/schema";
import { activateLegacyPending } from "./legacy";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

describe("activateLegacyPending", () => {
  it("activates a member left in pending_verification and stamps the activation time", async () => {
    const m = await makeUser(db, { status: "pending_verification", activatedAt: null, onboardedAt: null });
    const after = await activateLegacyPending(db, m);
    expect(after).toMatchObject({ id: m.id, status: "active" });
    expect(after.activatedAt).not.toBeNull();
    const [row] = await db.select().from(users).where(eq(users.id, m.id));
    expect(row.status).toBe("active");
  });

  it("is idempotent and leaves everyone else alone", async () => {
    const active = await makeUser(db);
    expect(await activateLegacyPending(db, active)).toEqual(active);
    const suspended = await makeUser(db, { status: "suspended" });
    expect((await activateLegacyPending(db, suspended)).status).toBe("suspended");
    const pending = await makeUser(db, { status: "pending_verification", activatedAt: null });
    const once = await activateLegacyPending(db, pending);
    const twice = await activateLegacyPending(db, pending); // a stale copy of the row
    expect(twice.status).toBe("active");
    expect(twice.activatedAt?.getTime()).toBe(once.activatedAt?.getTime());
  });
});
