import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getConnection, saveConnection } from "@/lib/agents/launch-kit";
import type { Db } from "@/lib/db";
import { githubInstallations, githubRevocations, users, type User } from "@/lib/db/schema";
import { UserError } from "@/lib/errors";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { createInstallState, installCallback } from "./app-routes";
import type { GithubClient } from "./app";
import { fakeGithubClient } from "./fake";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn<() => Promise<Db>>(),
  getViewer: vi.fn<() => Promise<User | null>>(),
  getGithubClient: vi.fn<() => GithubClient>(),
}));

vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));
vi.mock("@/lib/auth/viewer", () => ({ getViewer: mocks.getViewer }));
vi.mock("./app", async (importOriginal) => ({
  ...await importOriginal<typeof import("./app")>(),
  getGithubClient: mocks.getGithubClient,
}));

let db: Db;
const uninstall = vi.fn<GithubClient["uninstall"]>();
const completeInstall = vi.fn<GithubClient["completeInstall"]>();

beforeEach(async () => {
  db = await createTestDb();
  mocks.getDb.mockResolvedValue(db);
  mocks.getGithubClient.mockReturnValue({ ...fakeGithubClient(), uninstall, completeInstall });
  uninstall.mockReset().mockRejectedValue(new Error("offline"));
  completeInstall.mockReset().mockResolvedValue({ accountLogin: "octocat" });
});

function callback(userId: string, stateOverride?: string) {
  const { cookie, state } = createInstallState(userId);
  return installCallback(new NextRequest(`https://example.test/api/github/app/callback?installation_id=17&code=github-code&state=${stateOverride ?? state}`, {
    headers: { cookie: `pn_gh_app=${cookie}` },
  }));
}

describe("GitHub install callback", () => {
  it("attaches a verified installation for the signed-in active member", async () => {
    const member = await makeUser(db);
    mocks.getViewer.mockResolvedValue(member);
    const response = await callback(member.id);
    expect(new URL(response.headers.get("location")!).search).toBe("");
    expect(await getConnection(db, member.id)).toMatchObject({ installationId: 17, accountLogin: "octocat" });
    expect(uninstall).not.toHaveBeenCalled();
  });

  it.each(["suspended", "deletion requested", "erased", "signed out"])("queues only the verified installation when the member is %s", async (state) => {
    const member = await makeUser(db);
    mocks.getViewer.mockResolvedValue(state === "erased" || state === "signed out" ? null : member);
    if (state === "suspended") await db.update(users).set({ status: "suspended" }).where(eq(users.id, member.id));
    if (state === "deletion requested") await db.update(users).set({ deletionRequestedAt: new Date() }).where(eq(users.id, member.id));
    if (state === "erased") await db.delete(users).where(eq(users.id, member.id));

    const response = await callback(member.id);
    expect(new URL(response.headers.get("location")!).searchParams.get("github")).toBe("forbidden");
    expect(completeInstall).toHaveBeenCalledWith({ installationId: 17, code: "github-code" });
    expect(uninstall).toHaveBeenCalledWith(17);
    expect(await db.select().from(githubInstallations)).toEqual([]);
    expect(await db.select().from(githubRevocations)).toMatchObject([{ installationId: 17 }]);
  });

  it("does not revoke another member's active installation", async () => {
    const owner = await makeUser(db);
    const suspended = await makeUser(db, { status: "suspended" });
    await saveConnection(db, owner.id, { installationId: 17, accountLogin: "octocat" }, null);
    mocks.getViewer.mockResolvedValue(suspended);
    const response = await callback(suspended.id);
    expect(new URL(response.headers.get("location")!).searchParams.get("github")).toBe("forbidden");
    expect(uninstall).not.toHaveBeenCalled();
    expect(await db.select().from(githubRevocations)).toEqual([]);
    expect(await getConnection(db, owner.id)).toMatchObject({ installationId: 17 });
  });

  it("does not act on an installation without a matching state and GitHub ownership proof", async () => {
    const member = await makeUser(db);
    mocks.getViewer.mockResolvedValue(null);
    await callback(member.id, "forged");
    expect(completeInstall).not.toHaveBeenCalled();
    completeInstall.mockRejectedValue(new UserError("not the owner", "forbidden"));
    await callback(member.id);
    expect(uninstall).not.toHaveBeenCalled();
    expect(await db.select().from(githubInstallations)).toEqual([]);
    expect(await db.select().from(githubRevocations)).toEqual([]);
  });
});
