"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { AgentComposer, type ComposerAttachment } from "@/components/agents/agent-composer";
import { AutoScrollArea } from "@/components/agents/auto-scroll";
import { CompletionMoment } from "@/components/agents/completion-moment";
import { DiffView } from "@/components/agents/diff-view";
import { FileTreePanel } from "@/components/agents/file-tree-panel";
import { PlanChecklist } from "@/components/agents/plan-checklist";
import { PreviewFrame, type PreviewDevice } from "@/components/agents/preview-frame";
import { ReasoningBlock } from "@/components/agents/reasoning-block";
import { RunRow } from "@/components/agents/run-row";
import { RunStatusGlyph, RUN_STATUS_LABEL, type RunStatusKind } from "@/components/agents/run-status-glyph";
import { StreamedText } from "@/components/agents/streamed-text";
import { ThinkingShimmer } from "@/components/agents/thinking-shimmer";
import { ReadGroupRow, ToolCallRow } from "@/components/agents/tool-call-row";
import { UsageMeter } from "@/components/agents/usage-meter";
import { TOOL_KINDS, type ToolKind } from "@/lib/agents/events";
import { formatPercentRange } from "@/lib/agents/format";
import { SAMPLE_APP_SOURCE } from "@/lib/agents/sample-run";
import type { PlanView, ReadGroupItem, ToolItem } from "@/lib/agents/run-view";
import { previewDoc } from "@/components/agents/sample-preview-doc";
import { ReplayPanel } from "./replay";

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`lab-${id}`} className="grid scroll-mt-16 grid-cols-1 gap-4 border-t border-rule px-4 pt-6 sm:px-6 md:scroll-mt-4">
      <div className="grid gap-1">
        <h2 id={`lab-${id}`} className="text-base font-medium text-ink">
          {title}
        </h2>
        {note ? <p className="max-w-[44rem] text-[13px] leading-snug text-ink-3">{note}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Specimen({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <figure className={className ?? "grid min-w-0 grid-cols-1 content-start gap-2"}>
      <figcaption className="type-meta">{label}</figcaption>
      {children}
    </figure>
  );
}

const tool = (over: Partial<ToolItem> & Pick<ToolItem, "id" | "tool" | "label">): ToolItem => ({ type: "tool", state: "done", ...over });

const KIND_SAMPLES: Record<ToolKind, ToolItem> = {
  bash: tool({ id: "k-bash", tool: "bash", label: "Run the tests", detail: "pnpm test", durationMs: 4200 }),
  read: tool({ id: "k-read", tool: "read", label: "Read package.json", detail: "package.json", durationMs: 90 }),
  write: tool({ id: "k-write", tool: "write", label: "Create App.tsx", detail: "src/App.tsx", durationMs: 800 }),
  edit: tool({ id: "k-edit", tool: "edit", label: "Edit styles.css", detail: "src/styles.css", durationMs: 600 }),
  search: tool({ id: "k-search", tool: "search", label: "Search the project", detail: "visibilitychange", durationMs: 210 }),
  install: tool({ id: "k-install", tool: "install", label: "Install packages", detail: "pnpm install", durationMs: 3900 }),
  preview: tool({ id: "k-preview", tool: "preview", label: "Start the preview", detail: "localhost:5173", durationMs: 1900 }),
  screenshot: tool({ id: "k-shot", tool: "screenshot", label: "Take a screenshot", detail: "390 by 844", durationMs: 1300 }),
  git: tool({ id: "k-git", tool: "git", label: "Publish to the live link", detail: "roast-timer", durationMs: 1900 }),
};

const READS = (states: ToolItem["state"][]): ReadGroupItem => ({
  type: "reads",
  id: "g",
  calls: states.map((state, i) =>
    tool({ id: `r${i}`, tool: "read", label: "Read file", detail: ["package.json", "vite.config.ts", "index.html", "src/main.tsx", "src/App.tsx", "src/styles.css"][i], state, durationMs: state === "running" ? undefined : 60 + i * 15 }),
  ),
});

const PLAN = (states: PlanView["steps"][number]["state"][], summary?: string): PlanView => {
  const titles = ["Set up the project", "Write the timer and the roasts", "Style the screen", "Run it and check the preview", "Publish the live link"];
  const steps = titles.map((title, i) => ({ id: `s${i}`, title, state: states[i] ?? "pending" }));
  const doneCount = steps.filter((s) => s.state === "done").length;
  return { summary, steps, doneCount, progress: doneCount / steps.length };
};

const LONG_REASONING =
  "The member wants a timer that notices when they leave the page. A browser cannot see the phone, so the honest version watches page visibility and counts the time away. " +
  "I will keep the roast lines in their own file so they are easy to change. The timer itself is a single state value that ticks once a second while running. " +
  "One edge case: the tab also hides when the member switches windows on purpose, so a short absence should not count. Three seconds feels right. " +
  "After that the plan is setup, logic, styling, and a check in the preview. I will start by reading the starter files so I do not overwrite anything the template already set up. " +
  "If the type check fails I will fix the smallest thing first and run it again.";

const LONG_PATCH = `--- a/src/App.tsx
+++ b/src/App.tsx
@@ -8,7 +8,7 @@
   const [running, setRunning] = useState(false);
   const [roast, setRoast] = useState<string | null>(null);
-  const strikes = useRef(0);
+  const strikes = useRef<number>(0);

   useEffect(() => {
     if (!running) return;
`;

const BIG_FILE = Array.from({ length: 14 }, (_, i) => `export function step${i + 1}(input: number): number {\n  const next = input * ${i + 2} + ${i};\n  return next % 97;\n}\n`).join("\n");

const DEVICES: PreviewDevice[] = ["phone", "tablet", "desktop"];

function LiveReasoning() {
  const [run, setRun] = useState(0);
  const [text, setText] = useState("");
  const [done, setDone] = useState(false);
  const [ms, setMs] = useState<number | undefined>();

  useEffect(() => {
    const startedAt = Date.now();
    const words = LONG_REASONING.split(" ");
    let i = 0;
    const id = setInterval(() => {
      i += 3;
      setText(words.slice(0, i).join(" "));
      if (i >= words.length) {
        clearInterval(id);
        setMs(Date.now() - startedAt);
        setDone(true);
      }
    }, 180);
    return () => clearInterval(id);
  }, [run]);

  return (
    <div className="grid gap-2">
      <ReasoningBlock key={run} text={text} done={done} ms={ms} defaultOpen />
      <div>
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => {
            setText("");
            setDone(false);
            setMs(undefined);
            setRun((r) => r + 1);
          }}
        >
          Restart
        </Button>
      </div>
    </div>
  );
}

