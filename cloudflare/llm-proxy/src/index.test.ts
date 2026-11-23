import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GO_MAX_TOKENS } from "../../../lib/agents/models";
import { signToken, verifyBody } from "../../../lib/agents/signing";
import worker, { flushUsageOutbox, MAX_CHAT_BODY_BYTES, MAX_EVENTS_BODY_BYTES, MAX_EVENTS_PER_BATCH, type Env, type KvLike } from "./index";

const SECRET = "test-secret";
const env: Env = { OPENCODE_GO_API_KEY: "go-key", AGENT_PROXY_SECRET: SECRET, PN_APP_URL: "https://app.test/", GO_BASE_URL: "https://go.test/v1" };
const ROUTE = { model: "glm-5", effort: "high", fallbacks: [{ model: "kimi-k3", effort: "low" }, { model: "deepseek-v4", effort: null }] };

type Call = { url: string; init: RequestInit; json: Record<string, unknown> | null; headers: Headers };
let calls: Call[];
let goHandler: (call: Call, index: number) => Response | Promise<Response>;
let authorizeHandler: () => Response | Promise<Response>;
let usageHandler: () => Response | Promise<Response>;
let pending: Promise<unknown>[];

const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
const flush = async () => void (await Promise.all(pending));

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function sse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeEach(() => {
  calls = [];
  pending = [];
  authorizeHandler = () => json({ allowed: true, route: ROUTE });
  usageHandler = () => new Response(null, { status: 204 });
  goHandler = () => json({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      const headers = new Headers(init.headers);
      const call: Call = { url, init, headers, json: typeof init.body === "string" ? JSON.parse(init.body) : null };
      calls.push(call);
      if (url.endsWith("/api/agents/internal/authorize")) return authorizeHandler();
      if (url.endsWith("/api/agents/internal/usage")) return usageHandler();
      if (url.includes("/events")) return new Response(null, { status: 204 });
      const goCalls = calls.filter((c) => c.url.startsWith("https://go.test"));
      return goHandler(call, goCalls.length - 1);
    }),
  );
});

afterEach(async () => {
  await flush();
  vi.unstubAllGlobals();
});

const goCalls = () => calls.filter((c) => c.url.startsWith("https://go.test"));
const usageCalls = () => calls.filter((c) => c.url.endsWith("/api/agents/internal/usage"));

async function runToken() {
  return signToken(SECRET, "run", "run_123", 600);
}

async function chat(body: unknown, init: { token?: string | null; headers?: Record<string, string> } = {}) {
  const token = init.token === undefined ? await runToken() : init.token;
  const headers: Record<string, string> = { "content-type": "application/json", ...init.headers };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(
    new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }),
    env,
    ctx,
  );
}

const basic = (extra: Record<string, unknown> = {}) => ({ model: "build", messages: [{ role: "user", content: "hi" }], ...extra });

function kv(): KvLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    put: async (key, value) => void store.set(key, value),
    get: async (key) => store.get(key) ?? null,
    delete: async (key) => void store.delete(key),
    list: async ({ prefix = "" } = {}) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
  };
}

