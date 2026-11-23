import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { users } from "@/lib/db/schema";

const mocks = vi.hoisted(() => ({ db: null as unknown, getIdentity: vi.fn(), getIdentityProof: vi.fn() }));
vi.mock("@/lib/db", () => ({ getDb: async () => mocks.db }));
vi.mock("./identity", () => ({ getIdentity: mocks.getIdentity, getIdentityProof: mocks.getIdentityProof }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

import { getViewer } from "./viewer";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  mocks.db = db;
  mocks.getIdentity.mockResolvedValue({ id: "user_new", email: null });
});

describe("getViewer first sign-in linking (#11)", () => {
  it("does not link a prepared row to a session whose address is only claimed, and links one that is proven", async () => {
    const prepared = await makeUser(db, { email: "root@example.org", role: "founder", identityId: null });
    mocks.getIdentityProof.mockResolvedValue({ email: "root@example.org", proven: false });
    expect(await getViewer()).toBeNull();
    expect((await db.select().from(users).where(eq(users.id, prepared.id)))[0].identityId).toBeNull();

    mocks.getIdentityProof.mockResolvedValue({ email: "root@example.org", proven: true });
    expect(await getViewer()).toMatchObject({ id: prepared.id, role: "founder" });
    expect((await db.select().from(users).where(eq(users.id, prepared.id)))[0].identityId).toBe("user_new");
  });
});
