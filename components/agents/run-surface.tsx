"use client";

import { useState } from "react";
import { CaretRightIcon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { formatClock } from "@/lib/agents/format";
import { elapsedMs, statusText, type RunView } from "@/lib/agents/run-view";
import { AutoScrollArea } from "./auto-scroll";
import { CompletionMoment } from "./completion-moment";
import { DiffView } from "./diff-view";
import { FileTreePanel } from "./file-tree-panel";
import { PlanChecklist, RunProgressBar } from "./plan-checklist";
import { PreviewFrame } from "./preview-frame";
import { RunStatusGlyph, type RunStatusKind } from "./run-status-glyph";
import { RunTimeline } from "./run-timeline";

const ALL_TABS = [
  { id: "chat", label: "Activity" },
  { id: "preview", label: "Preview" },
  { id: "files", label: "Files" },
] as const;
type Tab = (typeof ALL_TABS)[number]["id"];

function glyphStatus(view: RunView): RunStatusKind {
  if (view.status === "done") return "done";
  if (view.status === "error") return "failed";
  if (view.status === "needs_input") return "needs_input";
  return view.status === "idle" ? "queued" : "running";
}

/** What the run is up to, in a line: the plan step in progress, else the status. */
function headline(view: RunView): string {
  const step = view.status === "running" ? view.plan?.steps.findIndex((s) => s.state === "active") : -1;
  if (view.plan && step !== undefined && step >= 0) return `Step ${step + 1} of ${view.plan.steps.length}: ${view.plan.steps[step].title}`;
  return statusText(view);
}

function BuildLog({ lines }: { lines: RunView["logs"] }) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label="Build log">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-haptic="selection"
        className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-ink-2 transition-colors hover:bg-paper-2 max-sm:min-h-10"
      >
        <CaretRightIcon weight="bold" aria-hidden className={cn("size-3 text-ink-3 transition-transform", open && "rotate-90")} />
        Build log
        <span className="type-meta">{lines.length} lines</span>
      </button>
      {open ? (
        <div data-no-pull-refresh tabIndex={0} role="region" aria-label="Build output" className="pn-enter mt-1 max-h-40 overflow-auto rounded-md bg-paper-2 px-3 py-2 font-mono text-xs leading-5">
          {lines.length ? (
            lines.map((line, i) => (
              <div key={i} className={cn("whitespace-pre-wrap", line.stream === "stderr" ? "text-danger" : "text-ink-2")}>
                {line.text}
              </div>
            ))
          ) : (
            <span className="text-ink-3">Nothing printed yet.</span>
          )}
        </div>
      ) : null}
    </section>
  );
}

/**
 * The whole run page assembled from the pieces: a status bar with the progress hairline, the plan and the activity
 * timeline on the left, the preview, the file tree and the build log on the right, and a slot for the composer. From
 * `lg` up the two columns sit side by side; below that a three tab switch shows one at a time. Takes a `RunView` and
 * nothing else, so it renders a stored run and a live one the same way. `now` is the caller's clock.
 */
