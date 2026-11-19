/**
 * A recorded Ship It run, as a typed event stream with timings: "a study timer that roasts you when you check your
 * phone". It is a stand-in for the canonical replay recording, used by the dev lab (app/(app)/build/%5Flab) to judge the
 * whole run page in motion. `at` is milliseconds from the start of the run.
 */
import type { AgentEvent } from "./events";
import { contentToDiffLines, countDiffLines, parseUnifiedDiff } from "./diff";

export type TimedEvent = { at: number; event: AgentEvent };

export const SAMPLE_PREVIEW_URL = "https://roast-timer.pnapps.example";

const PACKAGE_PATCH = `--- a/package.json
+++ b/package.json
@@ -4,5 +4,5 @@
   "type": "module",
   "scripts": {
     "dev": "vite",
-    "build": "vite build"
+    "build": "tsc --noEmit && vite build"
   },
`;

const ROASTS_TS = `export const ROASTS = [
  "Your phone has no notes. You do.",
  "That notification will still be there at the break.",
  "Seven seconds in and you are already on your phone.",
  "The textbook is not going to open itself.",
  "Your future self saw that and sighed.",
];

export function pickRoast(count: number): string {
  return ROASTS[count % ROASTS.length];
}
`;

const APP_TSX_PARTS = [
  `import { useEffect, useRef, useState } from "react";
import { pickRoast } from "./roasts";

const SESSION_SECONDS = 25 * 60;

export default function App() {
  const [left, setLeft] = useState(SESSION_SECONDS);
  const [running, setRunning] = useState(false);
  const [roast, setRoast] = useState<string | null>(null);
  const strikes = useRef(0);
`,
  `
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(tick);
  }, [running]);

  useEffect(() => {
    if (!running) return;
    const onHide = () => {
      if (!document.hidden) return;
      strikes.current += 1;
      setRoast(pickRoast(strikes.current));
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [running]);
`,
  `
  const minutes = String(Math.floor(left / 60)).padStart(2, "0");
  const seconds = String(left % 60).padStart(2, "0");

  return (
    <main className="timer">
      <p className="clock">{minutes}:{seconds}</p>
      <button onClick={() => setRunning((r) => !r)}>
        {running ? "Pause" : "Start studying"}
      </button>
      {roast && <p className="roast">{roast}</p>}
    </main>
  );
}
`,
];

/** The finished App.tsx, for demos that stream code on their own. */
export const SAMPLE_APP_SOURCE = APP_TSX_PARTS.join("");

const STYLES_CSS = `:root {
  --ink: #1b1f2a;
  --paper: #f6f5f0;
  --signal: #2848c7;
}

body {
  margin: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: system-ui, sans-serif;
}

.timer {
  display: grid;
  gap: 1.25rem;
  justify-items: center;
  padding-top: 18vh;
}

.clock {
  font-size: 4.5rem;
  font-variant-numeric: tabular-nums;
  margin: 0;
}

button {
  background: var(--signal);
  color: white;
  border: 0;
  border-radius: 10px;
  padding: 0.7rem 1.2rem;
  font-size: 1rem;
}

.roast {
  max-width: 22rem;
  text-align: center;
  color: var(--ink);
}
`;

const FIX_PATCH = `--- a/src/App.tsx
+++ b/src/App.tsx
@@ -8,7 +8,7 @@
   const [running, setRunning] = useState(false);
   const [roast, setRoast] = useState<string | null>(null);
-  const strikes = useRef(0);
+  const strikes = useRef<number>(0);

   useEffect(() => {
     if (!running) return;
`;

const ROAST_PATCH = `--- a/src/App.tsx
+++ b/src/App.tsx
@@ -24,9 +24,12 @@
     const onHide = () => {
       if (!document.hidden) return;
+      const hiddenAt = Date.now();
-      strikes.current += 1;
-      setRoast(pickRoast(strikes.current));
+      const onBack = () => {
+        if (document.hidden || Date.now() - hiddenAt < 3000) return;
+        strikes.current += 1;
+        setRoast(pickRoast(strikes.current));
+        document.removeEventListener("visibilitychange", onBack);
+      };
+      document.addEventListener("visibilitychange", onBack);
     };
     document.addEventListener("visibilitychange", onHide);
`;