function StreamingDiff() {
  const [run, setRun] = useState(0);
  const [length, setLength] = useState(0);
  const total = SAMPLE_APP_SOURCE.length;

  useEffect(() => {
    let n = 0;
    const id = setInterval(() => {
      n = Math.min(total, n + 24);
      setLength(n);
      if (n >= total) clearInterval(id);
    }, 60);
    return () => clearInterval(id);
  }, [run, total]);

  const content = SAMPLE_APP_SOURCE.slice(0, length);
  return (
    <div className="grid gap-2">
      <DiffView path="src/App.tsx" status="new" additions={content ? content.split("\n").length : 0} deletions={0} content={content} streaming={length < total} />
      <div>
        <Button type="button" size="xs" variant="outline" onClick={() => setRun((r) => r + 1)}>
          Restart
        </Button>
      </div>
    </div>
  );
}

function ComposerSpecimens() {
  const [empty, setEmpty] = useState("");
  const [filled, setFilled] = useState("A study timer that roasts me when I check my phone");
  const [running, setRunning] = useState("Make the timer red");
  const [withFile, setWithFile] = useState("Match the colors in this screenshot");
  const [suggest, setSuggest] = useState("");
  const [files, setFiles] = useState<ComposerAttachment[]>([{ id: "a", name: "home-screen.png" }]);
  const noop = () => {};
  const estimate = `This build usually uses ${formatPercentRange(3, 6)} of your month.`;
  const offPeak = "Off-peak until 7:00 PM. Builds use about half as much.";
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Specimen label="Empty">
        <AgentComposer value={empty} onValueChange={setEmpty} onSubmit={noop} onAttach={noop} />
      </Specimen>
      <Specimen label="Filled, with the estimate and off-peak note">
        <AgentComposer value={filled} onValueChange={setFilled} onSubmit={noop} onAttach={noop} estimate={estimate} offPeak={offPeak} />
      </Specimen>
      <Specimen label="Running, with stop">
        <AgentComposer value={running} onValueChange={setRunning} onSubmit={noop} onStop={noop} running onAttach={noop} />
      </Specimen>
      <Specimen label="With an attachment">
        <AgentComposer
          value={withFile}
          onValueChange={setWithFile}
          onSubmit={noop}
          attachments={files}
          onAttach={(added) => setFiles((f) => [...f, ...added.map((file, i) => ({ id: `${Date.now()}-${i}`, name: file.name, previewUrl: URL.createObjectURL(file) }))])}
          onRemoveAttachment={(id) => setFiles((f) => f.filter((x) => x.id !== id))}
        />
      </Specimen>
      <Specimen label="With suggestions">
        <AgentComposer
          value={suggest}
          onValueChange={setSuggest}
          onSubmit={noop}
          onAttach={noop}
          suggestions={["A habit tracker for my robotics team", "A flashcard app for AP Biology", "A tip calculator that splits by item", "A bracket for our lunch debates"]}
        />
      </Specimen>
      <Specimen label="Disabled">
        <AgentComposer value="" onValueChange={noop} onSubmit={noop} onAttach={noop} disabled placeholder="Waiting for the run to start" />
      </Specimen>
    </div>
  );
}

