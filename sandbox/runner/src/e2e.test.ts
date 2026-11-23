import { execFileSync, spawn } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../lib/agents/events";
import type { RunnerConfig } from "../../../lib/agents/runner-config";
import { eventBatchSchema } from "../../../lib/agents/event-schema";
import { signToken } from "../../../lib/agents/signing";
import { FakeR2 } from "../../../cloudflare/member-apps/src/fake-r2";
import worker from "../../../cloudflare/member-apps/src/index";
import { memberEnv } from "./env";
import { runCommand } from "./exec";
import type { MemberTools } from "./pi";
import { runShipIt } from "./run";
import { EventSender } from "./sender";
import { buildSourceTarball } from "./source";
import { startFakeLlm, type FakeLlm, type FakeTurn } from "./testing/fake-llm";

const here = path.dirname(fileURLToPath(import.meta.url));
const installed = existsSync(path.join(here, "../node_modules/@earendil-works/pi-coding-agent/package.json"));
const SECRET = "e2e-secret";
const TOKEN = "run-token-123";
/** run.json must hold a real port range; the static server takes the first free one. */
const BINARY_PORTS = { start: 45123, end: 45133 };

/** A tiny hand written project: no packages, and a build script that copies its files into dist. */
const BUILD_JS = `import { cpSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
if (existsSync("fail-until-fixed.flag") && !existsSync("fixed.flag")) {
  console.error("error: the build is broken");
  process.exit(1);
}
mkdirSync("dist/assets", { recursive: true });
cpSync("index.html", "dist/index.html");
cpSync("style.css", "dist/assets/style.css");
writeFileSync("dist/assets/app.js", "console.log('timer');\\n");
console.log("built 3 files");
`;
const INDEX_HTML = '<!doctype html>\n<html lang="en">\n<head><meta charset="utf-8"><title>Study timer</title><link rel="stylesheet" href="./assets/style.css"></head>\n<body><h1>Study timer</h1></body>\n</html>\n';
const STYLE_CSS = "body { font-family: system-ui; color: #111; }\n";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

type World = {
  llm: FakeLlm;
  bucket: FakeR2;
  batches: Array<{ auth: string | undefined; events: AgentEvent[] }>;
  /** Batches the real app would refuse (lib/agents/event-schema.ts). The fake endpoint refuses them too. */
  invalid: unknown[];
  origin: string;
  events: () => AgentEvent[];
  down: { events: boolean; sourcePut: boolean };
  close: () => Promise<void>;
};

/** One local server standing in for the LLM proxy (chat completions and events) and the apps Worker (its real handler, on a fake R2). */
async function startWorld(): Promise<World> {
  const bucket = new FakeR2();
  const batches: World["batches"] = [];
  const invalid: unknown[] = [];
  const down = { events: false, sourcePut: false };
  let origin = "";
  const llm = await startFakeLlm({
    extra: async (req, body, res) => {
      if (req.url === "/events" && req.method === "POST") {
        if (down.events) {
          res.writeHead(503).end();
          return true;
        }
        const parsed = JSON.parse(body.toString("utf8"));
        if (!eventBatchSchema.safeParse(JSON.parse(body.toString("utf8").replaceAll("http://127.0.0.1", "https://127.0.0.1"))).success) {
          invalid.push(parsed);
          res.writeHead(400).end();
          return true;
        }
        batches.push({ auth: req.headers.authorization, events: parsed.events });
        res.writeHead(204).end();
        return true;
      }
      if (down.sourcePut && req.method === "PUT" && req.url?.startsWith("/_source/")) {
        res.writeHead(503).end();
        return true;
      }
      const env = { APPS: bucket, APPS_MODE: "path", PN_APP_URL: "https://app.test/", AGENT_PROXY_SECRET: SECRET };
      const request = new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, body: req.method === "GET" || req.method === "HEAD" ? undefined : new Uint8Array(body) });
      const response = await worker.fetch(request, env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return true;
    },
  });
  origin = llm.url;
  return { llm, bucket, batches, invalid, origin, events: () => batches.flatMap((b) => b.events), down, close: llm.close };
}

