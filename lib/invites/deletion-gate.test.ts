import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { users } from "@/lib/db/schema";
import { requestAccountDeletion } from "@/lib/account/deletion";
import { issueInvite, lookupInviteForJoin } from "./service";

describe("invitations and account deletion", () => {
  it("a member who asked to delete can no longer issue invitations, and their open ones stop working", async () => {
    const db = await createTestDb();
    const issuer = await makeUser(db);
    const invite = await issueInvite(db, issuer.id, {});
    expect(await lookupInviteForJoin(db, invite.code)).not.toBeNull();

    await requestAccountDeletion(db, issuer.id);
    expect(await lookupInviteForJoin(db, invite.code)).toBeNull();
    await expect(issueInvite(db, issuer.id, {})).rejects.toMatchObject({ code: "not_active" });

    // cancelling the request restores the ability to invite (a fresh invitation; the old one stays revoked)
    await db.update(users).set({ deletionRequestedAt: null }).where(eq(users.id, issuer.id));
    expect(await lookupInviteForJoin(db, invite.code)).toBeNull();
    await expect(issueInvite(db, issuer.id, {})).resolves.toMatchObject({ status: "open" });
  });
});
