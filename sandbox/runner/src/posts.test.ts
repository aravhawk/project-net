import { describe, expect, it } from "vitest";
import type { Facts } from "./facts";
import { RunFailure } from "./failure";
import { validatePosts, writePosts, X_MAX } from "./posts";

const URL_REPO = "https://github.com/ada/study-timer";
const facts: Facts = { name: "study-timer", purpose: "A timer that nags you off your phone.", languages: ["TypeScript"], install: "npm install", run: "npm start", webApp: true, port: 3000, commands: [] };

const linkedin = [
  "I built a study timer that nags you when you leave the tab.",
  "It is a small TypeScript app. You set a block of focus time, and when the tab loses focus the page tells you so, plainly and without a lecture.",
  "The code is short on purpose. The timer lives in one file and the nagging is a single event listener, so it is easy to read and change. I wanted something a classmate could open on a weekend and understand before lunch.",
  "There is no account and no server to run. The settings stay in the browser, which keeps the whole project small and means nothing leaves your machine.",
  `If you want to try it, run npm install and npm start, then open it in a browser. The source is here: ${URL_REPO}`,
].join("\n\n");

const good = { pn: "I made a study timer that nags you off your phone. It runs in the browser. Feedback on the wording of the nags is welcome.", x: `A study timer that nags you when you leave the tab. Small, readable TypeScript. ${URL_REPO}`, linkedin };

describe("validatePosts", () => {
  it("accepts a good answer, also inside a code fence or after a sentence", () => {
    expect(validatePosts(JSON.stringify(good), URL_REPO)).toEqual({ posts: good, violations: [] });
    expect(validatePosts("Here you go:\n" + "```json\n" + JSON.stringify(good) + "\n" + "```", URL_REPO).posts).toEqual(good);
  });

  it("needs a JSON object with the three strings", () => {
    expect(validatePosts("no json here", URL_REPO).violations[0]).toMatch(/only a JSON object/);
    expect(validatePosts(JSON.stringify({ pn: "a. b." }), URL_REPO).violations[0]).toMatch(/only a JSON object/);
    expect(validatePosts(JSON.stringify({ ...good, x: 5 }), URL_REPO).posts).toBeUndefined();
  });

  it("holds pn to 2 to 4 sentences", () => {
    expect(validatePosts(JSON.stringify({ ...good, pn: "Only one sentence here." }), URL_REPO).violations).toEqual(["pn has 1 sentences and needs 2 to 4."]);
    expect(validatePosts(JSON.stringify({ ...good, pn: "One. Two. Three. Four. Five." }), URL_REPO).violations).toEqual(["pn has 5 sentences and needs 2 to 4."]);
    expect(validatePosts(JSON.stringify({ ...good, pn: "One. Two. Three. Four." }), URL_REPO).posts).toBeDefined();
  });

  it("holds x to 270 characters and to ending with the repository address", () => {
    const long = `${"a".repeat(X_MAX)} ${URL_REPO}`;
    expect(validatePosts(JSON.stringify({ ...good, x: long }), URL_REPO).violations).toEqual([`x is ${long.length} characters and can be at most 270.`]);
    expect(validatePosts(JSON.stringify({ ...good, x: `See ${URL_REPO} now` }), URL_REPO).violations).toEqual([`x must end with ${URL_REPO}.`]);
    const exact = `${"a".repeat(X_MAX - URL_REPO.length - 1)} ${URL_REPO}`;
    expect(exact).toHaveLength(X_MAX);
    expect(validatePosts(JSON.stringify({ ...good, x: exact }), URL_REPO).posts).toBeDefined();
  });

  it("holds linkedin to 600 to 1200 characters", () => {
    expect(validatePosts(JSON.stringify({ ...good, linkedin: "Short." }), URL_REPO).violations[0]).toMatch(/linkedin is 6 characters and needs 600 to 1200/);
    expect(validatePosts(JSON.stringify({ ...good, linkedin: "x".repeat(1201) }), URL_REPO).violations[0]).toMatch(/1201 characters/);
    expect(validatePosts(JSON.stringify({ ...good, linkedin: "x".repeat(600) }), URL_REPO).posts).toBeDefined();
    expect(validatePosts(JSON.stringify({ ...good, linkedin: "x".repeat(1200) }), URL_REPO).posts).toBeDefined();
  });

  it("refuses emoji, hashtags, exclamation marks and long dashes in any post", () => {
    const bad = (patch: Partial<typeof good>) => validatePosts(JSON.stringify({ ...good, ...patch }), URL_REPO).violations;
    expect(bad({ pn: "I made a timer 🚀. It is small." })).toEqual(["pn has an emoji."]);
    expect(bad({ pn: "I made a timer! It is small. It runs." })).toEqual(["pn has an exclamation mark."]);
    expect(bad({ pn: "I made a timer \u2014 it is small. It runs." })).toEqual(["pn has an em or en dash. Use a comma or a full stop."]);
    expect(bad({ pn: "I made a timer \u2013 it is small. It runs." })[0]).toMatch(/dash/);
    expect(bad({ x: `Nags you #studytok ${URL_REPO}` })).toEqual(["x has a hashtag."]);
    expect(bad({ linkedin: `${linkedin}\n\nThanks!` })).toEqual(["linkedin has an exclamation mark."]);
  });

  it("does not take a number sign inside a word or a URL fragment for a hashtag", () => {
    expect(validatePosts(JSON.stringify({ ...good, x: `Issue C# parser. ${URL_REPO}` }), URL_REPO).posts).toBeDefined();
  });
});