function file(path: string, content: string, status: "new" | "changed" = "new"): AgentEvent {
  return { kind: "file", path, status, additions: contentToDiffLines(content).length, deletions: 0, content };
}

function patch(path: string, text: string): AgentEvent {
  const { additions, deletions } = countDiffLines(parseUnifiedDiff(text));
  return { kind: "file", path, status: "changed", additions, deletions, patch: text };
}

function chunks(id: string, text: string, from: number, step: number, tail: Partial<Extract<AgentEvent, { kind: "message" }>> = {}): TimedEvent[] {
  const words = text.split(" ");
  const size = 4;
  const out: TimedEvent[] = [];
  for (let i = 0; i < words.length; i += size) {
    const piece = words.slice(i, i + size).join(" ") + (i + size < words.length ? " " : "");
    const last = i + size >= words.length;
    out.push({ at: from + (i / size) * step, event: { kind: "message", id, text: piece, ...(last ? tail : {}) } });
  }
  return out;
}

function thinking(id: string, text: string, from: number, step: number, ms: number): TimedEvent[] {
  const sentences = text.split(". ").map((s, i, all) => (i < all.length - 1 ? `${s}. ` : s));
  return sentences.map((s, i) => ({
    at: from + i * step,
    event: i === sentences.length - 1 ? { kind: "reasoning", id, text: s, done: true, ms } : { kind: "reasoning", id, text: s },
  }));
}

