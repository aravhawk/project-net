import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signToken, verifyBody } from "./signing";
import { relayPortfolio } from "./portfolio-relay";

const SECRET = "s".repeat(40);
const RUN_ID = "11111111-1111-4111-8111-111111111111";
const job = JSON.stringify({ format: "resume", target: null, maxLines: 3, sources: [] });

const request = async (token?: string) =>
  new Request("https://app.example/.netlify/functions/portfolio-background", {
    method: "POST",
    headers: token ? { authorization: "Bearer " + token } : {},
    body: job,
  });

beforeEach(() => {
  vi.stubEnv("AGENT_PROXY_SECRET", SECRET);
  vi.stubEnv("LLM_PROXY_URL", "https://proxy.example/");
  vi.stubEnv("URL", "https://app.example");
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("relayPortfolio", () => {
  it("passes the job and the run token to the Worker and stays on the line for a slow draft", async () => {
    const token = await signToken(SECRET, "run", RUN_ID, 600);
    let finish: (res: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)));
    vi.stubGlobal("fetch", fetchMock);

    let settled = false;
    const pending = relayPortfolio(await request(token)).then(() => (settled = true));
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(settled).toBe(false);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://proxy.example/portfolio");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer " + token);
    expect(init.body).toBe(job);

    finish(new Response("\n\n", { status: 200 }));
    await pending;
    expect(settled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fails the run with a signed error event when the Worker cannot be reached, and does not throw", async () => {
    const token = await signToken(SECRET, "run", RUN_ID, 600);
    const posts: { url: string; body: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("https://proxy.example")) return new Response("down", { status: 502 });
      posts.push({ url, body: String(init.body), headers: init.headers as Record<string, string> });
      return new Response(null, { status: 204 });
    });
    await expect(relayPortfolio(await request(token))).resolves.toBeUndefined();
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe("https://app.example/api/agents/internal/runs/" + RUN_ID + "/events");
    expect(JSON.parse(posts[0].body).events[0]).toMatchObject({ kind: "error", retryable: true });
    expect(await verifyBody(SECRET, posts[0].body, { timestamp: posts[0].headers["x-pn-timestamp"], signature: posts[0].headers["x-pn-signature"] })).toBe(true);
  });

  it("does nothing for a missing or forged token", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await relayPortfolio(await request());
    await relayPortfolio(await request("v1.run." + RUN_ID + ".9999999999." + "0".repeat(64)));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