async function configFor(world: World, extra: Partial<RunnerConfig> = {}): Promise<RunnerConfig> {
  const slug = extra.slug ?? "study-timer";
  return {
    runId: "run-e2e",
    agent: "ship_it",
    mode: "build",
    prompt: "A study timer that roasts me when I check my phone",
    proxyUrl: world.origin,
    appsUrl: world.origin,
    appUrl: `${world.origin}/${slug}/`,
    slug,
    version: "run-e2e-1",
    deployToken: await signToken(SECRET, "deploy", slug, 600),
    source: null,
    launchKit: null,
    previewUrl: "https://preview.test/run-e2e/",
    caps: { steps: 120, minutes: 20 },
    worker: null,
    ports: { start: 0, end: 0 },
    ...extra,
  };
}

const plan = (steps = ["Set up the project", "Write the page", "Check the build"]): FakeTurn => ({
  reasoning: "A single page is enough.",
  content: JSON.stringify({ summary: "A study timer that roasts you when you leave the tab.", steps }),
});

const write = (file: string, content: string) => ({ name: "write", args: { path: file, content } });
const complete = (stepId: string) => ({ name: "complete_step", args: { stepId } });

/** The model's side of a normal build: three files, an edit, a build command, the steps, and a closing sentence. */
const happyBuild = (): FakeTurn[] => [
  { reasoning: "Plain HTML and CSS.", toolCalls: [write("index.html", INDEX_HTML), write("style.css", STYLE_CSS), write("build.mjs", BUILD_JS), write("package.json", '{"name":"timer","private":true}\n')] },
  { toolCalls: [complete("s1"), { name: "edit", args: { path: "style.css", edits: [{ oldText: "color: #111;", newText: "color: #111;\n  margin: 2rem;" }] } }] },
  { content: "Checking that it builds.", toolCalls: [{ name: "bash", args: { command: "node build.mjs" } }, complete("s2")] },
  { toolCalls: [complete("s3")] },
  { content: "Built a study timer page with a heading and calm styles. It has no scripts to maintain." },
];

let world: World;
let cwd: string;
let outcome: { ok: boolean; sender: EventSender };
const screenshotCalls: Array<{ url: string; file: string }> = [];

const stubScreenshot = async (request: { url: string; file: string; width: number; height: number }) => {
  screenshotCalls.push({ url: request.url, file: request.file });
  mkdirSync(path.dirname(request.file), { recursive: true });
  writeFileSync(request.file, PNG);
  return { width: request.width, height: request.height };
};

async function runInProcess(config: RunnerConfig, extra: { screenshot?: typeof stubScreenshot; buildCommand?: string; installCommand?: string; member?: MemberTools } = {}) {
  const { makeCreateSession } = await import("./pi");
  const sender = new EventSender({ proxyUrl: config.proxyUrl, token: TOKEN, intervalMs: 20, retryDelayMs: 5, maxDelayMs: 20, giveUpAfterMs: 300, log: () => undefined });
  const ok = await runShipIt({
    config,
    cwd,
    emit: (e) => sender.push(e),
    createSession: makeCreateSession({ proxyUrl: config.proxyUrl, token: TOKEN, cwd, member: extra.member }),
    screenshot: extra.screenshot ?? stubScreenshot,
    buildCommand: extra.buildCommand ?? "node build.mjs",
    installCommand: extra.installCommand ?? "true",
    sleep: async () => undefined,
  });
  await sender.flush(10_000);
  outcome = { ok, sender };
  return outcome;
}

beforeEach(async () => {
  world = await startWorld();
  cwd = mkdtempSync(path.join(tmpdir(), "pn-e2e-"));
  screenshotCalls.length = 0;
});
afterEach(async () => {
  await world.close();
  rmSync(cwd, { recursive: true, force: true });
});

const kinds = (events: AgentEvent[]) => events.map((e) => e.kind);
const tools_ = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { kind: "tool" }> => e.kind === "tool");

