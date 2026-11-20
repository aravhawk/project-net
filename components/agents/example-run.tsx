"use client";

import { useEffect, useMemo, useReducer } from "react";
import { applyEvent, EMPTY_RUN_VIEW, type RunView } from "@/lib/agents/run-view";
import { SAMPLE_RUN, SAMPLE_RUN_DURATION_MS } from "@/lib/agents/sample-run";
import { RunSurface } from "./run-surface";
import { previewDoc } from "./sample-preview-doc";

const BASE = Date.UTC(2026, 10, 18, 18, 0, 0);
const TICK_MS = 100;
const SPEED = 4;
const HOLD_MS = 6000;

type Clock = { t: number; index: number; view: RunView; run: number };

function step(clock: Clock, action: "tick" | "finish"): Clock {
  if (action === "tick" && clock.t >= SAMPLE_RUN_DURATION_MS + HOLD_MS) return { t: 0, index: 0, view: EMPTY_RUN_VIEW, run: clock.run + 1 };
  const t = action === "finish" ? SAMPLE_RUN_DURATION_MS : clock.t + TICK_MS * SPEED;
  let { index, view } = clock;
  while (index < SAMPLE_RUN.length && SAMPLE_RUN[index].at <= t) {
    view = applyEvent(view, SAMPLE_RUN[index].event, BASE + SAMPLE_RUN[index].at);
    index += 1;
  }
  return { ...clock, t, index, view };
}

/** A recorded build playing through the same components a real run uses, for a member who has not built anything yet. */
export function ExampleRun() {
  const [clock, tick] = useReducer(step, { t: 0, index: 0, view: EMPTY_RUN_VIEW, run: 0 });
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return tick("finish");
    const id = setInterval(() => tick("tick"), TICK_MS);
    return () => clearInterval(id);
  }, []);
  const doc = useMemo(() => previewDoc(clock.view.preview.reloads > 0 ? 2 : 1), [clock.view.preview.reloads]);
  return (
    <div aria-label="An example build, recorded" role="group" className="pointer-events-none select-none" inert>
      <RunSurface key={clock.run} view={clock.view} now={BASE + clock.t} previewSrcDoc={doc} replayKey={clock.run} className="h-[34rem] max-lg:h-[30rem]" />
    </div>
  );
}