describe("usage reports that the app cannot take (#8)", () => {
  it("sends the same call id to authorize and to the usage report", async () => {
    await (await chat(basic())).text();
    await flush();
    const authorize = calls.find((c) => c.url.endsWith("/api/agents/internal/authorize"))!;
    expect(authorize.json?.callId).toEqual(expect.any(String));
    expect(usageCalls()[0].json?.callId).toBe(authorize.json?.callId);
  });

  it("queues the report under its call id when the app fails twice, and delivers it later, once", async () => {
    const outbox = kv();
    const withOutbox = { ...env, USAGE_OUTBOX: outbox };
    usageHandler = () => new Response("down", { status: 503 });
    goHandler = () => json({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, opencode: { allowance: 0.25 } } });
    const res = await worker.fetch(new Request("https://proxy.test/v1/chat/completions", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await runToken()}` }, body: JSON.stringify(basic()) }), withOutbox, ctx);
    await res.text();
    await flush();
    expect(usageCalls()).toHaveLength(2);
    expect([...outbox.store.keys()]).toHaveLength(1);
    const [key, body] = [...outbox.store.entries()][0];
    const queued = JSON.parse(body);
    expect(key).toBe(`usage:run_123:${queued.callId}`);
    expect(queued).toMatchObject({ runId: "run_123", usagePct: 0.25 });

    expect(await flushUsageOutbox(withOutbox)).toBe(1);
    expect(outbox.store.size).toBe(1);
    usageHandler = () => new Response(null, { status: 204 });
    expect(await flushUsageOutbox(withOutbox)).toBe(0);
    expect(outbox.store.size).toBe(0);
    expect(usageCalls().at(-1)?.json).toMatchObject({ callId: queued.callId, usagePct: 0.25 });
  });

  it("drops a queued report the app will never accept, but keeps one it rejected for being busy", async () => {
    const outbox = kv();
    const withOutbox = { ...env, USAGE_OUTBOX: outbox };
    await outbox.put("usage:run_1:call-aaaa-0001", JSON.stringify({ runId: "run_1", callId: "call-aaaa-0001" }));
    await outbox.put("usage:run_2:call-bbbb-0002", JSON.stringify({ runId: "run_2", callId: "call-bbbb-0002" }));
    usageHandler = () => new Response("{}", { status: 429 });
    expect(await flushUsageOutbox(withOutbox)).toBe(2);
    usageHandler = () => new Response("{}", { status: 404 });
    expect(await flushUsageOutbox(withOutbox)).toBe(0);
    expect(outbox.store.size).toBe(0);
  });

  it("does nothing without an outbox, and the scheduled handler flushes it", async () => {
    expect(await flushUsageOutbox(env)).toBe(0);
    const outbox = kv();
    await outbox.put("usage:run_1:call-aaaa-0001", "{}");
    await worker.scheduled({}, { ...env, USAGE_OUTBOX: outbox }, ctx);
    await flush();
    expect(outbox.store.size).toBe(0);
  });
});

describe("routes", () => {
  it("answers health without a token", async () => {
    const res = await worker.fetch(new Request("https://proxy.test/health"), env, ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("returns 404 for unknown paths and 405 for the wrong method, with no CORS headers", async () => {
    const missing = await worker.fetch(new Request("https://proxy.test/nope"), env, ctx);
    expect(missing.status).toBe(404);
    const wrong = await worker.fetch(new Request("https://proxy.test/v1/chat/completions"), env, ctx);
    expect(wrong.status).toBe(405);
    const preflight = await worker.fetch(
      new Request("https://proxy.test/v1/chat/completions", { method: "OPTIONS", headers: { origin: "https://evil.test", "access-control-request-method": "POST" } }),
      env,
      ctx,
    );
    expect(preflight.status).toBe(405);
    for (const res of [missing, wrong, preflight]) expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses to run when a secret is missing", async () => {
    const res = await worker.fetch(new Request("https://proxy.test/events", { method: "POST" }), { ...env, AGENT_PROXY_SECRET: "" }, ctx);
    expect(res.status).toBe(500);
  });
});

describe("authentication", () => {
  it.each([
    ["no token", null],
    ["a garbage token", "nonsense"],
    ["a token signed with another secret", "v1.run.run_123.9999999999.deadbeef"],
  ])("rejects %s with an OpenAI style 401", async (_name, token) => {
    const res = await chat(basic(), { token });
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toMatchObject({ type: "invalid_request_error", code: "invalid_api_key" });
    expect(calls).toHaveLength(0);
  });

  it("rejects an expired token and a deploy token", async () => {
    const expired = await signToken(SECRET, "run", "run_123", -10);
    expect((await chat(basic(), { token: expired })).status).toBe(401);
    const deploy = await signToken(SECRET, "deploy", "run_123", 600);
    expect((await chat(basic(), { token: deploy })).status).toBe(401);
  });

  it("rejects a malformed authorization header", async () => {
    const res = await chat(basic(), { token: null, headers: { authorization: `Token ${await runToken()}` } });
    expect(res.status).toBe(401);
  });
});

describe("request validation", () => {
  it("rejects invalid JSON, a missing messages array and an unknown role", async () => {
    expect((await chat("{nope")).status).toBe(400);
    expect((await chat({ model: "build" })).status).toBe(400);
    const res = await chat({ model: "gpt-5", messages: [] });
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("model_not_found");
    expect(calls).toHaveLength(0);
  });

  it("rejects an oversized body by header and by streamed size", async () => {
    const declared = await chat(basic(), { headers: { "content-length": String(MAX_CHAT_BODY_BYTES + 1) } });
    expect(declared.status).toBe(413);
    const big = await chat(basic({ padding: "x".repeat(MAX_CHAT_BODY_BYTES) }));
    expect(big.status).toBe(413);
    expect(calls).toHaveLength(0);
  });
});

describe("authorization by the app", () => {
  it("sends a signed authorize call with the run id, role and the call's id", async () => {
    await chat(basic());
    const call = calls[0];
    expect(call.url).toBe("https://app.test/api/agents/internal/authorize");
    expect(call.json).toEqual({ runId: "run_123", role: "build", callId: expect.any(String) });
    const ok = await verifyBody(SECRET, String(call.init.body), { timestamp: call.headers.get("x-pn-timestamp"), signature: call.headers.get("x-pn-signature") });
    expect(ok).toBe(true);
  });

  it("returns 402 with the app's message and never calls Go when the budget is spent", async () => {
    authorizeHandler = () => json({ allowed: false, reason: "budget_spent", message: "Your monthly allowance is used up." });
    const res = await chat(basic());
    expect(res.status).toBe(402);
    expect((await res.json()).error).toMatchObject({ message: "Your monthly allowance is used up.", type: "insufficient_quota", code: "budget_spent" });
    expect(goCalls()).toHaveLength(0);
    expect(usageCalls()).toHaveLength(0);
  });

  it("returns 502 when the app is unreachable or answers badly", async () => {
    authorizeHandler = () => new Response("boom", { status: 500 });
    expect((await chat(basic())).status).toBe(502);
    authorizeHandler = () => json({ allowed: true });
    expect((await chat(basic())).status).toBe(502);
    authorizeHandler = () => {
      throw new Error("network");
    };
    expect((await chat(basic())).status).toBe(502);
    expect(goCalls()).toHaveLength(0);
  });
});

describe("forwarding to Go", () => {
  it("rewrites model and effort, adds headers and the key, and drops the client's reasoning_effort when the route has none", async () => {
    await chat(basic({ reasoning_effort: "max", temperature: 0.2 }));
    const go = goCalls()[0];
    expect(go.url).toBe("https://go.test/v1/chat/completions");
    expect(go.json).toMatchObject({ model: "glm-5", reasoning_effort: "high", temperature: 0.2 });
    expect(go.headers.get("authorization")).toBe("Bearer go-key");
    expect(go.headers.get("user-agent")).toBe("projectnet-agents/1.0");
    expect(go.headers.get("x-opencode-session")).toBe("run_123");
    expect(go.json?.stream_options).toBeUndefined();

    authorizeHandler = () => json({ allowed: true, route: { model: "glm-5", fallbacks: [] } });
    await chat(basic({ reasoning_effort: "max" }));
    expect(goCalls()[1].json).not.toHaveProperty("reasoning_effort");
  });

  it("applies the shared request limits: one choice and a fixed output size, however the sandbox asks", async () => {
    await chat(basic({ n: 8, max_tokens: 4_000_000, max_completion_tokens: 4_000_000 }));
    await chat(basic({ max_tokens: 50 }));
    expect(goCalls()[0].json).not.toHaveProperty("n");
    expect(goCalls()[0].json).not.toHaveProperty("max_completion_tokens");
    expect(goCalls()[0].json?.max_tokens).toBe(GO_MAX_TOKENS);
    expect(goCalls()[1].json?.max_tokens).toBe(GO_MAX_TOKENS);
  });

  it("forces include_usage when streaming and keeps other stream options", async () => {
    goHandler = () => sse(["data: [DONE]\n\n"]);
    await chat(basic({ stream: true, stream_options: { extra: 1, include_usage: false } }));
    expect(goCalls()[0].json?.stream_options).toEqual({ extra: 1, include_usage: true });
  });

  it("defaults to OpenCode Go and accepts a base that already ends with the endpoint", async () => {
    const send = async (goBase: string | undefined) =>
      worker.fetch(
        new Request("https://proxy.test/v1/chat/completions", {
          method: "POST",
          headers: { authorization: `Bearer ${await runToken()}` },
          body: JSON.stringify(basic()),
        }),
        { ...env, GO_BASE_URL: goBase },
        ctx,
      );
    await send(undefined);
    await send("https://other.test/v1/chat/completions/");
    const urls = calls.map((c) => c.url);
    expect(urls).toContain("https://opencode.ai/inference/go/openai/v1/chat/completions");
    expect(urls).toContain("https://other.test/v1/chat/completions");
  });

  it("does not leak client headers such as cookies to Go", async () => {
    await chat(basic(), { headers: { cookie: "a=b", "x-forwarded-for": "1.2.3.4" } });
    const go = goCalls()[0];
    expect(go.headers.get("cookie")).toBeNull();
    expect(go.headers.get("x-forwarded-for")).toBeNull();
  });
});

describe("streaming and usage", () => {
  const chunks = [
    'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":30,"prompt_tokens_details":{"cached_tokens":100}},"opencode":{"allowance":0.0123}}\n\n',
    "data: [DONE]\n\n",
  ];

  it("passes the stream through unchanged and forwards usage, allowance and tokens signed", async () => {
    goHandler = () => sse(chunks);
    const res = await chat(basic({ stream: true }));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    expect(await res.text()).toBe(chunks.join(""));
    await flush();
    const usage = usageCalls();
    expect(usage).toHaveLength(1);
    expect(usage[0].json).toMatchObject({
      runId: "run_123",
      role: "build",
      model: "glm-5",
      usagePct: 0.0123,
      tokens: { in: 20, out: 30, cacheRead: 100, cacheWrite: 0 },
      status: 200,
    });
    expect(typeof usage[0].json?.latencyMs).toBe("number");
    const signed = await verifyBody(SECRET, String(usage[0].init.body), { timestamp: usage[0].headers.get("x-pn-timestamp"), signature: usage[0].headers.get("x-pn-signature") });
    expect(signed).toBe(true);
  });

  it("finds the allowance when it arrives in a separate last chunk and handles CRLF and split lines", async () => {
    goHandler = () =>
      sse([
        'data: {"usage":{"prompt_tokens":5,"completion_tokens":6}}\r\n\r\n',
        'data: {"opencode":{"allow',
        'ance":1.5}}\r\n\r\ndata: [DONE]',
      ]);
    await (await chat(basic({ stream: true }))).text();
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ usagePct: 1.5, tokens: { in: 5, out: 6 } });
  });

  it("sends usagePct null when the stream carries no allowance", async () => {
    goHandler = () => sse(['data: {"usage":{"prompt_tokens":7,"completion_tokens":3}}\n\n', "data: [DONE]\n\n"]);
    await (await chat(basic({ stream: true }))).text();
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ usagePct: null, tokens: { in: 7, out: 3, cacheRead: 0, cacheWrite: 0 } });
  });

  it("handles non-streaming responses and an allowance under usage", async () => {
    goHandler = () => json({ choices: [], usage: { prompt_tokens: 40, completion_tokens: 8, cache_creation_input_tokens: 10, opencode: { allowance: "0.5" } } });
    const res = await chat(basic());
    expect((await res.json()).usage.prompt_tokens).toBe(40);
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ usagePct: 0.5, tokens: { in: 30, out: 8, cacheWrite: 10 } });
  });

  it("reads a provider-specific cache-hit field the way the app does, so cached tokens are not counted as input (#46)", async () => {
    goHandler = () => json({ choices: [], usage: { prompt_tokens: 50, completion_tokens: 5, prompt_cache_hit_tokens: 20 } });
    await (await chat(basic())).text();
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ tokens: { in: 30, out: 5, cacheRead: 20, cacheWrite: 0 } });
  });

  it("reports zero tokens for a response with no usage at all", async () => {
    goHandler = () => json({ choices: [] });
    await (await chat(basic())).text();
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ usagePct: null, tokens: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 } });
  });

  it("never delays the client: the response arrives before the upstream stream ends", async () => {
    const encoder = new TextEncoder();
    let finish: () => void = () => {};
    goHandler = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"a"}}]}\n\n'));
            finish = () => {
              controller.enqueue(encoder.encode('data: {"usage":{"prompt_tokens":1,"completion_tokens":1},"opencode":{"allowance":2}}\n\ndata: [DONE]\n\n'));
              controller.close();
            };
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const res = await chat(basic({ stream: true }));
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"content":"a"');
    expect(usageCalls()).toHaveLength(0);
    finish();
    while (!(await reader.read()).done);
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ usagePct: 2 });
  });

  it("still records usage when the client walks away mid stream", async () => {
    goHandler = () => sse(chunks);
    const res = await chat(basic({ stream: true }));
    await res.body!.cancel();
    await flush();
    expect(usageCalls()).toHaveLength(1);
  });

  it("retries the usage report once", async () => {
    let attempts = 0;
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/usage") && attempts++ === 0) return new Response("no", { status: 500 });
      return base(input, init);
    });
    await (await chat(basic())).text();
    await flush();
    expect(attempts).toBe(2);
  });

  it("gives every call its own id and keeps it across the report retry", async () => {
    const seen: string[] = [];
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).endsWith("/usage")) {
        seen.push(JSON.parse(String(init?.body)).callId);
        if (seen.length === 1) return new Response("no", { status: 500 });
      }
      return base(input, init);
    });
    await (await chat(basic())).text();
    await flush();
    await (await chat(basic())).text();
    await flush();
    expect(seen).toHaveLength(3);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).not.toBe(seen[0]);
    expect(seen[0]).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });
});

describe("fallbacks", () => {
  it.each([429, 500, 503])("retries with the next fallback after a %i before any byte", async (status) => {
    goHandler = (_call, i) => (i === 0 ? new Response("busy", { status }) : json({ choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    const res = await chat(basic());
    expect(res.status).toBe(200);
    expect(goCalls().map((c) => c.json?.model)).toEqual(["glm-5", "kimi-k3"]);
    expect(goCalls()[1].json?.reasoning_effort).toBe("low");
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ model: "kimi-k3", status: 200 });
  });

  it("walks every fallback in order and passes the last failure through", async () => {
    goHandler = () => new Response(JSON.stringify({ error: { message: "slow down" } }), { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } });
    const res = await chat(basic());
    expect(goCalls().map((c) => c.json?.model)).toEqual(["glm-5", "kimi-k3", "deepseek-v4"]);
    expect(goCalls()[2].json).not.toHaveProperty("reasoning_effort");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    await flush();
    expect(usageCalls()[0].json).toMatchObject({ model: "deepseek-v4", status: 429, usagePct: null });
  });

  it("does not retry on a client error such as 400", async () => {
    goHandler = () => new Response("bad", { status: 400 });
    expect((await chat(basic())).status).toBe(400);
    expect(goCalls()).toHaveLength(1);
  });

  it("falls back after a network error and answers 502 when every attempt fails to connect", async () => {
    goHandler = (_call, i) => {
      if (i === 0) throw new Error("connect");
      return json({ choices: [] });
    };
    expect((await chat(basic())).status).toBe(200);
    goHandler = () => {
      throw new Error("connect");
    };
    const res = await chat(basic());
    expect(res.status).toBe(502);
    expect((await res.json()).error.code).toBe("upstream_unreachable");
    await flush();
    expect(usageCalls().at(-1)?.json).toMatchObject({ status: 502, usagePct: null });
  });

  it("never retries once the answer has started streaming", async () => {
    const encoder = new TextEncoder();
    goHandler = () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[]}\n\n'));
            controller.error(new Error("upstream died"));
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const res = await chat(basic({ stream: true }));
    expect(res.status).toBe(200);
    await res.text().catch(() => "");
    await flush();
    expect(goCalls()).toHaveLength(1);
  });
});

describe("events", () => {
  async function postEvents(body: unknown, token?: string | null, headers: Record<string, string> = {}) {
    const t = token === undefined ? await runToken() : token;
    return worker.fetch(
      new Request("https://proxy.test/events", {
        method: "POST",
        headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
      env,
      ctx,
    );
  }
  const batch = (n: number) => ({ events: Array.from({ length: n }, (_, i) => ({ kind: "status", verb: `step ${i}` })) });

  it("forwards a batch signed to the run's events route and answers 204", async () => {
    const res = await postEvents(batch(3));
    expect(res.status).toBe(204);
    const call = calls[0];
    expect(call.url).toBe("https://app.test/api/agents/internal/runs/run_123/events");
    expect(call.json?.events).toHaveLength(3);
    const ok = await verifyBody(SECRET, String(call.init.body), { timestamp: call.headers.get("x-pn-timestamp"), signature: call.headers.get("x-pn-signature") });
    expect(ok).toBe(true);
  });

  it("forwards the batch id unchanged so a resent batch can be recognised, and refuses a malformed one", async () => {
    expect((await postEvents({ ...batch(1), batchId: "batch-0001-abcd" })).status).toBe(204);
    expect((await postEvents({ ...batch(1), batchId: "batch-0001-abcd" })).status).toBe(204);
    expect(calls.map((c) => c.json?.batchId)).toEqual(["batch-0001-abcd", "batch-0001-abcd"]);
    expect((await postEvents({ ...batch(1), batchId: "no" })).status).toBe(400);
    expect((await postEvents({ ...batch(1), batchId: 7 })).status).toBe(400);
    expect(calls).toHaveLength(2);
  });

  it("takes the run id from the token, not the body", async () => {
    await postEvents({ ...batch(1), runId: "someone_else" });
    expect(calls[0].url).toContain("/runs/run_123/");
  });

  it("requires a valid run token", async () => {
    expect((await postEvents(batch(1), null)).status).toBe(401);
    expect((await postEvents(batch(1), "v1.run.run_123.1.00")).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("accepts exactly the maximum and refuses one more", async () => {
    expect((await postEvents(batch(MAX_EVENTS_PER_BATCH))).status).toBe(204);
    const res = await postEvents(batch(MAX_EVENTS_PER_BATCH + 1));
    expect(res.status).toBe(413);
    expect((await res.json()).error.code).toBe("too_many_events");
  });

  it("refuses bodies over 256 KB, by header and by size", async () => {
    expect((await postEvents(batch(1), undefined, { "content-length": String(MAX_EVENTS_BODY_BYTES + 1) })).status).toBe(413);
    const big = { events: [{ kind: "log", stream: "stdout", text: "x".repeat(MAX_EVENTS_BODY_BYTES) }] };
    expect((await postEvents(big)).status).toBe(413);
  });

  it("refuses empty batches, unknown kinds and invalid JSON", async () => {
    expect((await postEvents({ events: [] })).status).toBe(400);
    expect((await postEvents({ events: [{ kind: "nope" }] })).status).toBe(400);
    expect((await postEvents({ events: ["status"] })).status).toBe(400);
    expect((await postEvents("{")).status).toBe(400);
    expect((await postEvents({})).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("answers 502 when the app does not accept the batch so the runner sends it again", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 500 }));
    expect((await postEvents(batch(1))).status).toBe(502);
    vi.stubGlobal("fetch", async () => {
      throw new Error("network");
    });
    expect((await postEvents(batch(1))).status).toBe(502);
  });
});

describe("portfolio jobs", () => {
  const job = {
    format: "common_app",
    target: null,
    maxLines: 1,
    sources: [{ id: "S1", kind: "project", label: "Study timer", text: "Summary: A timer that lasts 25 minutes.", url: "/e/1" }],
  };
  const answer = (lines: unknown) => json({ choices: [{ message: { content: JSON.stringify({ lines }) } }], usage: { prompt_tokens: 100, completion_tokens: 20 }, opencode: { allowance: 0.02 } });

  async function portfolio(body: unknown, token: string | null | undefined = undefined) {
    const t = token === undefined ? await runToken() : token;
    return worker.fetch(
      new Request("https://proxy.test/portfolio", { method: "POST", headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) }, body: JSON.stringify(body) }),
      env,
      ctx,
    );
  }
  const posted = () => calls.filter((c) => c.url.includes("/events")).flatMap((c) => (c.json?.events as { kind: string }[]) ?? []);

  it("drafts with the write_formal role, reports usage, and posts the plan, the draft and done to the app", async () => {
    goHandler = () => answer([{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }]);
    const res = await portfolio(job);
    expect(res.status).toBe(200);
    await res.text();
    await flush();

    expect(calls.find((c) => c.url.endsWith("/authorize"))?.json).toMatchObject({ runId: "run_123", role: "write_formal" });
    const go = goCalls();
    expect(go).toHaveLength(1);
    expect(go[0].json).toMatchObject({ model: "glm-5", reasoning_effort: "high", stream: false });
    expect(usageCalls()).toHaveLength(1);
    expect(usageCalls()[0].json).toMatchObject({ runId: "run_123", role: "write_formal", model: "glm-5", usagePct: 0.02, status: 200 });

    const kinds = posted().map((e) => e.kind);
    expect(kinds[0]).toBe("plan");
    expect(kinds).toContain("artifact");
    expect(kinds.at(-1)).toBe("done");
  });

  it("asks again once when the first draft breaks the rules, and reports both calls", async () => {
    const answers = [answer([{ text: "Used by 900 people.", sources: ["S1"] }]), answer([{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }])];
    goHandler = () => answers.shift()!;
    await (await portfolio(job)).text();
    await flush();
    expect(goCalls()).toHaveLength(2);
    expect(usageCalls()).toHaveLength(2);
    expect(posted().map((e) => e.kind).at(-1)).toBe("done");
  });

  it("posts a final error and calls no model when the run may not spend", async () => {
    authorizeHandler = () => json({ allowed: false, reason: "month", message: "Your usage for this month is spent." });
    await (await portfolio(job)).text();
    await flush();
    expect(goCalls()).toHaveLength(0);
    expect(posted().at(-1)).toMatchObject({ kind: "error", message: "Your usage for this month is spent.", retryable: false });
  });

  it("posts a retryable error when the provider fails", async () => {
    goHandler = () => json({ error: "boom" }, 400);
    await (await portfolio(job)).text();
    await flush();
    expect(posted().at(-1)).toMatchObject({ kind: "error", retryable: true });
    expect(usageCalls()).toHaveLength(1);
  });

  it("recovers its own claim when the answer to the first events post is lost, and stops when another delivery holds it (#25)", async () => {
    const stored = new Map<string, string>();
    let lost = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
        const url = String(input);
        const body = typeof init.body === "string" ? (JSON.parse(init.body) as { batchId?: string; claim?: string; events?: unknown[] }) : null;
        calls.push({ url, init, headers: new Headers(init.headers), json: body });
        if (url.endsWith("/api/agents/internal/authorize")) return authorizeHandler();
        if (url.endsWith("/api/agents/internal/usage")) return usageHandler();
        if (url.includes("/events") && body?.batchId) {
          const mine = stored.get(body.batchId) === body.claim;
          const had = stored.has(body.batchId);
          if (!had) stored.set(body.batchId, body.claim ?? "");
          if (!had && lost && body.batchId === "portfolio-start") {
            lost = false;
            throw new Error("the answer was lost");
          }
          return new Response(null, { status: 204, headers: had && !mine ? { "x-pn-duplicate": "1" } : {} });
        }
        return goHandler({ url, init, headers: new Headers(init.headers), json: body }, 0);
      }),
    );
    goHandler = () => answer([{ text: "Built a timer that lasts 25 minutes.", sources: ["S1"] }]);
    await (await portfolio(job)).text();
    await flush();
    expect(goCalls()).toHaveLength(1);
    expect(posted().map((e) => e.kind).at(-1)).toBe("done");
    const claims = new Set(calls.filter((c) => c.url.includes("/events")).map((c) => c.json?.claim));
    expect(claims.size).toBe(1);
    expect([...claims][0]).toEqual(expect.any(String));

    calls = [];
    await (await portfolio(job)).text();
    await flush();
    expect(goCalls()).toHaveLength(0);
  });

  it("refuses a missing token, a bad token, bad JSON and an invalid job", async () => {
    expect((await portfolio(job, null)).status).toBe(401);
    expect((await portfolio(job, "nope")).status).toBe(401);
    expect((await portfolio({ ...job, format: "cv" })).status).toBe(400);
    expect(
      (await worker.fetch(new Request("https://proxy.test/portfolio", { method: "POST", headers: { authorization: "Bearer " + (await runToken()) }, body: "{" }), env, ctx)).status,
    ).toBe(400);
    expect(goCalls()).toHaveLength(0);
  });

  it("answers GET with 405", async () => {
    expect((await worker.fetch(new Request("https://proxy.test/portfolio"), env, ctx)).status).toBe(405);
  });
});