describe.skipIf(!installed)("pn-runner end to end (in process, real Pi session)", () => {
  it("builds a project from a scripted model, deploys it to the apps Worker and saves the source", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = happyBuild();
    const config = await configFor(world);
    const { ok } = await runInProcess(config);
    const events = world.events();

    expect(ok).toBe(true);
    expect(world.batches.every((b) => b.auth === undefined || b.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(world.batches.every((b) => b.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(world.batches.every((b) => b.events.length <= 50)).toBe(true);
    expect(world.invalid).toEqual([]);

    // the model was asked by role, with the run token, and the plan call had no tools
    const [planCall, firstBuild] = world.llm.requests;
    expect(planCall.role).toBe("plan");
    expect(planCall.body.tools).toBeUndefined();
    expect(firstBuild.role).toBe("build");
    expect(world.llm.requests.every((r) => r.authorization === `Bearer ${TOKEN}`)).toBe(true);
    expect(firstBuild.body.tools.map((t: { function: { name: string } }) => t.function.name).sort()).toEqual(["bash", "complete_step", "edit", "read", "write"]);
    expect(firstBuild.body.messages[0].content).toContain("single page app");
    expect(firstBuild.body.messages[0].content).toContain("s2: Write the page");
    expect(firstBuild.body.stream).toBe(true);

    // the event stream, in order
    expect(events[0]).toEqual({ kind: "status", verb: "Planning" });
    const planAt = events.findIndex((e) => e.kind === "plan");
    expect(planAt).toBeGreaterThan(0);
    expect(events.slice(0, planAt).some((e) => e.kind === "reasoning" && e.text.includes("single page"))).toBe(true);
    expect(events[planAt]).toMatchObject({ kind: "plan", summary: "A study timer that roasts you when you leave the tab.", steps: [{ id: "s1", title: "Set up the project" }, { id: "s2" }, { id: "s3" }] });
    expect(events[planAt + 1]).toEqual({ kind: "step", stepId: "s1", state: "active" });
    expect(events.filter((e) => e.kind === "step" && e.state === "done").map((e) => (e as { stepId: string }).stepId)).toEqual(["s1", "s2", "s3"]);

    const files = events.filter((e): e is Extract<AgentEvent, { kind: "file" }> => e.kind === "file");
    expect(files.map((f) => [f.path, f.status])).toEqual(expect.arrayContaining([["index.html", "new"], ["style.css", "new"], ["build.mjs", "new"], ["style.css", "changed"]]));
    const edit = files.find((f) => f.status === "changed")!;
    expect(edit).toMatchObject({ additions: 2, deletions: 1 });
    expect(edit.patch).toContain("+  margin: 2rem;");
    expect(files.find((f) => f.path === "index.html")?.content).toBe(INDEX_HTML);

    const toolRows = tools_(events);
    expect(toolRows.filter((t) => t.state === "running").map((t) => t.tool)).toEqual(expect.arrayContaining(["write", "edit", "bash", "preview", "screenshot"]));
    expect(toolRows.find((t) => t.tool === "write" && t.state === "done")?.durationMs).toBeGreaterThanOrEqual(0);
    expect(toolRows.some((t) => t.label === "Build the app" && t.state === "done")).toBe(true);
    expect(events.some((e) => e.kind === "log" && e.text.includes("built 3 files"))).toBe(true);
    expect(events.some((e) => e.kind === "message" && e.text.includes("Checking that it builds"))).toBe(true);
    expect(events.some((e) => e.kind === "reasoning" && e.done && typeof e.ms === "number")).toBe(true);
    expect(events.filter((e) => e.kind === "status").map((e) => (e as { verb: string }).verb)).toEqual(expect.arrayContaining(["Planning", "Writing index.html", "Editing style.css", "Building the app", "Publishing the app"]));

    expect(events.find((e) => e.kind === "preview")).toEqual({ kind: "preview", url: "https://preview.test/run-e2e/", reload: false });
    expect(events.find((e) => e.kind === "screenshot")).toEqual({ kind: "screenshot", url: `${config.appUrl}_pn/cover.png`, width: 1280, height: 800 });
    expect(screenshotCalls).toHaveLength(1);
    expect(screenshotCalls[0].url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(kinds(events).indexOf("screenshot")).toBeLessThan(kinds(events).indexOf("done"));
    expect(events[events.length - 1]).toEqual({ kind: "done", liveUrl: config.appUrl, summary: "Built a study timer page with a heading and calm styles." });
    expect(kinds(events).filter((k) => k === "done" || k === "error")).toEqual(["done"]);

    // the files that went to the Worker
    expect(world.bucket.keys("apps/study-timer/")).toEqual([
      "apps/study-timer/live.json",
      "apps/study-timer/run-e2e-1/_pn/cover.png",
      "apps/study-timer/run-e2e-1/assets/app.js",
      "apps/study-timer/run-e2e-1/assets/style.css",
      "apps/study-timer/run-e2e-1/index.html",
    ]);
    expect(Buffer.from(world.bucket.objects.get("apps/study-timer/run-e2e-1/_pn/cover.png")!.bytes)).toEqual(PNG);
    const live = await fetch(`${config.appUrl}`);
    expect(live.status).toBe(200);
    const html = await live.text();
    expect(html).toBe(INDEX_HTML);
    // the address the page itself names, resolved the way a browser does, must serve the stylesheet
    const href = /href="([^"]+)"/.exec(html)![1];
    const sheet = await fetch(new URL(href, config.appUrl));
    expect(sheet.status).toBe(200);
    expect(await sheet.text()).toContain("margin: 2rem;");

    // the source that was saved
    const saved = world.bucket.objects.get("private/study-timer/run-e2e-1/source.tgz");
    expect(saved).toBeDefined();
    const unpack = mkdtempSync(path.join(tmpdir(), "pn-unpack-"));
    writeFileSync(path.join(unpack, "s.tgz"), saved!.bytes);
    const names = execFileSync("tar", ["-tzf", path.join(unpack, "s.tgz")], { encoding: "utf8" }).split("\n").map((n) => n.replace(/^\.\//, "")).filter((n) => n && !n.endsWith("/")).sort();
    rmSync(unpack, { recursive: true, force: true });
    expect(names).toEqual(["build.mjs", "index.html", "package.json", "style.css"]);
  });

  it("keeps the run token and the rest of the runner's environment out of the build (#1)", async () => {
    const keep = { token: process.env.PN_RUN_TOKEN, other: process.env.PN_TEST_SECRET };
    process.env.PN_RUN_TOKEN = "v1.run.leaky-token";
    process.env.PN_TEST_SECRET = "leaky-secret";
    try {
      world.llm.script.plan = [plan()];
      world.llm.script.build = happyBuild();
      const dump = "node -e \"require('fs').writeFileSync('env-seen.json', JSON.stringify(process.env))\"";
      const { ok } = await runInProcess(await configFor(world), { buildCommand: `node build.mjs && ${dump}` });
      expect(ok).toBe(true);
      const seen = readFileSync(path.join(cwd, "env-seen.json"), "utf8");
      expect(seen).not.toMatch(/leaky/);
      expect(Object.keys(JSON.parse(seen))).toContain("PATH");
      expect(Object.keys(JSON.parse(seen))).toContain("CI");
    } finally {
      for (const [name, value] of [["PN_RUN_TOKEN", keep.token], ["PN_TEST_SECRET", keep.other]] as const) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  it("runs the model's shell through the member runner with the member environment, and its file tools stay inside the project (#1)", async () => {
    const seen: Array<{ command: string; env: NodeJS.ProcessEnv | undefined }> = [];
    const keep = process.env.PN_RUN_TOKEN;
    process.env.PN_RUN_TOKEN = "v1.run.leaky-token";
    try {
      const member: MemberTools = {
        exec: async (command, options) => {
          seen.push({ command, env: options.env });
          return runCommand(command, options);
        },
        env: memberEnv({ PORT: "3999" }),
      };
      world.llm.script.plan = [plan()];
      world.llm.script.build = [{ toolCalls: [{ name: "read", args: { path: "/etc/passwd" } }, write("../escape.txt", "no"), { name: "bash", args: { command: "printenv" } }] }, ...happyBuild()];
      const { ok } = await runInProcess(await configFor(world), { member });
      expect(ok).toBe(true);
      expect(seen.find((s) => s.command === "printenv")?.env).toEqual(member.env);
      expect(JSON.stringify(seen)).not.toContain("leaky-token");
      const followUp = world.llm.requests.filter((r) => r.role === "build")[1].body.messages as Array<{ role: string; content: unknown }>;
      const results = JSON.stringify(followUp.filter((m) => m.role === "tool"));
      expect(results).not.toContain("root:");
      expect(results.match(/outside the project/g)?.length).toBe(2);
      expect(existsSync(path.join(cwd, "..", "escape.txt"))).toBe(false);
    } finally {
      rmSync(path.join(cwd, "..", "escape.txt"), { force: true });
      if (keep === undefined) delete process.env.PN_RUN_TOKEN;
      else process.env.PN_RUN_TOKEN = keep;
    }
  });

  it("stops, and shows no preview, when the port its address names is taken, instead of serving from another port under that address (#17)", async () => {
    const squatter = createNetServer();
    await new Promise<void>((resolve) => squatter.listen(0, "0.0.0.0", resolve));
    const taken = (squatter.address() as { port: number }).port;
    try {
      world.llm.script.plan = [plan()];
      world.llm.script.build = happyBuild();
      const { ok } = await runInProcess(await configFor(world, { ports: { start: taken, end: taken + 20 } }));
      const events = world.events();
      expect(ok).toBe(false);
      expect(events.some((e) => e.kind === "preview")).toBe(false);
      expect(events.at(-1)).toMatchObject({ kind: "error", retryable: true });
      expect((events.at(-1) as { message: string }).message).toMatch(/port is in use/);
      expect(world.bucket.keys("apps/study-timer/")).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it("sends a failed build's output back to the model, which fixes it, and the app still ships", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = [
      { toolCalls: [write("index.html", INDEX_HTML), write("style.css", STYLE_CSS), write("build.mjs", BUILD_JS), write("fail-until-fixed.flag", "x")] },
      { toolCalls: [complete("s1"), complete("s2"), complete("s3")] },
      { content: "Built the page." },
      (request) => {
        const last = JSON.stringify(request.body.messages.at(-1));
        expect(last).toContain("the build is broken");
        expect(last).toContain("fix attempt 1 of 2");
        return { toolCalls: [write("fixed.flag", "y")] };
      },
      { content: "Fixed the build." },
    ];
    const { ok } = await runInProcess(await configFor(world));
    const events = world.events();
    expect(ok).toBe(true);
    const builds = tools_(events).filter((t) => t.label === "Build the app" && t.state !== "running");
    expect(builds.map((t) => t.state)).toEqual(["failed", "done"]);
    expect(builds[0].error).toContain("the build is broken");
    expect(events[events.length - 1]).toMatchObject({ kind: "done", summary: "Fixed the build." });
  });

  it("sends a build back to the model when its pages point to files from the root of the domain", async () => {
    const rooted = INDEX_HTML.replace('"./assets/style.css"', '"/assets/style.css"');
    world.llm.script.plan = [plan()];
    world.llm.script.build = [
      { toolCalls: [write("index.html", rooted), write("style.css", STYLE_CSS), write("build.mjs", BUILD_JS)] },
      { toolCalls: [complete("s1"), complete("s2"), complete("s3")] },
      { content: "Built the page." },
      (request) => {
        const last = JSON.stringify(request.body.messages.at(-1));
        expect(last).toContain("address that starts with a slash");
        expect(last).toContain("fix attempt 1 of 2");
        return { toolCalls: [write("index.html", INDEX_HTML)] };
      },
      { content: "Made the addresses relative." },
    ];
    const config = await configFor(world);
    const { ok } = await runInProcess(config);
    expect(ok).toBe(true);
    const builds = tools_(world.events()).filter((t) => t.label === "Build the app" && t.state !== "running");
    expect(builds).toHaveLength(2);
    expect(world.llm.requests.filter((r) => r.role === "build")).toHaveLength(5);
    const html = await (await fetch(config.appUrl)).text();
    expect(html).not.toContain('href="/assets');
    expect((await fetch(new URL(/href="([^"]+)"/.exec(html)![1], config.appUrl))).status).toBe(200);
  });

  it("hands a loop to the rescue model once and still finishes", async () => {
    world.llm.script.plan = [plan()];
    const spin: FakeTurn = { toolCalls: [{ name: "bash", args: { command: "npm run nonexistent" } }] };
    world.llm.script.build = [spin, spin, spin, spin, spin];
    world.llm.script.rescue = [
      (request) => {
        expect(JSON.stringify(request.body.messages)).toContain("The same call was made 3 times in a row");
        return { toolCalls: [write("index.html", INDEX_HTML), write("style.css", STYLE_CSS), write("build.mjs", BUILD_JS), complete("s1"), complete("s2"), complete("s3")] };
      },
      { content: "Took another route and finished the page." },
    ];
    const { ok } = await runInProcess(await configFor(world));
    const events = world.events();
    expect(ok).toBe(true);
    expect(world.llm.requests.map((r) => r.role)).toEqual(["plan", "build", "build", "build", "rescue", "rescue"]);
    expect(events).toContainEqual({ kind: "status", verb: "Trying another way" });
    expect(events[events.length - 1]).toMatchObject({ kind: "done", summary: "Took another route and finished the page." });
    expect(world.bucket.keys("apps/study-timer/").length).toBeGreaterThan(1);
  });

  it("stops with an error event, not retryable, when the proxy answers 402, and publishes nothing", async () => {
    world.llm.script.plan = [{ status: 402, message: "Your usage is spent." }];
    const { ok } = await runInProcess(await configFor(world));
    const events = world.events();
    expect(ok).toBe(false);
    expect(events[events.length - 1]).toMatchObject({ kind: "error", retryable: false });
    expect((events[events.length - 1] as { message: string }).message).toMatch(/usage is spent/);
    expect(kinds(events)).not.toContain("done");
    expect(world.bucket.keys()).toEqual([]);
    expect(world.llm.requests).toHaveLength(1);
  });

  it("stops with a plain error at the step cap and publishes nothing", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = [{ toolCalls: [write("a.txt", "1"), write("b.txt", "2")] }, { toolCalls: [write("c.txt", "3"), write("d.txt", "4")] }, { content: "never reached" }];
    const { ok } = await runInProcess({ ...(await configFor(world)), caps: { steps: 3, minutes: 20 } });
    const last = world.events().at(-1) as { kind: string; message: string; retryable: boolean };
    expect(ok).toBe(false);
    expect(last).toMatchObject({ kind: "error", retryable: true });
    expect(last.message).toMatch(/ran out of steps/);
    expect(world.bucket.keys()).toEqual([]);
  });

  it("fails with a plain message when the build output is too big for the Worker", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = [
      { toolCalls: [write("index.html", INDEX_HTML), write("style.css", STYLE_CSS), write("build.mjs", BUILD_JS + 'writeFileSync("dist/big.bin", Buffer.alloc(2 * 1024 * 1024 + 5));\n')] },
      { toolCalls: [complete("s1"), complete("s2"), complete("s3")] },
      { content: "Done." },
    ];
    const { ok } = await runInProcess(await configFor(world));
    const last = world.events().at(-1) as { kind: string; message: string };
    expect(ok).toBe(false);
    expect(last.kind).toBe("error");
    expect(last.message).toMatch(/big\.bin is over 2 MB/);
    expect(world.bucket.keys("apps/")).toEqual([]);
  });

  it("carries on, and still finishes, when the events endpoint is down", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = happyBuild();
    world.down.events = true;
    const { ok, sender } = await runInProcess(await configFor(world));
    expect(ok).toBe(true);
    expect(world.batches).toEqual([]);
    expect(sender.dropped).toBeGreaterThan(0);
    expect(world.bucket.keys("apps/study-timer/").length).toBe(5);
  });

  /** An app published earlier: one live version with its source, the way a finished run leaves it. Returns the source bytes. */
  async function seedApp(slug: string, version: string): Promise<Buffer> {
    const sourceDir = mkdtempSync(path.join(tmpdir(), "pn-old-"));
    writeFileSync(path.join(sourceDir, "index.html"), INDEX_HTML);
    writeFileSync(path.join(sourceDir, "style.css"), STYLE_CSS);
    writeFileSync(path.join(sourceDir, "build.mjs"), BUILD_JS);
    writeFileSync(path.join(sourceDir, "package.json"), '{"name":"timer"}\n');
    const { bytes } = await buildSourceTarball(sourceDir);
    rmSync(sourceDir, { recursive: true, force: true });
    const headers = { authorization: `Bearer ${await signToken(SECRET, "deploy", slug, 600)}` };
    expect((await fetch(`${world.origin}/_deploy/${slug}/${version}/index.html`, { method: "PUT", headers, body: INDEX_HTML })).status).toBe(200);
    expect((await fetch(`${world.origin}/_source/${slug}/${version}`, { method: "PUT", headers, body: new Uint8Array(bytes) })).status).toBe(204);
    expect((await fetch(`${world.origin}/_deploy/${slug}/${version}/commit`, { method: "POST", headers, body: JSON.stringify({ files: 1, source: true }) })).status).toBe(200);
    return bytes;
  }

  const redHeading = (): FakeTurn[] => [
    { reasoning: "One custom property.", content: '{"summary":"Make the heading red.","steps":["Change the heading color","Check the build"]}' },
    { toolCalls: [{ name: "read", args: { path: "style.css" } }, { name: "edit", args: { path: "style.css", edits: [{ oldText: "color: #111;", newText: "color: #c00;" }] } }, complete("s1")] },
    { toolCalls: [{ name: "bash", args: { command: "node build.mjs" } }, complete("s2")] },
    { content: "The heading is red now." },
  ];

  it("edits an app: downloads the saved source of one slug, changes it, deploys to another and saves the new source", async () => {
    await seedApp("old-timer", "old-1");

    world.llm.script.build = redHeading();
    const config = await configFor(world, {
      mode: "edit",
      prompt: "make the heading red",
      slug: "new-timer",
      version: "run-edit-1",
      source: { slug: "old-timer", token: await signToken(SECRET, "deploy", "old-timer", 600) },
      caps: { steps: 40, minutes: 8 },
    });
    const { ok } = await runInProcess(config);
    const events = world.events();
    expect(ok).toBe(true);

    expect(world.llm.requests.map((r) => r.role)).toEqual(["build", "build", "build", "build"]);
    expect(world.llm.requests[0].body.tools).toBeUndefined();
    expect(world.llm.requests[1].body.messages[0].content).toContain("Make the requested change only");
    expect(JSON.stringify(world.llm.requests[1].body.messages[1])).toContain("Make this change");
    expect(tools_(events).some((t) => t.label === "Get the saved source" && t.state === "done")).toBe(true);
    expect(tools_(events).some((t) => t.tool === "install" && t.state === "done")).toBe(true);
    const file = events.find((e) => e.kind === "file") as Extract<AgentEvent, { kind: "file" }>;
    expect(file).toMatchObject({ path: "style.css", status: "changed", additions: 1, deletions: 1 });
    expect(events.find((e) => e.kind === "preview")).toMatchObject({ reload: true });
    expect(events[events.length - 1]).toEqual({ kind: "done", liveUrl: config.appUrl, summary: "The heading is red now." });

    expect(await (await fetch(`${config.appUrl}assets/style.css`)).text()).toContain("color: #c00;");
    expect(world.bucket.keys("apps/new-timer/")).toContain("apps/new-timer/live.json");
    expect(world.bucket.objects.has("private/new-timer/run-edit-1/source.tgz")).toBe(true);
    expect(world.bucket.objects.has("private/old-timer/old-1/source.tgz")).toBe(true);
    expect(world.bucket.keys("apps/old-timer/")).toEqual(["apps/old-timer/live.json", "apps/old-timer/old-1/index.html"]);
    const unpack = mkdtempSync(path.join(tmpdir(), "pn-unpack-"));
    writeFileSync(path.join(unpack, "s.tgz"), world.bucket.objects.get("private/new-timer/run-edit-1/source.tgz")!.bytes);
    execFileSync("tar", ["-xzf", path.join(unpack, "s.tgz"), "-C", unpack]);
    expect(readFileSync(path.join(unpack, "style.css"), "utf8")).toContain("color: #c00;");
    rmSync(unpack, { recursive: true, force: true });
  });

  it("keeps the live app and its saved source as they were, and says so, when the new source cannot be saved", async () => {
    const before = await seedApp("old-timer", "old-1");
    world.down.sourcePut = true;
    world.llm.script.build = redHeading();
    const config = await configFor(world, {
      mode: "edit",
      prompt: "make the heading red",
      slug: "old-timer",
      version: "run-edit-2",
      source: { slug: "old-timer", token: await signToken(SECRET, "deploy", "old-timer", 600) },
      caps: { steps: 40, minutes: 8 },
    });
    const { ok } = await runInProcess(config);
    const events = world.events();
    expect(ok).toBe(false);
    const last = events.at(-1) as { kind: string; message: string; retryable: boolean };
    expect(last).toMatchObject({ kind: "error", retryable: true });
    expect(last.message).toMatch(/saving the source/);
    expect(last.message).toMatch(/app is unchanged/);
    expect(kinds(events)).not.toContain("done");
    expect(events.some((e) => e.kind === "screenshot")).toBe(false);

    // the app people see is still the old version, and the source an edit would start from is still the old one
    expect(await (await fetch(config.appUrl)).text()).toBe(INDEX_HTML);
    expect(JSON.parse(Buffer.from(world.bucket.objects.get("apps/old-timer/live.json")!.bytes).toString("utf8")).version).toBe("old-1");
    world.down.sourcePut = false;
    const read = await fetch(`${world.origin}/_source/old-timer`, { headers: { authorization: `Bearer ${config.source!.token}` } });
    expect(read.status).toBe(200);
    expect(Buffer.from(await read.arrayBuffer()).equals(before)).toBe(true);
  });
});

describe.skipIf(!installed)("pn-runner binary (the esbuild bundle, run as a process)", () => {
  let bundlePath: string;
  let binDir: string;

  beforeAll(async () => {
    binDir = mkdtempSync(path.join(tmpdir(), "pn-bin-"));
    const { bundle } = await import("../build.mjs");
    bundlePath = await bundle(path.join(binDir, "pn-runner.mjs"));
  }, 60_000);
  afterAll(() => rmSync(binDir, { recursive: true, force: true }));

  function runBinary(config: RunnerConfig, env: Record<string, string> = {}): Promise<{ code: number | null; stderr: string; configLeft: boolean }> {
    const file = path.join(cwd, "..", `run-${path.basename(cwd)}.json`);
    writeFileSync(file, JSON.stringify(config));
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [bundlePath, file], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, PN_RUN_TOKEN: TOKEN, RUNNER_BUILD_COMMAND: "node build.mjs", RUNNER_INSTALL_COMMAND: "true", ...env },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
      child.on("close", (code) => {
        const configLeft = existsSync(file);
        rmSync(file, { force: true });
        resolve({ code, stderr, configLeft });
      });
    });
  }

  it("exits 0 after sending done, with the files deployed and the source saved", async () => {
    world.llm.script.plan = [plan()];
    world.llm.script.build = happyBuild();
    const config = await configFor(world, { previewUrl: null, ports: BINARY_PORTS });
    const { code, stderr, configLeft } = await runBinary(config);
    expect(stderr).not.toMatch(/unexpected error/);
    expect(code, stderr).toBe(0);
    expect(configLeft, "run.json holds the deploy token, so the runner deletes it once read (#1)").toBe(false);
    const events = world.events();
    expect(events.at(-1)).toMatchObject({ kind: "done", liveUrl: config.appUrl });
    expect(events.some((e) => e.kind === "preview")).toBe(false);
    expect(world.bucket.keys("apps/study-timer/").length).toBeGreaterThanOrEqual(4);
    expect(world.bucket.objects.has("private/study-timer/run-e2e-1/source.tgz")).toBe(true);
    expect(world.batches.every((b) => b.auth === `Bearer ${TOKEN}`)).toBe(true);
  }, 60_000);

  it("exits 1 after sending an error event when the run fails", async () => {
    world.llm.script.plan = [{ status: 402, message: "Your usage is spent." }];
    const { code } = await runBinary(await configFor(world, { ports: BINARY_PORTS }));
    expect(code).toBe(1);
    expect(world.events().at(-1)).toMatchObject({ kind: "error", retryable: false });
  }, 60_000);

  it("exits 1 with a usage line and no events when there is no config, token or file", async () => {
    const noToken = await new Promise<number | null>((resolve) => spawn(process.execPath, [bundlePath, "x.json"], { env: { PATH: process.env.PATH } }).on("close", resolve));
    expect(noToken).toBe(1);
    const missing = await runBinary(await configFor(world, { ports: BINARY_PORTS }), { PN_RUN_TOKEN: "" });
    expect(missing.code).toBe(1);
    expect(world.batches).toEqual([]);
  }, 60_000);
});
