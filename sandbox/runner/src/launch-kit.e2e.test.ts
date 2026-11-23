import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { agentEventSchema } from "../../../lib/agents/event-schema";
import type { AgentEvent } from "../../../lib/agents/events";
import type { RunnerConfig } from "../../../lib/agents/runner-config";
import { signToken } from "../../../lib/agents/signing";
import { RepositoryChanged } from "./clone";
import { runCommand, type CommandRunner } from "./exec";
import { runLaunchKit } from "./launch-kit";
import { EventSender } from "./sender";
import type { FakeTurn } from "./testing/fake-llm";
import { makePng } from "./testing/png";
import { SECRET, startWorld, type World } from "./testing/world";

const here = path.dirname(fileURLToPath(import.meta.url));
const installed = existsSync(path.join(here, "../node_modules/@earendil-works/pi-coding-agent/package.json"));
const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const RUN_TOKEN = "run-token-launch-kit";
const GH_TOKEN = "ghs-TOKENvalue1234567890abcdef";
const SLUG = "lk-abc123";
const BINARY_PORTS = { start: 45200, end: 45210 };
const REPO_URL = "https://github.com/ada/study-timer";
const ENV_ALLOWLIST = ["PATH", "HOME", "LANG", "TERM", "NODE_ENV", "PORT", "PN_DEMO_URL", "PN_PLAYWRIGHT", "PLAYWRIGHT_BROWSERS_PATH"];
const SET_BY_BASH = ["PWD", "SHLVL", "_", "OLDPWD"];

const OLD_README = "# study-timer\n\nA timer. Does stuff, powerful and blazing.\n\n## License\n\nMIT, see LICENSE.\n";
const NEW_README = [
  "# study-timer",
  "",
  "study-timer is a small web page that counts down a focus block. It nags you when you switch tabs.",
  "",
  "![A short demo of the project](docs/demo.gif)",
  "",
  "## Install",
  "",
  "Run npm install.",
  "",
  "## Use",
  "",
  "Run npm start and open the address it prints.",
  "",
  "## License",
  "",
  "MIT, see LICENSE.",
  "",
].join("\n");

const SERVER_JS = `import http from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".pn", { recursive: true });
writeFileSync(".pn/app-env.json", JSON.stringify(Object.keys(process.env).sort()));
http.createServer((req, res) => res.end("study timer")).listen(Number(process.env.PORT), "127.0.0.1");
`;

const FACTS = { name: "study-timer", purpose: "A web page that counts down a focus block and nags you when you switch tabs.", languages: ["JavaScript"], install: "npm install", run: "npm start", webApp: true, port: null, commands: [{ command: "npm start", what: "starts the server" }] };
const POSTS = {
  pn: "I made study-timer, a web page that counts down a focus block. It nags you when you switch tabs. I would like feedback on how the nags read.",
  x: `A focus timer that nags you when you switch tabs. Small and readable. ${REPO_URL}`,
  linkedin: [
    "I built study-timer, a web page that counts down a focus block and nags you when you switch tabs.",
    "It is a small JavaScript project. You pick a block of time, and when the tab loses focus the page tells you so, plainly and without a lecture. The server is a few lines of Node, and the page needs no build step.",
    "I kept it small on purpose so that a classmate could open the files on a weekend and understand all of it before lunch. There is no account and no database, and the settings stay in the browser.",
    `If you want to try it, run npm install and npm start. The source is here: ${REPO_URL}`,
  ].join("\n\n"),
};

const write = (file: string, content: string) => ({ name: "write", args: { path: file, content } });
const complete = (stepId: string) => ({ name: "complete_step", args: { stepId } });

let world: World;
let work: string;
let cwd: string;
let framesSrc: string;
let savedToken: string | undefined;

beforeAll(() => {
  savedToken = process.env.PN_RUN_TOKEN;
  process.env.PN_RUN_TOKEN = RUN_TOKEN;
  framesSrc = mkdtempSync(path.join(tmpdir(), "pn-lk-frames-"));
  const specs: Array<[string, number, number]> = [["01", 1, 0.02], ["02", 2, 0.3], ["03", 3, 0.12], ["04", 4, 0], ["05", 5, 0.06]];
  for (const [name, seed, busy] of specs) writeFileSync(path.join(framesSrc, `${name}.png`), makePng({ seed, busy }));
});
afterAll(() => {
  rmSync(framesSrc, { recursive: true, force: true });
  if (savedToken === undefined) delete process.env.PN_RUN_TOKEN;
  else process.env.PN_RUN_TOKEN = savedToken;
});
beforeEach(async () => {
  world = await startWorld();
  work = mkdtempSync(path.join(tmpdir(), "pn-lk-"));
  cwd = path.join(work, "run");
  mkdirSync(cwd);
});
afterEach(async () => {
  await world.close();
  rmSync(work, { recursive: true, force: true });
});

