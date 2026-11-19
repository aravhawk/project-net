"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import { ArrowCounterClockwiseIcon, PauseIcon, PlayIcon } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { AgentComposer } from "@/components/agents/agent-composer";
import { RunSurface } from "@/components/agents/run-surface";
import { formatClock } from "@/lib/agents/format";
import { applyEvent, EMPTY_RUN_VIEW, type RunView } from "@/lib/agents/run-view";
import { SAMPLE_RUN, SAMPLE_RUN_DURATION_MS } from "@/lib/agents/sample-run";
import { cn } from "@/lib/utils";
import { previewDoc } from "@/components/agents/sample-preview-doc";

const BASE = Date.UTC(2026, 10, 18, 18, 0, 0);
const SPEEDS = [0.5, 1, 2, 4] as const;
const TICK_MS = 50;

type Clock = { t: number; index: number; view: RunView; run: number };

type Action = { type: "tick"; dt: number } | { type: "seek"; t: number } | { type: "restart" };

function advance(clock: Clock, t: number): Clock {
  let { index, view } = clock;
  while (index < SAMPLE_RUN.length && SAMPLE_RUN[index].at <= t) {
    view = applyEvent(view, SAMPLE_RUN[index].event, BASE + SAMPLE_RUN[index].at);
    index += 1;
  }
  return { ...clock, t, index, view };
}

function reduce(clock: Clock, action: Action): Clock {
  if (action.type === "tick") return advance(clock, Math.min(SAMPLE_RUN_DURATION_MS, clock.t + action.dt));
  if (action.type === "restart") return { t: 0, index: 0, view: EMPTY_RUN_VIEW, run: clock.run + 1 };
  return advance({ t: 0, index: 0, view: EMPTY_RUN_VIEW, run: clock.run + 1 }, action.t);
}

/**
 * The recorded sample run fed through the same reducer a live run uses, one event at a time, at an adjustable speed.
 * This is the whole run page in motion: plan, timeline, preview, files and the finish.
 */
export function ReplayPanel() {
  const [clock, dispatch] = useReducer(reduce, { t: 0, index: 0, view: EMPTY_RUN_VIEW, run: 0 });
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [draft, setDraft] = useState("");
  const finished = clock.t >= SAMPLE_RUN_DURATION_MS;
  const running = playing && !finished;

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => dispatch({ type: "tick", dt: TICK_MS * speed }), TICK_MS);
    return () => clearInterval(id);
  }, [running, speed]);

  const doc = useMemo(() => previewDoc(clock.view.preview.reloads > 0 ? 2 : 1), [clock.view.preview.reloads]);

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button
          type="button"
          variant="signal"
          size="sm"
          onClick={() => {
            if (finished) dispatch({ type: "restart" });
            setPlaying((p) => (finished ? true : !p));
          }}
        >
          {running ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
          {running ? "Pause" : finished ? "Play again" : clock.t > 0 ? "Resume" : "Play"}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            dispatch({ type: "restart" });
            setPlaying(false);
          }}
        >
          <ArrowCounterClockwiseIcon />
          Restart
        </Button>
        <div role="group" aria-label="Replay speed" className="flex items-center gap-1">
          {SPEEDS.map((s) => (
            <Button key={s} type="button" variant="ghost" size="xs" aria-pressed={speed === s} onClick={() => setSpeed(s)} className={cn("font-mono", speed === s && "bg-paper-2 text-ink")}>
              {s}x
            </Button>
          ))}
        </div>
        <label className="flex min-w-48 flex-1 items-center gap-3 text-[13px] text-ink-2">
          <span className="sr-only">Position in the run</span>
          <input
            type="range"
            min={0}
            max={SAMPLE_RUN_DURATION_MS}
            step={100}
            value={clock.t}
            onChange={(e) => dispatch({ type: "seek", t: Number(e.target.value) })}
            className="h-1 flex-1 accent-(--signal)"
          />
          <span className="type-meta whitespace-nowrap">
            {formatClock(clock.t)} / {formatClock(SAMPLE_RUN_DURATION_MS)}
          </span>
        </label>
      </div>
      <RunSurface
        key={clock.run}
        view={clock.view}
        now={BASE + clock.t}
        previewSrcDoc={doc}
        replayKey={clock.run}
        className="h-[46rem] max-lg:h-[40rem]"
        composer={
          <AgentComposer
            value={draft}
            onValueChange={setDraft}
            onSubmit={() => setDraft("")}
            onStop={() => setPlaying(false)}
            running={clock.view.status === "running"}
            placeholder="Ask for a change"
            submitLabel="Send"
          />
        }
      />
    </div>
  );
}