export const SAMPLE_RUN: TimedEvent[] = [
  { at: 0, event: { kind: "status", verb: "Planning" } },
  ...thinking(
    "r1",
    "The idea is a focus timer that notices when the member leaves the tab. A browser cannot see the phone itself, so the honest version is to watch the page visibility and roast when they come back after a few seconds away. A single React screen is enough. I will keep the roasts in their own file so they are easy to change. The plan is setup, timer and roast logic, styling, then a check in the preview",
    400,
    650,
    4300,
  ),
  {
    at: 4900,
    event: {
      kind: "plan",
      summary: "One screen with a 25 minute timer that roasts you when you leave the tab.",
      steps: [
        { id: "s1", title: "Set up the project" },
        { id: "s2", title: "Write the timer and the roasts" },
        { id: "s3", title: "Style the screen" },
        { id: "s4", title: "Run it and check the preview" },
        { id: "s5", title: "Publish the live link" },
      ],
    },
  },
  { at: 5000, event: { kind: "step", stepId: "s1", state: "active" } },
  { at: 5000, event: { kind: "status", verb: "Reading the starter" } },
  { at: 5200, event: { kind: "tool", callId: "t1", tool: "read", label: "Read package.json", detail: "package.json", state: "running" } },
  { at: 5500, event: { kind: "tool", callId: "t1", tool: "read", label: "Read package.json", detail: "package.json", state: "done", durationMs: 120 } },
  { at: 5600, event: { kind: "tool", callId: "t2", tool: "read", label: "Read vite.config.ts", detail: "vite.config.ts", state: "running" } },
  { at: 5800, event: { kind: "tool", callId: "t2", tool: "read", label: "Read vite.config.ts", detail: "vite.config.ts", state: "done", durationMs: 90 } },
  { at: 5900, event: { kind: "tool", callId: "t3", tool: "read", label: "Read index.html", detail: "index.html", state: "running" } },
  { at: 6100, event: { kind: "tool", callId: "t3", tool: "read", label: "Read index.html", detail: "index.html", state: "done", durationMs: 70 } },
  { at: 6200, event: { kind: "status", verb: "Installing packages" } },
  { at: 6300, event: { kind: "tool", callId: "t4", tool: "install", label: "Install packages", detail: "pnpm install", state: "running" } },
  { at: 6500, event: { kind: "log", stream: "stdout", text: "Progress: resolved 142, reused 0, downloaded 0" } },
  { at: 8200, event: { kind: "log", stream: "stdout", text: "Progress: resolved 142, reused 96, downloaded 46" } },
  { at: 10100, event: { kind: "log", stream: "stdout", text: "Done in 3.8s" } },
  {
    at: 10200,
    event: { kind: "tool", callId: "t4", tool: "install", label: "Install packages", detail: "pnpm install", state: "done", durationMs: 3900, output: "Packages: +142\nDone in 3.8s" },
  },
  { at: 10300, event: { kind: "step", stepId: "s1", state: "done" } },
  { at: 10300, event: { kind: "step", stepId: "s2", state: "active" } },
  { at: 10400, event: { kind: "status", verb: "Writing roasts.ts" } },
  { at: 10500, event: { kind: "tool", callId: "t5", tool: "write", label: "Create roasts.ts", detail: "src/roasts.ts", state: "running" } },
  { at: 11200, event: file("src/roasts.ts", ROASTS_TS) },
  { at: 11300, event: { kind: "tool", callId: "t5", tool: "write", label: "Create roasts.ts", detail: "src/roasts.ts", state: "done", durationMs: 800 } },
  { at: 11500, event: { kind: "status", verb: "Writing App.tsx" } },
  { at: 11600, event: { kind: "tool", callId: "t6", tool: "write", label: "Create App.tsx", detail: "src/App.tsx", state: "running" } },
  { at: 12300, event: file("src/App.tsx", APP_TSX_PARTS[0]) },
  { at: 13300, event: file("src/App.tsx", APP_TSX_PARTS[0] + APP_TSX_PARTS[1]) },
  { at: 14400, event: file("src/App.tsx", APP_TSX_PARTS.join("")) },
  { at: 14600, event: { kind: "tool", callId: "t6", tool: "write", label: "Create App.tsx", detail: "src/App.tsx", state: "done", durationMs: 3000 } },
  { at: 14800, event: { kind: "tool", callId: "t7", tool: "write", label: "Update package.json", detail: "package.json", state: "running" } },
  { at: 15200, event: patch("package.json", PACKAGE_PATCH) },
  { at: 15300, event: { kind: "tool", callId: "t7", tool: "write", label: "Update package.json", detail: "package.json", state: "done", durationMs: 480 } },
  { at: 15400, event: { kind: "step", stepId: "s2", state: "done" } },
  { at: 15400, event: { kind: "step", stepId: "s3", state: "active" } },
  { at: 15500, event: { kind: "status", verb: "Writing styles.css" } },
  { at: 15600, event: { kind: "tool", callId: "t8", tool: "write", label: "Create styles.css", detail: "src/styles.css", state: "running" } },
  { at: 16400, event: file("src/styles.css", STYLES_CSS) },
  { at: 16500, event: { kind: "tool", callId: "t8", tool: "write", label: "Create styles.css", detail: "src/styles.css", state: "done", durationMs: 900 } },
  { at: 16600, event: { kind: "step", stepId: "s3", state: "done" } },
  { at: 16600, event: { kind: "step", stepId: "s4", state: "active" } },
  { at: 16700, event: { kind: "status", verb: "Checking the types" } },
  { at: 16800, event: { kind: "tool", callId: "t9", tool: "bash", label: "Type check", detail: "pnpm build", state: "running" } },
  { at: 18400, event: { kind: "log", stream: "stderr", text: "src/App.tsx(9,19): error TS2345: Argument of type 'number' is not assignable to type 'null'." } },
  {
    at: 18500,
    event: {
      kind: "tool",
      callId: "t9",
      tool: "bash",
      label: "Type check",
      detail: "pnpm build",
      state: "failed",
      durationMs: 1700,
      error: "src/App.tsx(9,19): error TS2345: Argument of type 'number' is not assignable to type 'null'.\nCommand exited with code 2.",
    },
  },
  ...thinking(
    "r2",
    "The ref starts at zero and TypeScript inferred a narrower type from the initial value in strict mode. Giving the ref an explicit number type fixes it. I will make that one change and rerun the build",
    18600,
    700,
    1900,
  ),
  { at: 20700, event: { kind: "status", verb: "Fixing App.tsx" } },
  { at: 20800, event: { kind: "tool", callId: "t10", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", state: "running" } },
  { at: 21300, event: patch("src/App.tsx", FIX_PATCH) },
  { at: 21400, event: { kind: "tool", callId: "t10", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", state: "done", durationMs: 600 } },
  { at: 21500, event: { kind: "status", verb: "Checking the types" } },
  { at: 21600, event: { kind: "tool", callId: "t11", tool: "bash", label: "Type check", detail: "pnpm build", state: "running" } },
  { at: 23400, event: { kind: "tool", callId: "t11", tool: "bash", label: "Type check", detail: "pnpm build", state: "done", durationMs: 1800, output: "vite v7 building for production\ndist/index.html  0.4 kB\ndist/assets/index.js  143 kB" } },
  { at: 23500, event: { kind: "status", verb: "Starting the dev server" } },
  { at: 23600, event: { kind: "tool", callId: "t12", tool: "preview", label: "Start the preview", detail: "pnpm dev", state: "running" } },
  { at: 25400, event: { kind: "preview", url: SAMPLE_PREVIEW_URL } },
  { at: 25500, event: { kind: "tool", callId: "t12", tool: "preview", label: "Start the preview", detail: SAMPLE_PREVIEW_URL, state: "done", durationMs: 1900 } },
  { at: 25600, event: { kind: "status", verb: "Checking the preview" } },
  { at: 25700, event: { kind: "tool", callId: "t13", tool: "screenshot", label: "Take a screenshot", detail: "390 by 844", state: "running" } },
  { at: 27000, event: { kind: "screenshot", url: SAMPLE_PREVIEW_URL + "/shot-1.png", width: 390, height: 844 } },
  { at: 27100, event: { kind: "tool", callId: "t13", tool: "screenshot", label: "Take a screenshot", detail: "390 by 844", state: "done", durationMs: 1300 } },
  ...thinking(
    "r3",
    "The screen renders. One problem: the roast fires the moment the tab hides, which is before the member has actually been away. It should wait until they come back and only count absences longer than three seconds",
    27200,
    800,
    2400,
  ),
  { at: 29600, event: { kind: "status", verb: "Writing App.tsx" } },
  { at: 29700, event: { kind: "tool", callId: "t14", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", state: "running" } },
  { at: 30400, event: patch("src/App.tsx", ROAST_PATCH) },
  { at: 30500, event: { kind: "tool", callId: "t14", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", state: "done", durationMs: 800 } },
  { at: 30600, event: { kind: "preview", url: SAMPLE_PREVIEW_URL, reload: true } },
  { at: 30700, event: { kind: "step", stepId: "s4", state: "done" } },
  { at: 30700, event: { kind: "step", stepId: "s5", state: "active" } },
  { at: 30800, event: { kind: "status", verb: "Publishing" } },
  { at: 30900, event: { kind: "tool", callId: "t15", tool: "git", label: "Publish to the live link", detail: "roast-timer", state: "running" } },
  { at: 32800, event: { kind: "tool", callId: "t15", tool: "git", label: "Publish to the live link", detail: "roast-timer", state: "done", durationMs: 1900 } },
  { at: 32900, event: { kind: "step", stepId: "s5", state: "done" } },
  ...chunks(
    "m1",
    "The study timer is live. It counts down 25 minutes, and if you leave the tab for more than three seconds it roasts you when you come back. Edit src/roasts.ts to change what it says.",
    33000,
    260,
    { done: true },
  ),
  { at: 35500, event: { kind: "done", liveUrl: SAMPLE_PREVIEW_URL, summary: "A 25 minute study timer that roasts you when you leave the tab." } },
];

export const SAMPLE_RUN_DURATION_MS = SAMPLE_RUN[SAMPLE_RUN.length - 1].at;
