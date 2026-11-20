import sharp from "sharp";
import { FAKE_README } from "@/lib/github/fake";
import { unifiedDiff } from "./diff";
import { renderStudyTimerScreenshot } from "./screenshot";
import { pct, Timeline } from "./ship-it";
import type { ReplayRecording, ReplayUsage } from "./types";

/**
 * A recorded Launch Kit run for a repository called study-timer, what the fake sandbox replays in development. The
 * repository is the one the fake GitHub App lists (lib/github/fake.ts). The images are drawn here, because a live run
 * records the real app with Playwright instead; the README and the posts are what a real run would roughly say.
 */
export const LAUNCH_KIT_REPO = "dev-account/study-timer";

export const LAUNCH_KIT_README = `# study-timer

A 25 minute focus timer that roasts you when you leave the tab. It is one HTML page with no build step and no network requests.

![A study timer counting down from 25 minutes](docs/demo.gif)

## Run it

Open \`index.html\` in a browser, or serve the folder:

\`\`\`
npx serve .
\`\`\`

## How it works

The timer counts down in \`script.js\`. The Page Visibility API tells the page when the tab loses focus, and the page answers with a line from the list of roasts at the top of the script. Add your own lines there.

## License

MIT
`;

export const LAUNCH_KIT_POSTS = {
  pn: "I wrote a study timer that roasts you when you switch tabs. It is one page of HTML, CSS and JavaScript, and the roasts are a list you can edit. The README now says how to run it, with a short demo.",
  x: "I made a study timer that roasts you when you leave the tab. One HTML page, no build step, roasts you can edit. https://github.com/dev-account/study-timer",
  linkedin:
    "I built a small study timer that roasts you when you leave the tab.\n\nIt counts down 25 minutes, and when the Page Visibility API says the tab lost focus, it answers with a line from a list of roasts. The list lives at the top of one script file, so changing the personality takes a minute.\n\nIt is a single HTML page with no build step and no network requests, so it runs from a folder or any static host.\n\nThe code and a short demo are on GitHub: https://github.com/dev-account/study-timer",
};

const gifFrame = (accent: string) => renderStudyTimerScreenshot(accent).then((png) => sharp(png).resize({ width: 800 }).png().toBuffer());

/** The bytes of one recorded file artifact, drawn from the same study timer the Ship It recording builds. */
export async function renderLaunchKitAsset(name: string): Promise<Buffer | null> {
  if (name === "demo.gif") {
    const frames = await Promise.all(["#2f5bd8", "#2f5bd8", "#d6322b"].map(gifFrame));
    return sharp(frames, { join: { animated: true } }).gif({ delay: [1200, 1200, 1200], loop: 0 }).toBuffer();
  }
  if (name === "cover-1.png") return renderStudyTimerScreenshot("#2f5bd8");
  if (name === "cover-2.png") return renderStudyTimerScreenshot("#d6322b", true);
  if (name === "chart.png") {
    const weeks = [2, 3, 5, 4, 8, 6, 9, 12, 7, 10];
    const bars = weeks
      .map((n, i) => `<rect x="${120 + i * 100}" y="${520 - n * 28}" width="64" height="${n * 28}" rx="4" fill="#2f5bd8"/>`)
      .join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640"><rect width="1280" height="640" fill="#f6f3ec"/><text x="120" y="90" font-family="serif" font-size="40" font-weight="600" fill="#1d1b17">Commits per week</text>${bars}<line x1="100" y1="520" x2="1180" y2="520" stroke="#ddd7c8" stroke-width="2"/></svg>`;
    return sharp(Buffer.from(svg)).png().toBuffer();
  }
  return null;
}

const READ_CALL: ReplayUsage = { role: "build", model: "deepseek-v4.1-flash", usagePct: pct(0.0151), tokens: { in: 9200, out: 640, cacheRead: 0, cacheWrite: 0 } };
const DEMO_CALL: ReplayUsage = { role: "build", model: "deepseek-v4.1-flash", usagePct: pct(0.021), tokens: { in: 6100, out: 1900, cacheRead: 2400, cacheWrite: 0 } };
const README_CALL: ReplayUsage = { role: "build", model: "deepseek-v4.1-flash", usagePct: pct(0.0178), tokens: { in: 7400, out: 1500, cacheRead: 3100, cacheWrite: 0 } };
const POSTS_CALL: ReplayUsage = { role: "write", model: "glm-5.3", usagePct: pct(0.0094), tokens: { in: 2600, out: 820, cacheRead: 0, cacheWrite: 0 } };

