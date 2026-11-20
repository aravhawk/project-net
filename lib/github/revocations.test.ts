import { beforeEach, describe, expect, it, vi } from "vitest";
import { disconnectGithub, getConnection, saveConnection } from "@/lib/agents/launch-kit";
import type { Db } from "@/lib/db";
import { githubInstallations, githubRevocations } from "@/lib/db/schema";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { fakeGithubClient } from "./fake";
import { retryRevocations, settleRevocation } from "./revocations";

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
});

describe("GitHub revocations", () => {
  const first = { installationId: 21, accountLogin: "first" };
  const second = { installationId: 22, accountLogin: "second" };

  it("keeps a replacement usable while it retries removing the prior installation", async () => {
    const owner = await makeUser(db);
    const other = await makeUser(db);
    const uninstall = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const client = { ...fakeGithubClient(), uninstall };
    await saveConnection(db, owner.id, first, client);
    await saveConnection(db, owner.id, second, client);
    expect(await getConnection(db, owner.id)).toMatchObject(second);
    expect(await db.select().from(githubRevocations)).toMatchObject([{ installationId: first.installationId }]);
    await expect(saveConnection(db, other.id, first, client)).rejects.toThrow("still being removed");
    expect(uninstall.mock.calls).toEqual([[first.installationId]]);

    expect(await retryRevocations(db, client)).toEqual({ confirmed: 1, pending: 0 });
    expect(await retryRevocations(db, client)).toEqual({ confirmed: 0, pending: 0 });
    expect(uninstall.mock.calls).toEqual([[first.installationId], [first.installationId]]);
    expect(await getConnection(db, owner.id)).toMatchObject(second);
    expect(await getConnection(db, other.id)).toBeNull();
  });

  it("blocks reattachment while disconnect is pending and doesn't uninstall already settled work twice", async () => {
    const owner = await makeUser(db);
    const uninstall = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
    const client = { ...fakeGithubClient(), uninstall };
    await saveConnection(db, owner.id, first, client);
    await disconnectGithub(db, owner.id, client);
    expect(await getConnection(db, owner.id)).toBeNull();
    expect(await db.select().from(githubInstallations)).toMatchObject([{ userId: owner.id, ...first }]);
    await expect(saveConnection(db, owner.id, first, client)).rejects.toThrow("still being removed");

    await Promise.all([
      settleRevocation(db, first.installationId, uninstall),
      settleRevocation(db, first.installationId, uninstall),
    ]);
    expect(uninstall.mock.calls).toEqual([[first.installationId], [first.installationId]]);
    expect(await db.select().from(githubInstallations)).toEqual([]);
    expect(await db.select().from(githubRevocations)).toEqual([]);
  });
});