export function RunSurface({
  view,
  now,
  previewSrcDoc,
  replayKey = 0,
  composer,
  className,
  hasPreview = true,
}: {
  view: RunView;
  now: number;
  /** False for a run that serves nothing (Launch Kit), which drops the preview frame and its tab. */
  hasPreview?: boolean;
  previewSrcDoc?: string;
  replayKey?: number;
  composer?: React.ReactNode;
  className?: string;
}) {
  const [tab, setTab] = useState<Tab>("chat");
  const TABS = hasPreview ? ALL_TABS : ALL_TABS.filter((t) => t.id !== "preview");
  const [selected, setSelected] = useState<string | undefined>();
  const [planToggled, setPlanToggled] = useState<boolean | null>(null);
  const planOpen = planToggled ?? view.status !== "done";
  const file = view.files.find((f) => f.path === selected);
  const hide = (id: Tab) => (tab === id ? undefined : "max-lg:hidden");

  return (
    <div className={cn("flex min-h-0 flex-col overflow-hidden rounded-md border border-rule bg-paper", className)}>
      <div className="grid gap-2 border-b border-rule">
        <RunProgressBar value={view.plan?.progress ?? 0} />
        <div className="flex items-center gap-3 px-3 pb-2">
          <RunStatusGlyph status={glyphStatus(view)} />
          <p role="status" className={cn("min-w-0 flex-1 truncate text-sm", view.status === "error" ? "text-danger" : "text-ink")}>
            {headline(view)}
          </p>
          <span className="type-meta">{formatClock(elapsedMs(view, now))}</span>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Run sections"
        className={cn("grid border-b border-rule lg:hidden", hasPreview ? "grid-cols-3" : "grid-cols-2")}
        onKeyDown={(e) => {
          const at = TABS.findIndex((t) => t.id === tab);
          const next = { ArrowRight: (at + 1) % TABS.length, ArrowLeft: (at - 1 + TABS.length) % TABS.length, Home: 0, End: TABS.length - 1 }[e.key];
          if (next === undefined) return;
          e.preventDefault();
          setTab(TABS[next].id);
          document.getElementById(`run-tab-${TABS[next].id}`)?.focus();
        }}
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`run-tab-${t.id}`}
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            aria-controls={`run-panel-${t.id}`}
            onClick={() => setTab(t.id)}
            data-haptic="selection"
            className={cn("h-10 text-[13px] transition-colors", tab === t.id ? "border-b-2 border-signal text-ink" : "text-ink-3 hover:text-ink")}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] lg:divide-x lg:divide-rule">
        <div id="run-panel-chat" role="tabpanel" aria-labelledby="run-tab-chat" className={cn("flex min-h-0 flex-col", hide("chat"))}>
          {view.plan ? (
            <div className="border-b border-rule px-3 py-2">
              <button
                type="button"
                aria-expanded={planOpen}
                onClick={() => setPlanToggled(!planOpen)}
                data-haptic="selection"
                className="flex min-h-8 w-full items-center gap-2 rounded-md px-1 text-left text-[13px] text-ink-2 transition-colors hover:bg-paper-2 max-sm:min-h-10"
              >
                <CaretRightIcon weight="bold" aria-hidden className={cn("size-3 text-ink-3 transition-transform", planOpen && "rotate-90")} />
                <span>Plan</span>
                <span className="type-meta">
                  {view.plan.doneCount} of {view.plan.steps.length}
                </span>
              </button>
              {planOpen ? <PlanChecklist plan={view.plan} compact className="pn-enter px-1 pb-1" /> : null}
            </div>
          ) : null}
          <AutoScrollArea wrapperClassName="flex-1" className="h-full px-1 py-2" label="Run activity">
            <RunTimeline view={view} now={now} />
          </AutoScrollArea>
          {composer ? <div className="border-t border-rule p-3">{composer}</div> : null}
        </div>

        <div className={cn("flex min-h-0 flex-col gap-4 overflow-y-auto p-3", tab === "chat" && "max-lg:hidden")}>
          {hasPreview ? (
            <CompletionMoment done={view.status === "done"} replayKey={replayKey} className={cn(hide("preview"), "shrink-0")}>
              <div id="run-panel-preview" role="tabpanel" aria-labelledby="run-tab-preview">
                <PreviewFrame
                  url={view.preview.url}
                  srcDoc={view.preview.url ? previewSrcDoc : undefined}
                  state={view.preview.url ? "live" : "booting"}
                  deployed={view.status === "done"}
                  reloadKey={view.preview.reloads}
                  stageClassName="h-72"
                />
              </div>
            </CompletionMoment>
          ) : null}
          <div id="run-panel-files" role="tabpanel" aria-labelledby="run-tab-files" className={cn("grid grid-cols-1 gap-3", hide("files"))}>
            <FileTreePanel files={view.files} selectedPath={selected} onSelect={(p) => setSelected((s) => (s === p ? undefined : p))} />
            {file ? <DiffView path={file.path} status={file.status} additions={file.additions} deletions={file.deletions} patch={file.patch} content={file.content} /> : null}
            <BuildLog lines={view.logs} />
          </div>
        </div>
      </div>
    </div>
  );
}