function buildLaunchKit(): ReplayRecording {
  const readme = unifiedDiff("README.md", FAKE_README, LAUNCH_KIT_README);
  const tl = new Timeline(1.6);
  tl.at(0, { kind: "status", verb: "Reading the repository" })
    .at(300, {
      kind: "plan",
      summary: "Read the repository, record the app, draw a chart, write the README and the posts.",
      steps: [
        { id: "s1", title: "Read the repository" },
        { id: "s2", title: "Record a demo" },
        { id: "s3", title: "Draw a chart" },
        { id: "s4", title: "Write the README" },
        { id: "s5", title: "Draft the launch posts" },
      ],
    })
    .at(200, { kind: "step", stepId: "s1", state: "active" })
    .at(300, { kind: "tool", callId: "c1", tool: "git", label: "Clone the repository", detail: LAUNCH_KIT_REPO, state: "running" })
    .at(1500, { kind: "tool", callId: "c1", tool: "git", label: "Clone the repository", detail: LAUNCH_KIT_REPO, state: "done", durationMs: 1480 })
    .at(300, { kind: "tool", callId: "c2", tool: "read", label: "Read README.md", detail: "README.md", state: "running" })
    .at(400, { kind: "tool", callId: "c2", tool: "read", label: "Read README.md", detail: "README.md", state: "done", durationMs: 380 })
    .at(200, { kind: "tool", callId: "c3", tool: "read", label: "Read index.html", detail: "index.html", state: "running" })
    .at(400, { kind: "tool", callId: "c3", tool: "read", label: "Read index.html", detail: "index.html", state: "done", durationMs: 360 })
    .at(200, { kind: "tool", callId: "c4", tool: "read", label: "Read script.js", detail: "script.js", state: "running" })
    .at(400, { kind: "tool", callId: "c4", tool: "read", label: "Read script.js", detail: "script.js", state: "done", durationMs: 410 })
    .at(500, { kind: "message", id: "m1", text: "A single page with a countdown and a list of roasts. No build step, so it can be opened from a folder.", done: true })
    .bill(READ_CALL)
    .at(300, { kind: "step", stepId: "s1", state: "done" })
    .at(200, { kind: "step", stepId: "s2", state: "active" })
    .at(100, { kind: "status", verb: "Starting the app" })
    .at(300, { kind: "tool", callId: "c5", tool: "bash", label: "Serve the page", detail: "npx serve . -l 4100", state: "running" })
    .at(1600, { kind: "tool", callId: "c5", tool: "bash", label: "Serve the page", detail: "npx serve . -l 4100", state: "done", durationMs: 1550 })
    .at(200, { kind: "status", verb: "Recording the demo" })
    .at(300, { kind: "tool", callId: "c6", tool: "screenshot", label: "Click through the timer", detail: "demo.mjs", state: "running" })
    .at(2400, { kind: "tool", callId: "c6", tool: "screenshot", label: "Click through the timer", detail: "demo.mjs", state: "done", durationMs: 2380 })
    .bill(DEMO_CALL)
    .at(300, { kind: "tool", callId: "c7", tool: "bash", label: "Build the GIF", detail: "ffmpeg frames to demo.gif", state: "running" })
    .at(1200, { kind: "tool", callId: "c7", tool: "bash", label: "Build the GIF", detail: "ffmpeg frames to demo.gif", state: "done", durationMs: 1190 })
    .at(100, { kind: "artifact", type: "gif", name: "demo.gif", label: "Demo", bytes: 153000, width: 800, height: 500 })
    .at(100, { kind: "artifact", type: "cover", name: "cover-1.png", label: "Cover, light", bytes: 40000, width: 1280, height: 800 })
    .at(100, { kind: "artifact", type: "cover", name: "cover-2.png", label: "Cover, dark", bytes: 41000, width: 1280, height: 800 })
    .at(200, { kind: "step", stepId: "s2", state: "done" })
    .at(200, { kind: "step", stepId: "s3", state: "active" })
    .at(100, { kind: "status", verb: "Drawing the chart" })
    .at(400, { kind: "tool", callId: "c8", tool: "bash", label: "Count commits per week", detail: "git log", state: "running" })
    .at(900, { kind: "tool", callId: "c8", tool: "bash", label: "Count commits per week", detail: "git log", state: "done", durationMs: 880 })
    .at(100, { kind: "artifact", type: "chart", name: "chart.png", label: "Commits per week", bytes: 21000, width: 1280, height: 640 })
    .at(200, { kind: "step", stepId: "s3", state: "done" })
    .at(200, { kind: "step", stepId: "s4", state: "active" })
    .at(100, { kind: "status", verb: "Writing README.md" })
    .at(300, { kind: "tool", callId: "c9", tool: "write", label: "Write README.md", detail: "README.md", state: "running" })
    .at(1700, { kind: "file", path: "README.md", status: "changed", additions: readme.additions, deletions: readme.deletions, patch: readme.patch })
    .at(200, { kind: "tool", callId: "c9", tool: "write", label: "Write README.md", detail: "README.md", state: "done", durationMs: 1900 })
    .bill(README_CALL)
    .at(100, { kind: "artifact", type: "readme", name: "readme.md", label: "README", text: LAUNCH_KIT_README })
    .at(200, { kind: "step", stepId: "s4", state: "done" })
    .at(200, { kind: "step", stepId: "s5", state: "active" })
    .at(100, { kind: "status", verb: "Writing the launch posts" })
    .at(1800, { kind: "artifact", type: "posts", name: "posts.json", label: "Launch posts", text: JSON.stringify(LAUNCH_KIT_POSTS) })
    .bill(POSTS_CALL)
    .at(200, { kind: "step", stepId: "s5", state: "done" })
    .at(300, { kind: "message", id: "m2", text: "The README, a demo GIF, two covers, a chart and three posts are ready. Nothing has been pushed to the repository.", done: true })
    .at(200, { kind: "done", summary: "Wrote a new README, recorded a 3 frame demo, made two covers and a chart, and drafted three posts." });
  return { id: "launch-kit", prompt: `Launch Kit for ${LAUNCH_KIT_REPO}`, events: tl.events, usage: tl.usage, files: {}, filesAtMs: Number.MAX_SAFE_INTEGER, appDir: "/home/user/app" };
}

export const LAUNCH_KIT_RECORDING: ReplayRecording = buildLaunchKit();