function UsageSpecimens() {
  const [left, setLeft] = useState(48);
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Specimen label="Full">
        <UsageMeter percentLeft={100} resetsAt="2026-12-01T00:00:00Z" />
      </Specimen>
      <Specimen label="Mid month">
        <UsageMeter percentLeft={62} resetsAt="2026-12-01T00:00:00Z" />
      </Specimen>
      <Specimen label="Under 10% left">
        <UsageMeter percentLeft={6.4} resetsAt="2026-12-01T00:00:00Z" />
      </Specimen>
      <Specimen label="Changing live">
        <div className="grid gap-2">
          <UsageMeter percentLeft={left} resetsAt="2026-12-01T00:00:00Z" />
          <div className="flex gap-2">
            <Button type="button" size="xs" variant="outline" onClick={() => setLeft((v) => Math.max(0, +(v - 14.5).toFixed(1)))}>
              Use a build
            </Button>
            <Button type="button" size="xs" variant="ghost" onClick={() => setLeft(100)}>
              Reset
            </Button>
          </div>
        </div>
      </Specimen>
    </div>
  );
}

function PreviewSpecimens() {
  const [key, setKey] = useState(0);
  const [version, setVersion] = useState<1 | 2>(1);
  const doc = previewDoc(2);
  return (
    <div className="grid gap-8">
      <div className="grid gap-8 xl:grid-cols-2">
        <Specimen label="Booting: skeleton">
          <PreviewFrame url={null} state="booting" stageClassName="h-72" />
        </Specimen>
        <Specimen label="Live and deployed">
          <PreviewFrame url="https://roast-timer.pnapps.example" srcDoc={doc} state="live" deployed stageClassName="h-72" />
        </Specimen>
        <Specimen label="Reloading after an edit: the new page crossfades in">
          <div className="grid gap-2">
            <PreviewFrame url="https://roast-timer.pnapps.example" srcDoc={previewDoc(version)} state="reloading" reloadKey={key} stageClassName="h-72" />
            <div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => {
                  setVersion((v) => (v === 1 ? 2 : 1));
                  setKey((k) => k + 1);
                }}
              >
                Reload with an edit
              </Button>
            </div>
          </div>
        </Specimen>
        <Specimen label="Error">
          <PreviewFrame url="https://roast-timer.pnapps.example" state="error" stageClassName="h-72" />
        </Specimen>
      </div>
      <div className="grid gap-8 xl:grid-cols-3">
        {DEVICES.map((d) => (
          <Specimen key={d} label={`Width: ${d}`}>
            <PreviewFrame url="https://roast-timer.pnapps.example" srcDoc={doc} state="live" device={d} stageClassName="h-72" />
          </Specimen>
        ))}
      </div>
    </div>
  );
}

