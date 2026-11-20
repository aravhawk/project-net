import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { agentRuns } from "@/lib/db/schema";
import { launchKitSlug } from "@/lib/agents/runner-launch";
import { verifyToken } from "@/lib/agents/signing";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import { GET } from "./route";

const SECRET = "test-secret-that-is-long-enough-1234";
const WORKER = "https://apps.example.com";
const RUN_ID = "00000000-0000-4000-8000-000000000001";
const APP_RUN_ID = "00000000-0000-4000-8000-000000000002";
const slug = launchKitSlug(RUN_ID);
const fetchMock = vi.fn<typeof fetch>();
let db: Db;
let viewer: { id: string } | null;

vi.mock("@/lib/auth/api", () => ({ getActiveApiViewer: async () => viewer }));
vi.mock("@/lib/db", () => ({ getDb: async () => db }));

function get(name = "demo.gif", id = RUN_ID, query = "") {
  return GET(new NextRequest(`https://app.example.com/api/agents/runs/${id}/artifacts/${name}${query}`), { params: Promise.resolve({ id, name }) });
}

beforeEach(async () => {
  db = await createTestDb();
  viewer = await makeUser(db);
  await db.insert(agentRuns).values([
    { id: RUN_ID, userId: viewer.id, agent: "launch_kit", prompt: "Launch a timer", appSlug: slug },
    { id: APP_RUN_ID, userId: viewer.id, agent: "ship_it", prompt: "Build a timer" },
  ]);
  vi.stubEnv("APPS_WORKER_URL", WORKER);
  vi.stubEnv("APPS_DOMAIN", "apps.example.com");
  vi.stubEnv("E2B_API_KEY", "test-sandbox");
  vi.stubEnv("AGENT_PROXY_SECRET", SECRET);
  vi.stubEnv("LLM_PROXY_URL", "https://llm.example.com");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("GET Launch Kit artifacts", () => {
  it("reads the owner's file with an artifact token and prevents caching the download", async () => {
    fetchMock.mockResolvedValue(new Response("GIF89a", { headers: { "Content-Type": "image/gif" } }));
    const res = await get("demo.gif", RUN_ID, "?download=1");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("GIF89a");
    expect(res.headers.get("content-type")).toBe("image/gif");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="demo.gif"');
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${WORKER}/_artifact/${slug}/demo.gif`);
    expect(init?.cache).toBe("no-store");
    const token = new Headers(init?.headers).get("authorization")!.replace("Bearer ", "");
    expect(await verifyToken(SECRET, token, "artifact")).toBe(slug);
    expect(await verifyToken(SECRET, token, "deploy")).toBeNull();
  });

  it("rejects signed-out and non-owner requests without reading storage", async () => {
    viewer = null;
    const signedOut = await get();
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("cache-control")).toBe("private, no-store");
    viewer = await makeUser(db);
    const denied = await get();
    expect(denied.status).toBe(404);
    expect(denied.headers.get("cache-control")).toBe("private, no-store");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("only looks up approved names for Launch Kit runs", async () => {
    for (const res of [await get("other.png"), await get("demo.gif", APP_RUN_ID), await get("demo.gif", "invalid-id")]) {
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an uncached 404 for a missing artifact", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 404 }));
    const res = await get();
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("returns an uncached 503 for rejected requests or an unreachable Worker", async () => {
    fetchMock.mockResolvedValueOnce(new Response("upstream details", { status: 500 })).mockRejectedValueOnce(new Error("upstream details"));
    for (let i = 0; i < 2; i += 1) {
      const res = await get();
      expect(res.status).toBe(503);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.text()).not.toContain("upstream details");
    }
  });
});
