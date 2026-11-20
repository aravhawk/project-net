import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb } from "@/test/db";
import { makeUser } from "@/test/membership";
import type { Db } from "@/lib/db/core";
import { agentRequests, agentRuns } from "@/lib/db/schema";
import { createRun } from "@/lib/agents/runs";
import { signToken } from "@/lib/agents/signing";
import { parseDraft, type PortfolioJob } from "@/lib/agents/portfolio";

const held = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: async () => held.db }));
vi.mock("next/server", () => ({ after: () => undefined }));

const SECRET = "contract-test-secret-0123456789abcdef";
const APP = "https://app.test";
const job: PortfolioJob = {
  format: "common_app",
  target: null,
  maxLines: 1,
  sources: [{ id: "S1", kind: "project", label: "Study timer", text: "Summary: A timer that lasts 25 minutes.", url: "/e/1" }],
};
const good = JSON.stringify({ lines: [{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }] });
const bad = JSON.stringify({ lines: [{ text: "Built a timer used by 900 people.", sources: ["S1"] }] });

let db: Db;
let runId: string;
let userId: string;
let goAnswers: string[];
let failures: ((url: string, body: Record<string, unknown>) => Response | null)[];
let usagePosts: Record<string, unknown>[];
let goCalls: number;

/** The Worker's own fetches, answered by the app's real route handlers over the test database. */
function stubNetwork() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      if (url.startsWith("https://go.test")) {
        goCalls += 1;
        const content = goAnswers.shift() ?? good;
        return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 100, completion_tokens: 20 }, opencode: { allowance: 0.02 } }), { status: 200, headers: { "content-type": "application/json" } });
      }
      const path = new URL(url).pathname;
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      for (const fail of failures) {
        const answer = fail(path, body);
        if (answer) return answer;
      }
      const request = new Request(url, { method: "POST", headers: init.headers, body: init.body as string });
      if (path === "/api/agents/internal/authorize") return (await import("./authorize/route")).POST(request);
      if (path === "/api/agents/internal/usage") {
        usagePosts.push(body);
        return (await import("./usage/route")).POST(request);
      }
      const id = /\/runs\/([^/]+)\/events$/.exec(path)?.[1];
      if (id) return (await import("./runs/[id]/events/route")).POST(request, { params: Promise.resolve({ id }) } as never);
      return new Response("unexpected " + path, { status: 500 });
    }),
  );
}

async function work(over: Partial<PortfolioJob> = {}) {
  const { default: worker } = await import("@/cloudflare/llm-proxy/src/index");
  const token = await signToken(SECRET, "run", runId, 600);
  const pending: Promise<unknown>[] = [];
  const res = await worker.fetch(
    new Request("https://proxy.test/portfolio", { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify({ ...job, ...over }) }),
    { OPENCODE_GO_API_KEY: "go-key", AGENT_PROXY_SECRET: SECRET, PN_APP_URL: APP, GO_BASE_URL: "https://go.test/v1" },
    { waitUntil: (p) => void pending.push(p) },
  );
  await res.text();
  await Promise.all(pending);
}

beforeEach(async () => {
  vi.stubEnv("AGENT_PROXY_SECRET", SECRET);
  db = await createTestDb();
  held.db = db;
  const user = await makeUser(db);
  userId = user.id;
  const queued = await createRun(db, user.id, { agent: "portfolio", prompt: "Common App activities", title: "Common App activities" });
  await db.update(agentRuns).set({ status: "running", startedAt: new Date() }).where(eq(agentRuns.id, queued.id));
  runId = queued.id;
  goAnswers = [];
  failures = [];
  usagePosts = [];
  goCalls = 0;
  stubNetwork();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const row = async () => (await db.select().from(agentRuns).where(eq(agentRuns.id, runId)))[0];
const requests = () => db.select().from(agentRequests).where(eq(agentRequests.runId, runId));

describe("a Portfolio draft through the Worker and the app's real routes", () => {
  it("meters the member for the draft, one request per model call", async () => {
    await work();
    const run = await row();
    expect(run.status).toBe("done");
    expect(usagePosts).toHaveLength(1);
    expect(usagePosts[0].callId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect((await requests()).length).toBe(1);
    expect(run.usagePct).toBeGreaterThan(0);
  });

  it("meters both calls when the first answer breaks a rule, each under its own call id", async () => {
    goAnswers = [bad, good];
    await work();
    expect(usagePosts.map((p) => p.callId).length).toBe(2);
    expect(new Set(usagePosts.map((p) => p.callId)).size).toBe(2);
    expect((await requests()).length).toBe(2);
    expect((await row()).status).toBe("done");
  });

  it("sends a lost usage report again under the same call id, and is metered once", async () => {
    let first = true;
    failures = [
      (path) => {
        if (path !== "/api/agents/internal/usage" || !first) return null;
        first = false;
        return new Response("lost", { status: 502 });
      },
    ];
    await work();
    expect((await requests()).length).toBe(1);
    expect(usagePosts).toHaveLength(1);
  });

  it("keeps a validated draft when posting the result fails a few times, without asking the model again", async () => {
    let tries = 0;
    failures = [
      (path, body) => {
        if (!path.endsWith("/events") || body.batchId !== "portfolio-final" || tries >= 2) return null;
        tries += 1;
        return new Response("busy", { status: 503 });
      },
    ];
    await work();
    expect(tries).toBe(2);
    expect(goCalls).toBe(1);
    const run = await row();
    expect(run.status).toBe("done");
    const events = await db.query.agentEvents.findMany({ where: (e, { eq: same }) => same(e.runId, runId) });
    const artifact = events.find((e) => e.kind === "artifact");
    expect(parseDraft((artifact?.payload as { text?: string } | undefined)?.text)?.lines).toHaveLength(1);
  });

  it("calls the model once when the same job is delivered twice", async () => {
    await work();
    await work();
    expect(goCalls).toBe(1);
    expect(usagePosts).toHaveLength(1);
    expect(userId).toBeTruthy();
  });

  it("calls the model once when the same job is delivered at the same time", async () => {
    await Promise.all([work(), work()]);
    expect(goCalls).toBe(1);
    expect((await requests()).length).toBe(1);
  });
});
