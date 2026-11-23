import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { findOrCreateClerkUser, upsertAdministrator, type AdministratorSpec } from "./provision";

const spec: AdministratorSpec = { email: "root@example.org", name: "Root Admin", handle: "rootadmin", memberNo: 0 };

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});
afterEach(() => vi.unstubAllGlobals());

describe("upsertAdministrator (#11)", () => {
  it("does not hand the role to a member who already signed in without the identity the caller trusts", async () => {
    await makeUser(db, { email: spec.email, handle: "someone", identityId: "user_member", memberNo: 7 });
    await expect(upsertAdministrator(db, spec, null)).rejects.toThrow(/already belongs to a member who has signed in/);
    await expect(upsertAdministrator(db, spec, "user_other")).rejects.toThrow(/already belongs to a member who has signed in/);
    const promoted = await upsertAdministrator(db, spec, "user_member");
    expect(promoted.user).toMatchObject({ role: "founder", identityId: "user_member" });
  });

  it("still prepares a row for an address nobody has signed in with, and updates an existing administrator", async () => {
    const first = await upsertAdministrator(db, spec, null);
    expect(first).toMatchObject({ created: true, user: { role: "founder", identityId: null } });
    const again = await upsertAdministrator(db, spec, null);
    expect(again).toMatchObject({ created: false, user: { role: "founder" } });
    const linked = await upsertAdministrator(db, spec, "user_root");
    expect(linked.user.identityId).toBe("user_root");
    expect((await upsertAdministrator(db, spec, null)).user.identityId).toBe("user_root");
  });
});

describe("findOrCreateClerkUser (#11)", () => {
  const stub = (answers: unknown[]) => {
    const fetchStub = vi.fn(async () => new Response(JSON.stringify(answers.shift()), { status: 200 }));
    vi.stubGlobal("fetch", fetchStub);
    return fetchStub;
  };

  it("takes a Clerk user only when Clerk has verified the address, never one that merely lists it", async () => {
    stub([[{ id: "user_claimed", email_addresses: [{ email_address: spec.email, verification: { status: "unverified" } }] }]]);
    await expect(findOrCreateClerkUser("sk_test", spec)).rejects.toThrow(/has not verified that address/);
    stub([[{ id: "user_real", email_addresses: [{ email_address: "Root@Example.org", verification: { status: "verified" } }] }]]);
    expect(await findOrCreateClerkUser("sk_test", spec)).toBe("user_real");
  });

  it("creates the Clerk user when there is none", async () => {
    const fetchStub = stub([[], { id: "user_new" }]);
    expect(await findOrCreateClerkUser("sk_test", spec)).toBe("user_new");
    expect(fetchStub).toHaveBeenCalledTimes(2);
  });
});