const gitEnv = (date: string) => ({ ...process.env, GIT_AUTHOR_NAME: "Ada", GIT_AUTHOR_EMAIL: "ada@example.test", GIT_COMMITTER_NAME: "Ada", GIT_COMMITTER_EMAIL: "ada@example.test", GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });

/** A local repository standing in for the GitHub one: a tiny web app with a README, a license and a history. */
function makeSource(o: { web?: boolean; daysAgo?: number[]; empty?: boolean } = {}): string {
  const dir = path.join(work, "source");
  mkdirSync(dir);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  if (o.empty) return dir;
  const days = o.daysAgo ?? [1, 1, 2, 9, 10, 11, 12, 17, 18, 19, 30, 31];
  writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "study-timer", type: "module", scripts: { start: "node server.js" } }, null, 2));
  if (o.web !== false) writeFileSync(path.join(dir, "server.js"), SERVER_JS);
  writeFileSync(path.join(dir, "README.md"), OLD_README);
  writeFileSync(path.join(dir, "LICENSE"), "MIT License\n");
  for (const [i, ago] of days.entries()) {
    writeFileSync(path.join(dir, "CHANGELOG.md"), `change ${i}\n`);
    const date = new Date(Date.now() - ago * 24 * 3600_000).toISOString();
    execFileSync("git", ["add", "-A"], { cwd: dir, env: gitEnv(date) });
    execFileSync("git", ["commit", "-q", "-m", `change ${i}`], { cwd: dir, env: gitEnv(date) });
  }
  return dir;
}

async function configFor(outputs: Partial<RunnerConfig["launchKit"] extends infer K ? (K extends { outputs: infer O } ? O : never) : never>, extra: Partial<RunnerConfig> = {}): Promise<RunnerConfig> {
  return {
    runId: "run-lk",
    agent: "launch_kit",
    mode: "build",
    prompt: "Launch kit for ada/study-timer",
    proxyUrl: world.origin,
    appsUrl: world.origin,
    appUrl: `${world.origin}/${SLUG}/`,
    slug: SLUG,
    version: "run-lk-1",
    deployToken: await signToken(SECRET, "artifact", SLUG, 600),
    source: null,
    launchKit: { repo: "ada/study-timer", repoId: 7, branch: "main", cloneUrl: `${REPO_URL}.git`, token: GH_TOKEN, outputs: { readme: false, gif: false, cover: false, posts: false, ...outputs } },
    previewUrl: null,
    caps: { steps: 60, minutes: 10 },
    worker: null,
    ports: { start: 0, end: 0 },
    ...extra,
  };
}

const stubScreenshot = async (request: { url: string; file: string; width: number; height: number }) => {
  mkdirSync(path.dirname(request.file), { recursive: true });
  writeFileSync(request.file, makePng({ seed: 99, busy: 0.2, width: request.width, height: request.height }));
  return { width: request.width, height: request.height };
};

/** ffmpeg is the one tool this machine may lack. This stand-in writes a GIF-shaped file for the ffmpeg command and runs everything else for real. */
const standInFfmpeg: CommandRunner = (command, options) => {
  const out = /^'ffmpeg'.* '([^']+\.gif)'$/.exec(command)?.[1];
  if (!out) return runCommand(command, options);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(2000)]));
  return Promise.resolve({ code: 0, output: "", timedOut: false });
};

async function run(config: RunnerConfig, source: string, extra: { exec?: CommandRunner; now?: () => number; confirmPublic?: () => Promise<void> } = {}) {
  const { makeCreateSession } = await import("./pi");
  const sender = new EventSender({ proxyUrl: config.proxyUrl, token: RUN_TOKEN, intervalMs: 20, retryDelayMs: 5, maxDelayMs: 20, giveUpAfterMs: 300, log: () => undefined });
  const ok = await runLaunchKit({
    config,
    cwd,
    emit: (e) => sender.push(e),
    createSession: makeCreateSession({ proxyUrl: config.proxyUrl, token: RUN_TOKEN, cwd: path.join(cwd, "repo") }),
    runToken: RUN_TOKEN,
    cloneSource: source,
    confirmPublic: extra.confirmPublic,
    screenshot: stubScreenshot,
    playwrightPath: "/fake/playwright/index.js",
    exec: extra.exec,
    now: extra.now,
    sleep: async () => undefined,
  });
  await sender.flush(10_000);
  return { ok, events: world.events() };
}