function CompletionSpecimen() {
  const [replay, setReplay] = useState(0);
  return (
    <div className="grid max-w-[40rem] grid-cols-1 gap-3">
      <CompletionMoment done replayKey={replay}>
        <PreviewFrame url="https://roast-timer.pnapps.example" srcDoc={previewDoc(2)} state="live" deployed stageClassName="h-56" />
      </CompletionMoment>
      <div>
        <Button type="button" variant="outline" size="sm" onClick={() => setReplay((r) => r + 1)}>
          Replay the moment
        </Button>
      </div>
    </div>
  );
}

function FileTreeSpecimen() {
  const [selected, setSelected] = useState<string | undefined>("src/App.tsx");
  const files = [
    { path: "package.json", status: "changed" as const, additions: 1, deletions: 1 },
    { path: "src/App.tsx", status: "new" as const, additions: 42, deletions: 3 },
    { path: "src/roasts.ts", status: "new" as const, additions: 12, deletions: 0 },
    { path: "src/styles.css", status: "changed" as const, additions: 8, deletions: 2 },
    { path: "src/ui/timer.tsx", status: "new" as const, additions: 30, deletions: 0 },
  ];
  return (
    <div className="grid gap-8 sm:grid-cols-2">
      <Specimen label="With files">
        <FileTreePanel files={files} selectedPath={selected} onSelect={setSelected} className="rounded-md border border-rule p-2" />
      </Specimen>
      <Specimen label="Empty">
        <FileTreePanel files={[]} className="rounded-md border border-rule p-2" />
      </Specimen>
    </div>
  );
}

const LINES = [
  "Reading the starter files to see what the template already sets up.",
  "The timer needs one piece of state for the seconds left and one for whether it is running.",
  "I will watch the page visibility so the roast only fires after a real absence.",
  "Writing the roast lines into their own file so they are easy to change later.",
  "Wiring the start button to the timer and checking that pausing keeps the time.",
  "Styling the screen with one accent color and a large clock.",
];

function JumpSpecimen() {
  const [lines, setLines] = useState<string[]>(LINES);
  const [auto, setAuto] = useState(false);

  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => setLines((l) => [...l, LINES[l.length % LINES.length]]), 900);
    return () => clearInterval(id);
  }, [auto]);

  return (
    <div className="grid max-w-[40rem] grid-cols-1 gap-3">
      <AutoScrollArea className="h-56 rounded-md border border-rule px-3 py-2" label="Streaming lines">
        <div className="grid gap-2">
          {lines.map((line, i) => (
            <p key={i} className="pn-enter text-[14px] leading-snug text-ink-2">
              {line}
            </p>
          ))}
        </div>
      </AutoScrollArea>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setAuto((a) => !a)} aria-pressed={auto}>
          {auto ? "Stop adding lines" : "Add a line every second"}
        </Button>
        <span className="type-meta">Scroll up while it runs to see the button.</span>
      </div>
    </div>
  );
}

function StreamedSpecimen() {
  const [run, setRun] = useState(0);
  const [text, setText] = useState("");
  const full = "The study timer is live. It counts down 25 minutes, and if you leave the tab for more than three seconds it roasts you when you come back.";

  useEffect(() => {
    const words = full.split(" ");
    let i = 0;
    const id = setInterval(() => {
      i += 2;
      setText(words.slice(0, i).join(" "));
      if (i >= words.length) clearInterval(id);
    }, 200);
    return () => clearInterval(id);
  }, [run]);

  return (
    <div className="grid max-w-[40rem] grid-cols-1 gap-3">
      <div className="min-h-24 rounded-md border border-rule px-3 py-2">
        <StreamedText key={run} text={text} streaming={text.length < full.length} />
      </div>
      <div>
        <Button type="button" variant="outline" size="xs" onClick={() => setRun((r) => r + 1)}>
          Stream again
        </Button>
      </div>
    </div>
  );
}

const RUN_STATUSES = Object.keys(RUN_STATUS_LABEL) as RunStatusKind[];