type Call = { body: { model: string; stream: boolean; messages: Array<{ role: string; content: string }>; tools?: unknown } };

function fakeFetch(answers: Array<string | { status: number; body: string }>, calls: Call[]): typeof fetch {
  return (async (_url: string, init: RequestInit) => {
    calls.push({ body: JSON.parse(String(init.body)) });
    const next = answers.shift()!;
    if (typeof next !== "string") return new Response(next.body, { status: next.status });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: next } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}

const input = { proxyUrl: "https://proxy.test", token: "run-token", facts, readme: "# study-timer\nA timer.", repo: "ada/study-timer", repoUrl: URL_REPO, sleep: async () => undefined };

describe("writePosts", () => {
  it("makes one plain, non streaming call with role write and no tools, and returns valid posts", async () => {
    const calls: Call[] = [];
    const result = await writePosts({ ...input, fetch: fakeFetch([JSON.stringify(good)], calls) });
    expect(result.posts).toEqual(good);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.model).toBe("write");
    expect(calls[0].body.stream).toBe(false);
    expect(calls[0].body.tools).toBeUndefined();
    const user = calls[0].body.messages.find((m) => m.role === "user")!.content;
    expect(user).toContain(URL_REPO);
    expect(user).toContain("study-timer");
    expect(user).toContain("A timer that nags you off your phone.");
    expect(user).toContain("# study-timer");
  });

  it("sends the violations back once and takes the corrected answer", async () => {
    const calls: Call[] = [];
    const bad = JSON.stringify({ ...good, x: `Great timer! ${URL_REPO}` });
    const result = await writePosts({ ...input, fetch: fakeFetch([bad, JSON.stringify(good)], calls) });
    expect(result.posts).toEqual(good);
    expect(calls).toHaveLength(2);
    const retry = calls[1].body.messages;
    expect(retry.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(retry[2].content).toBe(bad);
    expect(retry[3].content).toContain("x has an exclamation mark.");
  });

  it("fails soft after the second violation: no posts and the violations", async () => {
    const calls: Call[] = [];
    const bad = JSON.stringify({ ...good, pn: "One sentence." });
    const result = await writePosts({ ...input, fetch: fakeFetch([bad, bad, JSON.stringify(good)], calls) });
    expect(result.posts).toBeNull();
    expect(result.violations).toEqual(["pn has 1 sentences and needs 2 to 4."]);
    expect(calls).toHaveLength(2);
  });

  it("lets a 402 through as a final failure that is not retryable", async () => {
    const calls: Call[] = [];
    const err = (await writePosts({ ...input, fetch: fakeFetch([{ status: 402, body: JSON.stringify({ error: { message: "spent" } }) }], calls) }).catch((e: unknown) => e)) as RunFailure;
    expect(err).toBeInstanceOf(RunFailure);
    expect(err.retryable).toBe(false);
    expect(err.reason).toBe("usage");
  });

  it("treats another failed call as a retryable model failure", async () => {
    const err = (await writePosts({ ...input, fetch: fakeFetch([{ status: 400, body: "bad" }], []) }).catch((e: unknown) => e)) as RunFailure;
    expect(err.reason).toBe("model");
    expect(err.retryable).toBe(true);
  });

  it("starts no call, and no retry, after the run's time is spent", async () => {
    let clock = 599_000;
    const remainingMs = () => Math.max(0, 600_000 - clock);
    const calls: Call[] = [];
    const bad = JSON.stringify({ ...good, pn: "One sentence." });
    const slow = (async (_url: string, init: RequestInit) => {
      calls.push({ body: JSON.parse(String(init.body)) });
      clock += 180_000;
      return new Response(JSON.stringify({ choices: [{ message: { content: bad } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const err = (await writePosts({ ...input, remainingMs, fetch: slow }).catch((e: unknown) => e)) as RunFailure;
    expect(err).toBeInstanceOf(RunFailure);
    expect(err.reason).toBe("cap");
    expect(calls).toHaveLength(1);

    clock = 600_000;
    await expect(writePosts({ ...input, remainingMs, fetch: slow })).rejects.toMatchObject({ reason: "cap" });
    expect(calls).toHaveLength(1);
  });

  it("cuts a call off when the run's time runs out and says so as a cap, not as a model problem", async () => {
    let left = 30;
    const hang = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        if (init.signal?.aborted) return reject(new Error("aborted"));
        init.signal?.addEventListener("abort", () => {
          left = 0;
          reject(new Error("aborted"));
        });
      })) as unknown as typeof fetch;
    await expect(writePosts({ ...input, remainingMs: () => left, fetch: hang })).rejects.toMatchObject({ reason: "cap" });
  });

  it("sends the run token as the bearer key", async () => {
    let auth = "";
    const fetchStub = (async (_url: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).authorization;
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(good) } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    await writePosts({ ...input, fetch: fetchStub });
    expect(auth).toBe("Bearer run-token");
  });
});