const demoMjs = () => `import { cpSync, mkdirSync, writeFileSync } from "node:fs";
const res = await fetch(process.env.PN_DEMO_URL);
writeFileSync(".pn/demo-hit.json", JSON.stringify({ status: res.status, body: await res.text(), env: Object.keys(process.env).sort(), playwright: process.env.PN_PLAYWRIGHT }));
mkdirSync(".pn/frames", { recursive: true });
cpSync(${JSON.stringify(framesSrc)}, ".pn/frames", { recursive: true });
`;

const readTurns = (facts: object = FACTS): FakeTurn[] => [
  { toolCalls: [{ name: "bash", args: { command: "ls -a" } }, { name: "read", args: { path: "package.json" } }] },
  { toolCalls: [write(".pn/facts.json", JSON.stringify(facts)), complete("read")] },
  { content: "Read the project." },
];
const demoTurns = (): FakeTurn[] => [
  { toolCalls: [write(".pn/demo.json", JSON.stringify({ install: null, start: "node server.js", readyPath: "/" })), write(".pn/demo.mjs", demoMjs()), complete("demo")] },
  { content: "Wrote the demo script." },
];
const readmeTurns = (): FakeTurn[] => [{ toolCalls: [{ name: "read", args: { path: "README.md" } }] }, { toolCalls: [write("README.md", NEW_README), complete("readme")] }, { content: "Rewrote the README." }];

const kinds = (events: AgentEvent[]) => events.map((e) => e.kind);
const artifacts = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { kind: "artifact" }> => e.kind === "artifact");
const verbs = (events: AgentEvent[]) => events.filter((e): e is Extract<AgentEvent, { kind: "status" }> => e.kind === "status").map((e) => e.verb);
const ticks = (events: AgentEvent[], state: string) => events.filter((e) => e.kind === "step" && e.state === state).map((e) => (e as { stepId: string }).stepId);

function assertNoToken(events: AgentEvent[]) {
  expect(JSON.stringify(events)).not.toContain(GH_TOKEN);
  expect(JSON.stringify(world.llm.requests)).not.toContain(GH_TOKEN);
  for (const entry of world.bucket.objects.values()) expect(Buffer.from(entry.bytes).includes(GH_TOKEN)).toBe(false);
  const repo = path.join(cwd, "repo");
  if (existsSync(repo)) {
    expect(readFileSync(path.join(repo, ".git", "config"), "utf8")).not.toContain(GH_TOKEN);
    const grep = (() => {
      try {
        return execFileSync("grep", ["-rIl", GH_TOKEN, repo], { encoding: "utf8" });
      } catch {
        return "";
      }
    })();
    expect(grep).toBe("");
  }
}