export function Lab() {
  return (
    <div className="grid grid-cols-1 gap-12 pb-8">
      <Section id="shimmer" title="Thinking shimmer" note="The status verb. A band of ink sweeps across ink-3 text over 1.6 seconds, with three dots in signal. Under reduced motion the label is static.">
        <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          <Specimen label="Active">
            <ThinkingShimmer>Writing App.tsx</ThinkingShimmer>
          </Specimen>
          <Specimen label="Active, no dots">
            <ThinkingShimmer dots={false}>Installing packages</ThinkingShimmer>
          </Specimen>
          <Specimen label="Static">
            <ThinkingShimmer active={false}>Checking the preview</ThinkingShimmer>
          </Specimen>
          <Specimen label="Large, as a heading">
            <ThinkingShimmer className="text-xl">Planning</ThinkingShimmer>
          </Specimen>
        </div>
      </Section>

      <Section id="reasoning" title="Reasoning block" note="Folded by default. Elapsed time ticks while thinking. Open, it shows at most six lines and fades where the text runs out.">
        <div className="grid gap-6 lg:grid-cols-2">
          <Specimen label="Thinking, folded">
            <ReasoningBlock text="Working out the plan." done={false} />
          </Specimen>
          <Specimen label="Thinking, streaming and open">
            <LiveReasoning />
          </Specimen>
          <Specimen label="Done, folded">
            <ReasoningBlock text={LONG_REASONING} done ms={12_400} />
          </Specimen>
          <Specimen label="Done, open (six lines, fade)">
            <ReasoningBlock text={LONG_REASONING} done ms={12_400} defaultOpen />
          </Specimen>
        </div>
      </Section>

      <Section id="tools" title="Tool rows" note="One icon per tool kind, a one-line label, mono detail and the time at the right. Open a row for its error, output or diff.">
        <div className="grid gap-8 lg:grid-cols-2">
          <Specimen label="Running">
            <ToolCallRow tool={tool({ id: "t1", tool: "bash", label: "Type check", detail: "pnpm build", state: "running" })} />
          </Specimen>
          <Specimen label="Done, with output">
            <ToolCallRow tool={tool({ id: "t2", tool: "bash", label: "Type check", detail: "pnpm build", durationMs: 1800, output: "vite v7 building for production\ndist/index.html  0.4 kB\ndist/assets/index.js  143 kB" })} />
          </Specimen>
          <Specimen label="Failed, open">
            <ToolCallRow
              defaultOpen
              tool={tool({ id: "t3", tool: "bash", label: "Type check", detail: "pnpm build", state: "failed", durationMs: 1700, error: "src/App.tsx(9,19): error TS2345: Argument of type 'number' is not assignable to type 'null'.\nCommand exited with code 2." })}
            />
          </Specimen>
          <Specimen label="Edit with its diff, open">
            <ToolCallRow
              defaultOpen
              tool={tool({ id: "t4", tool: "edit", label: "Edit App.tsx", detail: "src/App.tsx", durationMs: 600, file: { path: "src/App.tsx", status: "changed", additions: 1, deletions: 1, patch: LONG_PATCH } })}
            />
          </Specimen>
          <Specimen label="Reads grouped, done">
            <ReadGroupRow group={READS(["done", "done", "done", "done", "done", "done"])} />
          </Specimen>
          <Specimen label="Reads grouped, still running, open">
            <ReadGroupRow defaultOpen group={READS(["done", "done", "running"])} />
          </Specimen>
        </div>
        <Specimen label="Every tool kind" className="grid min-w-0 max-w-[44rem] grid-cols-1 content-start gap-1">
          {TOOL_KINDS.map((kind) => (
            <ToolCallRow key={kind} tool={KIND_SAMPLES[kind]} />
          ))}
        </Specimen>
      </Section>

      <Section id="plan" title="Plan checklist" note="Numbered steps. The active step shimmers, finished steps tick with a spring check, and a hairline bar on top shows progress.">
        <div className="grid gap-8 sm:grid-cols-2 xl:grid-cols-4">
          <Specimen label="All pending">
            <PlanChecklist plan={PLAN([], "One screen with a 25 minute timer.")} />
          </Specimen>
          <Specimen label="Mid run">
            <PlanChecklist plan={PLAN(["done", "done", "active"])} />
          </Specimen>
          <Specimen label="Finished">
            <PlanChecklist plan={PLAN(["done", "done", "done", "done", "done"])} />
          </Specimen>
          <Specimen label="A step failed">
            <PlanChecklist plan={PLAN(["done", "done", "done", "failed"])} />
          </Specimen>
        </div>
      </Section>

      <Section id="diff" title="Diff view" note="Syntax color comes from shiki, loaded on first use. Added lines sit on a signal wash and removed lines on a danger wash.">
        <div className="grid gap-8 xl:grid-cols-2">
          <Specimen label="New file">
            <DiffView path="src/roasts.ts" status="new" additions={12} deletions={0} content={"export const ROASTS = [\n  \"Your phone has no notes. You do.\",\n  \"That notification will still be there at the break.\",\n];\n\nexport function pickRoast(count: number): string {\n  return ROASTS[count % ROASTS.length];\n}\n"} />
          </Specimen>
          <Specimen label="Edit">
            <DiffView path="src/App.tsx" status="changed" additions={1} deletions={1} patch={LONG_PATCH} />
          </Specimen>
          <Specimen label="Streaming">
            <StreamingDiff />
          </Specimen>
          <Specimen label="Large: first lines, then a button">
            <DiffView path="src/steps.ts" status="new" additions={BIG_FILE.split("\n").length} deletions={0} content={BIG_FILE} />
          </Specimen>
        </div>
      </Section>

      <Section id="preview" title="Preview frame" note="Browser chrome with reload, the live address with a copy button, open in a new tab, and phone, tablet and desktop widths.">
        <PreviewSpecimens />
      </Section>

      <Section id="composer" title="Composer" note="Command or Control plus Enter sends. Press the attach button or paste an image to add a screenshot.">
        <ComposerSpecimens />
      </Section>

      <Section id="usage" title="Usage meter" note="Usage left as a share of the member's own month. Under 10% it turns danger.">
        <UsageSpecimens />
      </Section>

      <Section id="glyphs" title="Run status glyphs" note="Each state differs in shape as well as color.">
        <div className="flex flex-wrap gap-x-8 gap-y-4">
          {RUN_STATUSES.map((status) => (
            <span key={status} className="flex items-center gap-2 text-[13px] text-ink-2">
              <RunStatusGlyph status={status} />
              {RUN_STATUS_LABEL[status]}
            </span>
          ))}
        </div>
      </Section>

      <Section id="rows" title="Run list rows" note="A status glyph, the title, a thumbnail when the run has a screenshot, the share of the month it used and its age.">
        <div className="max-w-[44rem] divide-y divide-rule rounded-md border border-rule">
          <RunRow title="A study timer that roasts you when you check your phone" status="running" timeLabel="now" />
          <RunRow title="Habit tracker for the robotics team" status="done" usagePct={4.6} timeLabel="2h" thumbnailUrl={THUMB} />
          <RunRow title="Flashcards for AP Biology" status="needs_input" timeLabel="5h" />
          <RunRow title="Lunch bracket" status="failed" usagePct={1.2} timeLabel="1d" />
          <RunRow title="Tip calculator that splits by item" status="queued" timeLabel="1d" />
          <RunRow title="Pomodoro with a sound pack" status="cancelled" usagePct={0.4} timeLabel="3d" />
        </div>
      </Section>

      <Section id="completion" title="Completion moment" note="The frame settles from 0.98 to 1, one signal ring leaves its edge, and the success haptic plays. Nothing else.">
        <CompletionSpecimen />
      </Section>

      <Section id="files" title="File tree" note="A solid dot marks a new file and a hollow one a changed file.">
        <FileTreeSpecimen />
      </Section>

      <Section id="streaming" title="Streamed text" note="Each new piece fades in over 120 milliseconds. Opacity only, so the text does not jump.">
        <StreamedSpecimen />
      </Section>

      <Section id="jump" title="Jump to latest" note="The list follows new lines. Scroll up and it lets go, and a button brings you back.">
        <JumpSpecimen />
      </Section>

      <Section id="replay" title="Replay of a Ship It run" note="A recorded run (a study timer that roasts you when you check your phone) fed through the run view one event at a time. This is the run page assembled from the pieces above.">
        <ReplayPanel />
      </Section>
    </div>
  );
}

const THUMB =
  "data:image/svg+xml;utf8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="88" height="64" viewBox="0 0 88 64"><rect width="88" height="64" fill="#f1efe7"/><rect x="26" y="14" width="36" height="10" rx="3" fill="#1b1f2a"/><rect x="31" y="34" width="26" height="8" rx="3" fill="#2848c7"/></svg>',
  );