describe.skipIf(!installed)("runLaunchKit end to end (real Pi session, fake model, the real apps Worker, a local git repository)", () => {
  const full = (name: string, exec: CommandRunner | undefined, skip: boolean) =>
    it.skipIf(skip)(name, async () => {
      world.llm.script.read = readTurns();
      world.llm.script.build = demoTurns();
      world.llm.script.write = [...readmeTurns(), { content: JSON.stringify(POSTS) }];
      const config = await configFor({ readme: true, gif: true, cover: true, posts: true });
      const { ok, events } = await run(config, makeSource(), { exec });

      expect(ok).toBe(true);
      for (const event of events) expect(agentEventSchema.safeParse(event).success, JSON.stringify(event).slice(0, 200)).toBe(true);
      expect(world.batches.every((b) => b.auth === `Bearer ${RUN_TOKEN}` && b.events.length <= 50)).toBe(true);

      // the plan is fixed: one step per output asked for, in order
      expect(events[0]).toEqual({
        kind: "plan",
        steps: [
          { id: "read", title: "Read the repository" },
          { id: "demo", title: "Record a demo" },
          { id: "chart", title: "Draw a chart" },
          { id: "readme", title: "Write the README" },
          { id: "posts", title: "Draft the launch posts" },
        ],
      });
      expect(ticks(events, "done")).toEqual(["read", "demo", "chart", "readme", "posts"]);
      expect(ticks(events, "failed")).toEqual([]);
      expect(verbs(events)).toEqual(expect.arrayContaining(["Reading the repository", "Preparing the demo", "Starting the app", "Recording the demo", "Building the GIF", "Choosing covers", "Drawing the chart", "Writing the README", "Drafting the launch posts"]));
      expect(events.some((e) => e.kind === "tool" && e.label === "Clone the repository" && e.state === "done")).toBe(true);
      expect(events.some((e) => e.kind === "tool" && e.tool === "bash" && e.label === "Start the app" && e.state === "done")).toBe(true);

      // artifacts, in order, each file stored before the event that names it
      const made = artifacts(events);
      expect(made.map((a) => [a.type, a.name])).toEqual([["gif", "demo.gif"], ["cover", "cover-1.png"], ["cover", "cover-2.png"], ["chart", "chart.png"], ["readme", "readme.md"], ["posts", "posts.json"]]);
      for (const a of made.filter((m) => m.type === "gif" || m.type === "cover" || m.type === "chart")) {
        const putAt = world.timeline.findIndex((t) => t.kind === "put" && t.name === a.name);
        const eventAt = world.timeline.findIndex((t) => t.kind === "events" && t.events.some((e) => e.kind === "artifact" && e.name === a.name));
        expect(putAt, a.name).toBeGreaterThanOrEqual(0);
        expect(putAt, a.name).toBeLessThan(eventAt);
        expect(a.bytes).toBe(world.bucket.objects.get(`artifacts/${SLUG}/${a.name}`)!.bytes.byteLength);
      }
      expect(world.bucket.keys("artifacts/")).toEqual(["demo.gif", "chart.png", "cover-1.png", "cover-2.png"].sort().map((n) => `artifacts/${SLUG}/${n}`));

      // the GIF
      const gif = world.bucket.objects.get(`artifacts/${SLUG}/demo.gif`)!.bytes;
      expect(Buffer.from(gif.subarray(0, 6)).toString()).toBe("GIF89a");
      expect(gif.byteLength).toBeLessThan(6 * 1024 * 1024);
      expect(made[0]).toMatchObject({ label: "Demo", width: 800, height: 500 });

      // the covers: the two largest different frames, never the blank one
      const frame = (name: string) => readFileSync(path.join(framesSrc, name));
      expect(Buffer.from(world.bucket.objects.get(`artifacts/${SLUG}/cover-1.png`)!.bytes)).toEqual(frame("02.png"));
      expect(Buffer.from(world.bucket.objects.get(`artifacts/${SLUG}/cover-2.png`)!.bytes)).toEqual(frame("03.png"));
      expect(made[1]).toMatchObject({ width: 1280, height: 800, label: "Screenshot 1" });

      // the chart
      expect(made[3]).toMatchObject({ width: 1280, height: 640, label: "Commits per week" });

      // README and posts
      expect(made[4].text).toBe(NEW_README);
      const fileEvents = events.filter((e): e is Extract<AgentEvent, { kind: "file" }> => e.kind === "file");
      expect(fileEvents.map((f) => f.path)).toEqual(["README.md"]);
      expect(fileEvents[0]).toMatchObject({ status: "changed" });
      expect(fileEvents[0].patch).toContain("+Run npm install.");
      expect(JSON.parse(made[5].text!)).toEqual(POSTS);

      // the end
      expect(events.at(-1)).toEqual({ kind: "done", summary: "Made a demo GIF, 2 screenshot covers, a commits chart, a new README and the launch posts." });
      expect(kinds(events).filter((k) => k === "done" || k === "error")).toEqual(["done"]);

      // the model was asked by role with the run token, the README prompt knows the GIF exists, posts are one plain call
      expect(world.llm.requests.every((r) => r.authorization === `Bearer ${RUN_TOKEN}`)).toBe(true);
      const piRequests = world.llm.requests.filter((r) => r.body.stream === true);
      expect(piRequests.map((r) => r.role)).toEqual(["read", "read", "read", "build", "build", "write", "write", "write"]);
      const readRequest = piRequests.find((r) => r.role === "read")!;
      expect(readRequest.body.messages[0].content).toContain("ada/study-timer");
      expect(readRequest.body.tools.map((t: { function: { name: string } }) => t.function.name).sort()).toEqual(["bash", "complete_step", "edit", "read", "write"]);
      expect(piRequests.find((r) => r.role === "build")!.body.messages[0].content).toContain(".pn/demo.mjs");
      expect(piRequests.find((r) => r.role === "write")!.body.messages[0].content).toContain("docs/demo.gif");
      const postsRequest = world.llm.requests.filter((r) => r.body.stream === false);
      expect(postsRequest).toHaveLength(1);
      expect(postsRequest[0].role).toBe("write");
      expect(postsRequest[0].body.tools).toBeUndefined();
      expect(JSON.stringify(postsRequest[0].body.messages)).toContain("study-timer is a small web page that counts down a focus block");

      // the member's code ran with an allowlisted environment and nothing else
      const repo = path.join(cwd, "repo");
      const appEnv = JSON.parse(readFileSync(path.join(repo, ".pn", "app-env.json"), "utf8")) as string[];
      const demoHit = JSON.parse(readFileSync(path.join(repo, ".pn", "demo-hit.json"), "utf8")) as { status: number; body: string; env: string[]; playwright: string };
      expect(demoHit).toMatchObject({ status: 200, body: "study timer", playwright: "/fake/playwright/index.js" });
      for (const keys of [appEnv, demoHit.env]) {
        expect(keys.filter((k) => !ENV_ALLOWLIST.includes(k) && !SET_BY_BASH.includes(k))).toEqual([]);
        expect(keys).toContain("PORT");
        expect(keys).not.toContain("PN_RUN_TOKEN");
      }

      // the token is nowhere
      assertNoToken(events);
      const config2 = readFileSync(path.join(repo, ".git", "config"), "utf8");
      expect(config2).toContain("[remote \"origin\"]");

      // and the repository on disk has the new README but nothing was pushed or committed
      expect(readFileSync(path.join(repo, "README.md"), "utf8")).toBe(NEW_README);
      expect(execFileSync("git", ["log", "--oneline"], { cwd: repo, encoding: "utf8" }).trim().split("\n")).toHaveLength(12);
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }).trim()).toBe("M README.md");

      // the Worker serves what was stored, to whoever holds the deploy token
      const served = await fetch(`${world.origin}/_artifact/${SLUG}/chart.png`, { headers: { authorization: `Bearer ${config.deployToken}` } });
      expect(served.status).toBe(200);
    }, 90_000);

  full("makes every output: GIF, covers, chart, README and posts (real ffmpeg)", undefined, !hasFfmpeg);
  full("makes every output with a stand-in for ffmpeg, which is the only tool replaced", standInFfmpeg, false);

  it("skips the demo, GIF and covers for a project that is not a web app, and still makes the rest", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false, run: null });
    world.llm.script.write = [...readmeTurns(), { content: JSON.stringify(POSTS) }];
    const { ok, events } = await run(await configFor({ readme: true, gif: true, cover: true, posts: true }), makeSource({ web: false }));
    expect(ok).toBe(true);
    expect(events.filter((e) => e.kind === "plan").map((e) => (e as { steps: Array<{ id: string }> }).steps.map((s) => s.id))).toEqual([["read", "demo", "chart", "readme", "posts"], ["read", "chart", "readme", "posts"]]);
    expect(artifacts(events).map((a) => a.name)).toEqual(["chart.png", "readme.md", "posts.json"]);
    expect(events.at(-1)).toEqual({
      kind: "done",
      summary: "Made a commits chart, a new README and the launch posts; skipped the demo GIF and screenshot covers because this project is not a web app that can be opened in a browser.",
    });
    expect(world.llm.requests.some((r) => String(r.body.messages?.[0]?.content).includes("demo.mjs"))).toBe(false);
    expect(world.llm.requests.some((r) => String(r.body.messages?.[0]?.content).includes("docs/demo.gif"))).toBe(false);
    assertNoToken(events);
  }, 60_000);

  it("draws no chart, and says nothing about it, when the history is too short", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    world.llm.script.write = readmeTurns();
    const { ok, events } = await run(await configFor({ readme: true, cover: true }), makeSource({ web: false, daysAgo: [1, 2, 3] }));
    expect(ok).toBe(true);
    expect(artifacts(events).map((a) => a.name)).toEqual(["readme.md"]);
    expect(events.filter((e) => e.kind === "plan").at(-1)).toMatchObject({ steps: [{ id: "read" }, { id: "readme" }] });
    const done = events.at(-1) as { summary: string };
    expect(done.summary).toBe("Made a new README; skipped the screenshot covers because this project is not a web app that can be opened in a browser.");
    expect(done.summary).not.toMatch(/chart/);
  }, 60_000);

  it("is an error, with a plain sentence, when nothing asked for could be made", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    const { ok, events } = await run(await configFor({ gif: true }), makeSource({ web: false }));
    expect(ok).toBe(false);
    const last = events.at(-1) as { kind: string; message: string; retryable: boolean };
    expect(last).toMatchObject({ kind: "error", retryable: true });
    expect(last.message).toBe("Nothing could be made from this repository: the demo GIF because this project is not a web app that can be opened in a browser.");
    expect(artifacts(events)).toEqual([]);
  }, 60_000);

  it("skips the GIF and covers when the app will not start, logs why, and still finishes the README", async () => {
    const broken = [...demoTurns()];
    broken[0] = { toolCalls: [write(".pn/demo.json", JSON.stringify({ install: null, start: "node nothing-here.js", readyPath: "/" })), write(".pn/demo.mjs", "process.exit(0)\n"), complete("demo")] };
    world.llm.script.read = readTurns();
    world.llm.script.build = broken;
    world.llm.script.write = readmeTurns();
    const { ok, events } = await run(await configFor({ readme: true, gif: true, cover: true }), makeSource({ daysAgo: [1] }));
    expect(ok).toBe(true);
    expect(artifacts(events).map((a) => a.name)).toEqual(["readme.md"]);
    expect(ticks(events, "failed")).toEqual(["demo"]);
    expect(events.some((e) => e.kind === "log" && /Skipped the demo GIF and screenshot covers: the app stopped before it was ready/.test(e.text))).toBe(true);
    expect((events.at(-1) as { summary: string }).summary).toBe("Made a new README; skipped the demo GIF and screenshot covers because the app stopped before it was ready.");
    expect(world.llm.requests.map((r) => r.role)).not.toContain("rescue");
  }, 90_000);

  it("drops blank frames: a script that only takes blank pictures makes no GIF or cover", async () => {
    const blankDir = mkdtempSync(path.join(tmpdir(), "pn-lk-blank-"));
    for (const n of ["01", "02", "03"]) writeFileSync(path.join(blankDir, `${n}.png`), makePng({ busy: 0 }));
    const script = demoMjs().replace(JSON.stringify(framesSrc), JSON.stringify(blankDir));
    const turns = demoTurns();
    turns[0] = { toolCalls: [write(".pn/demo.json", JSON.stringify({ install: null, start: "node server.js", readyPath: "/" })), write(".pn/demo.mjs", script), complete("demo")] };
    world.llm.script.read = readTurns();
    world.llm.script.build = turns;
    world.llm.script.write = readmeTurns();
    const { ok, events } = await run(await configFor({ readme: true, gif: true, cover: true }), makeSource({ daysAgo: [1] }));
    rmSync(blankDir, { recursive: true, force: true });
    expect(ok).toBe(true);
    expect(artifacts(events).map((a) => a.name)).toEqual(["readme.md"]);
    expect((events.at(-1) as { summary: string }).summary).toContain("because the recorded frames were blank");
  }, 90_000);

  it("drops the posts, and says so, when the second answer still breaks the rules", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    const bad = JSON.stringify({ ...POSTS, pn: "One sentence only!" });
    world.llm.script.write = [...readmeTurns(), { content: bad }, { content: bad }];
    const { ok, events } = await run(await configFor({ readme: true, posts: true }), makeSource({ web: false, daysAgo: [1] }));
    expect(ok).toBe(true);
    expect(artifacts(events).map((a) => a.type)).toEqual(["readme"]);
    expect(ticks(events, "failed")).toEqual(["posts"]);
    expect((events.at(-1) as { summary: string }).summary).toBe("Made a new README; skipped the launch posts because the drafts broke the writing rules twice.");
    const retry = world.llm.requests.filter((r) => r.role === "write" && r.body.stream === false)[1];
    expect(JSON.stringify(retry.body.messages)).toContain("pn has an exclamation mark.");
  }, 60_000);

  it("starts no posts call, and no retry, after reading used the run's whole ten minutes", async () => {
    let clock = 0;
    const read: Array<FakeTurn | (() => FakeTurn)> = readTurns({ ...FACTS, webApp: false });
    const last = read[read.length - 1] as FakeTurn;
    read[read.length - 1] = () => {
      clock += 599_000;
      return last;
    };
    world.llm.script.read = read;
    const bad = JSON.stringify({ ...POSTS, pn: "One sentence only." });
    world.llm.script.write = [
      () => {
        clock += 180_000;
        return { content: bad };
      },
      { content: JSON.stringify(POSTS) },
    ];
    const { ok, events } = await run(await configFor({ posts: true }), makeSource({ web: false, daysAgo: [1] }), { now: () => 1_000_000 + clock });
    expect(world.llm.requests.filter((r) => r.role === "write")).toHaveLength(1);
    expect(ok).toBe(false);
    expect(artifacts(events)).toEqual([]);
    expect(events.at(-1)).toMatchObject({ kind: "error", message: expect.stringContaining("the launch posts because the run used all of its steps or minutes") });
  }, 60_000);

  it("charts the whole interval, not the last 100 commits, of a repository with more history than the clone takes", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    const daysAgo = Array.from({ length: 130 }, (_, i) => 1 + Math.floor((i * 70) / 130));
    const { ok, events } = await run(await configFor({ cover: true }), makeSource({ web: false, daysAgo: daysAgo.reverse() }));
    expect(ok).toBe(true);
    expect(artifacts(events).map((a) => a.type)).toEqual(["chart"]);
    expect(readFileSync(path.join(cwd, "repo", ".pn", "chart.svg"), "utf8")).toContain("last 26 weeks, 130 commits");
  }, 120_000);

  it("shortens a README that is over 100 KB by asking the model again", async () => {
    const huge = `# study-timer\n\nstudy-timer counts down a focus block.\n\n${"A long paragraph about timers. ".repeat(4000)}\n`;
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    world.llm.script.write = [
      { toolCalls: [write("README.md", huge), complete("readme")] },
      { content: "Wrote the README." },
      (request) => {
        expect(JSON.stringify(request.body.messages.at(-1))).toContain("must be under 100000");
        return { toolCalls: [write("README.md", NEW_README)] };
      },
      { content: "Shortened it." },
    ];
    const { ok, events } = await run(await configFor({ readme: true }), makeSource({ web: false, daysAgo: [1] }));
    expect(ok).toBe(true);
    expect(artifacts(events)[0].text).toBe(NEW_README);
  }, 60_000);

  it("is a final, not retryable error when the proxy answers 402, and makes nothing", async () => {
    world.llm.script.read = [{ status: 402, message: "Your usage is spent." }];
    const { ok, events } = await run(await configFor({ readme: true }), makeSource());
    expect(ok).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "error", message: "Your usage is spent for now, so the launch kit stopped. Check Usage in Settings to see when it comes back.", retryable: false });
    expect(artifacts(events)).toEqual([]);
    expect(world.llm.requests).toHaveLength(1);
    assertNoToken(events);
  }, 60_000);

  it("stops with a plain error when the posts call is answered 402, after the other outputs were made", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    world.llm.script.write = [...readmeTurns(), { status: 402, message: "Your usage is spent." }];
    const { ok, events } = await run(await configFor({ readme: true, posts: true }), makeSource({ web: false, daysAgo: [1] }));
    expect(ok).toBe(false);
    expect(artifacts(events).map((a) => a.name)).toEqual(["readme.md"]);
    expect(events.at(-1)).toMatchObject({ kind: "error", retryable: false });
    expect(ticks(events, "failed")).toEqual(["posts"]);
  }, 60_000);

  it("is an error with a plain sentence when the repository cannot be cloned or is empty", async () => {
    const missing = await run(await configFor({ readme: true }), path.join(work, "does-not-exist"));
    expect(missing.ok).toBe(false);
    expect(missing.events.at(-1)).toMatchObject({ kind: "error", message: "The repository could not be read. Check that the Project Network app is installed on it.", retryable: false });
    assertNoToken(missing.events);
  }, 60_000);

  it("stops before reading anything when GitHub says the repository is no longer public right before the clone (#7)", async () => {
    let asked = 0;
    const confirmPublic = async () => {
      asked += 1;
      throw new RepositoryChanged("The repository is no longer public, so Launch Kit stopped before reading it.");
    };
    const { ok, events } = await run(await configFor({ readme: true }), makeSource({ web: false, daysAgo: [1] }), { confirmPublic });
    expect(ok).toBe(false);
    expect(asked).toBe(1);
    expect(events.at(-1)).toMatchObject({ kind: "error", retryable: false, message: expect.stringContaining("no longer public") });
    expect(existsSync(path.join(cwd, "repo"))).toBe(false);
    expect(world.llm.requests).toHaveLength(0);
    assertNoToken(events);
  }, 60_000);

  it("stops the whole run, not only the chart, when the repository turns private after the clone and before the history is fetched (#7)", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    let asked = 0;
    const confirmPublic = async () => {
      asked += 1;
      if (asked === 2) throw new RepositoryChanged("The repository is no longer public, so Launch Kit stopped before reading it.");
    };
    const { ok, events } = await run(await configFor({ cover: true, readme: true }), makeSource({ web: false, daysAgo: [1, 2, 3] }), { confirmPublic });
    expect(ok).toBe(false);
    expect(asked).toBe(2);
    expect(events.at(-1)).toMatchObject({ kind: "error", retryable: false, message: expect.stringContaining("no longer public") });
    expect(artifacts(events)).toEqual([]);
  }, 60_000);

  it("says so when the repository has no commits", async () => {
    const { ok, events } = await run(await configFor({ readme: true }), makeSource({ empty: true }));
    expect(ok).toBe(false);
    expect(events.at(-1)).toMatchObject({ kind: "error", retryable: false, message: "The branch main was not found, or the repository has no files yet." });
  }, 60_000);

  it("stops at the step cap with a plain error when reading takes more calls than the run has", async () => {
    world.llm.script.read = [
      { toolCalls: [{ name: "bash", args: { command: "ls" } }, { name: "bash", args: { command: "ls -a" } }, { name: "bash", args: { command: "pwd" } }] },
      { toolCalls: [{ name: "bash", args: { command: "git log" } }, { name: "bash", args: { command: "git status" } }] },
      { content: "never reached" },
    ];
    const { ok, events } = await run({ ...(await configFor({ readme: true })), caps: { steps: 3, minutes: 10 } }, makeSource());
    expect(ok).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "error", message: "The launch kit ran out of steps or time while it was reading the repository. Try again.", retryable: true });
  }, 60_000);

  it("hands a loop in the read step to the rescue model once and goes on", async () => {
    const spin: FakeTurn = { toolCalls: [{ name: "bash", args: { command: "cat nothing" } }] };
    world.llm.script.read = [spin, spin, spin, spin];
    world.llm.script.rescue = [{ toolCalls: [write(".pn/facts.json", JSON.stringify({ ...FACTS, webApp: false })), complete("read")] }, { content: "Read it another way." }];
    world.llm.script.write = readmeTurns();
    const { ok, events } = await run(await configFor({ readme: true }), makeSource({ web: false, daysAgo: [1] }));
    expect(ok).toBe(true);
    expect(events).toContainEqual({ kind: "status", verb: "Trying another way" });
    expect([...new Set(world.llm.requests.map((r) => r.role))]).toEqual(["read", "rescue", "write"]);
  }, 60_000);
});

describe.skipIf(!installed)("pn-runner binary dispatches a Launch Kit run", () => {
  let bundlePath: string;
  let binDir: string;
  beforeAll(async () => {
    binDir = mkdtempSync(path.join(tmpdir(), "pn-lk-bin-"));
    const { bundle } = await import("../build.mjs");
    bundlePath = await bundle(path.join(binDir, "pn-runner.mjs"));
  }, 60_000);
  afterAll(() => rmSync(binDir, { recursive: true, force: true }));

  function runBinary(config: unknown, source?: string): Promise<{ code: number | null; stderr: string }> {
    const file = path.join(work, "run.json");
    writeFileSync(file, JSON.stringify(config));
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [bundlePath, file], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, PN_RUN_TOKEN: RUN_TOKEN, ...(source ? { RUNNER_LAUNCH_KIT_SOURCE: source } : {}) },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let stderr = "";
      child.stderr.on("data", (c: Buffer) => (stderr += c.toString()));
      child.on("close", (code) => resolve({ code, stderr }));
    });
  }

  it("clones the local source, makes the README and exits 0", async () => {
    world.llm.script.read = readTurns({ ...FACTS, webApp: false });
    world.llm.script.write = readmeTurns();
    const config = await configFor({ readme: true }, { ports: BINARY_PORTS });
    const { code, stderr } = await runBinary(config, makeSource({ web: false, daysAgo: [1] }));
    expect(code, stderr).toBe(0);
    const events = world.events();
    expect(artifacts(events).map((a) => a.name)).toEqual(["readme.md"]);
    expect(events.at(-1)).toMatchObject({ kind: "done" });
    assertNoToken(events);
    expect(stderr).not.toContain(GH_TOKEN);
  }, 90_000);

  it("exits 1 with a line on stderr and no events when launchKit is malformed", async () => {
    const config = await configFor({ readme: true }, { ports: BINARY_PORTS });
    const bad = { ...config, launchKit: { ...config.launchKit!, cloneUrl: "https://evil.test/ada/study-timer.git" } };
    const { code, stderr } = await runBinary(bad);
    expect(code).toBe(1);
    expect(stderr).toMatch(/cloneUrl must be/);
    expect(world.batches).toEqual([]);
  }, 60_000);

  it("exits 1 after sending an error event when the repository is missing", async () => {
    const { code } = await runBinary(await configFor({ readme: true }, { ports: BINARY_PORTS }), path.join(work, "nope"));
    expect(code).toBe(1);
    expect(world.events().at(-1)).toMatchObject({ kind: "error" });
  }, 60_000);
});
