"use client";

import { useEffect, useMemo, useReducer, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowLeftIcon, ArrowUpRightIcon } from "@phosphor-icons/react";
import { cancelRunAction, retryRunAction, startEditAction } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";
import { formatCompactTokens, formatPercent } from "@/lib/agents/format";
import type { RemixOfData } from "@/lib/agents/run-page";
import { withPreviewUrl } from "@/lib/agents/preview-url";
import { applyEvent, applyStoredEvent, type RunView } from "@/lib/agents/run-view";
import type { StoredAgentEvent } from "@/lib/agents/events";
import { useNow } from "./use-now";
import { AgentComposer } from "./agent-composer";
import { DeleteRunButton } from "./delete-run-button";
import { QueuePanel, StoppedPanel, type QueueState } from "./queue-panel";
import { LaunchKitResults, type ReadmeDiff } from "./launch-kit-results";
import { PortfolioProgress } from "./portfolio-progress";
import { PortfolioResults } from "./portfolio-results";
import { RunSurface } from "./run-surface";

export type RunStatusName = "queued" | "running" | "needs_input" | "done" | "failed" | "cancelled";

export type LiveState = {
  status: RunStatusName;
  stepCount: number;
  usageMemberPct: number;
  tokens: number;
  liveUrl: string | null;
  error: string | null;
  queue: QueueState | null;
};

const EDIT_SUGGESTIONS = ["Make the main button bigger", "Add a dark mode", "Make it work better on a phone"] as const;
const ACTIVE: readonly RunStatusName[] = ["queued", "running", "needs_input"];

type ViewAction = { type: "event"; stored: StoredAgentEvent };

/**
 * The run page body. Paints the stored view at once, then follows the run over server-sent events
 * (/api/agents/runs/[id]/events): each event goes through the same reducer that folded the stored ones. The browser
 * reconnects by itself between the stream's windows and resumes after the last event it saw.
 */
export function LiveRun({
  runId,
  title,
  parent,
  remixOf,
  entryId,
  launchKit,
  portfolio,
  initialView,
  lastSeq,
  initialState,
}: {
  runId: string;
  title: string;
  parent: { id: string; title: string; liveUrl: string | null } | null;
  /** The project a remix copies, so the page can say so and show the original until the copy is up. */
  remixOf: RemixOfData | null;
  /** The project this build was published as, when it has been. */
  entryId: string | null;
  /** A Launch Kit run: its repository, the pull request it opened and the README diff, so the page shows results instead of a preview. */
  launchKit?: { repo: string; prUrl: string | null; readme: ReadmeDiff | null } | null;
  /** A Portfolio run: what it was for, so the page shows the draft instead of a preview. */
  portfolio?: { target: string | null } | null;
  initialView: RunView;
  lastSeq: number;
  initialState: LiveState;
}) {
  const router = useRouter();
  const [view, dispatch] = useReducer((v: RunView, a: ViewAction) => applyStoredEvent(v, a.stored), initialView);
  const [state, setState] = useState(initialState);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const seen = useRef(lastSeq);
  const active = ACTIVE.includes(state.status);
  const now = useNow(active);

  useEffect(() => {
    if (!ACTIVE.includes(initialState.status)) return;
    const source = new EventSource(`/api/agents/runs/${runId}/events?after=${seen.current}`);
    source.addEventListener("agent", (e) => {
      const stored = JSON.parse((e as MessageEvent<string>).data) as StoredAgentEvent;
      if (stored.seq <= seen.current) return;
      seen.current = stored.seq;
      dispatch({ type: "event", stored });
    });
    source.addEventListener("state", (e) => setState(JSON.parse((e as MessageEvent<string>).data) as LiveState));
    source.addEventListener("end", () => {
      source.close();
      router.refresh();
    });
    return () => source.close();
  }, [runId, initialState.status, router]);

  const shown = useMemo<RunView>(() => {
    // A change or a remix starts from an app that is already live, so its preview shows that app until the new one is up, and a finished run shows its own live address.
    const base = withPreviewUrl(view, parent?.liveUrl ?? remixOf?.liveUrl ?? null, state.status);
    if ((state.status !== "failed" && state.status !== "cancelled") || view.terminal === "error") return base;
    const message = state.status === "cancelled" ? "You stopped this build." : (state.error ?? "The build stopped before it finished.");
    return applyEvent(base, { kind: "error", message, retryable: true });
  }, [view, parent, remixOf, state.status, state.error]);

  const go = (result: { ok: true; data: { runId: string } } | { ok: false; error: string }) => {
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    router.push(`/build/${result.data.runId}`);
  };
  const stop = () =>
    startTransition(async () => {
      const result = await cancelRunAction(runId);
      if (!result.ok) return void toast.error(result.error);
      setState((s) => ({ ...s, status: "cancelled" }));
    });
  const retry = () => startTransition(async () => go(await retryRunAction(runId)));
  const edit = () => startTransition(async () => go(await startEditAction({ runId, prompt: draft })));

  const meta = [
    state.stepCount > 0 ? `${state.stepCount} ${state.stepCount === 1 ? "step" : "steps"}` : null,
    state.tokens > 0 ? `${formatCompactTokens(state.tokens)} tokens` : null,
    state.usageMemberPct > 0 ? `${formatPercent(state.usageMemberPct)} of your month` : null,
  ].filter(Boolean);
  const liveUrl = state.liveUrl ?? shown.result?.liveUrl ?? null;
  const failed = state.status === "failed" || state.status === "cancelled";
  const neverStarted = failed && view.eventCount === 0;
  const results = Boolean(launchKit || portfolio);

  return (
    <div className="grid gap-4">
      <header className="grid gap-2 px-4 pt-5 sm:px-6 md:pt-8">
        <div className="flex items-center justify-between gap-3">
          <Link href="/build" className="inline-flex w-fit items-center gap-1.5 text-[13px] text-ink-3 transition-colors hover:text-ink">
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            Builds
          </Link>
          {active ? null : <DeleteRunButton runId={runId} title={title} app={state.status === "done" && !results} redirectTo="/build" />}
        </div>
        <h1 className="type-display line-clamp-2 text-[1.625rem] leading-[1.15] text-ink md:text-[2rem]">{title}</h1>
        <p className="type-meta flex flex-wrap gap-x-3 gap-y-0.5">
          {parent ? (
            <span>
              Change to{" "}
              <Link href={`/build/${parent.id}`} className="underline underline-offset-2 hover:text-ink">
                {parent.title}
              </Link>
            </span>
          ) : null}
          {launchKit ? (
            <a href={`https://github.com/${launchKit.repo}`} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-ink">
              {launchKit.repo}
            </a>
          ) : null}
          {remixOf ? (
            <span>
              Remix of{" "}
              <Link href={`/e/${remixOf.entryId}`} className="underline underline-offset-2 hover:text-ink">
                {remixOf.title ?? "a project"}
              </Link>
            </span>
          ) : null}
          {meta.map((m) => (
            <span key={m}>{m}</span>
          ))}
        </p>
      </header>

      <div className="px-4 sm:px-6">
        {state.status === "queued" ? (
          <QueuePanel queue={state.queue} onCancel={stop} cancelling={pending} />
        ) : neverStarted ? (
          <StoppedPanel cancelled={state.status === "cancelled"} message={state.error} onRetry={retry} retrying={pending} />
        ) : portfolio ? (
          state.status === "done" ? null : <PortfolioProgress view={shown} active={active} failed={failed} pending={pending} onStop={stop} onRetry={retry} />
        ) : (
          <RunSurface
            view={shown}
            now={now}
            hasPreview={!results}
            className="h-[calc(100dvh-16rem)] min-h-[32rem] max-lg:h-[calc(100dvh-14rem)]"
            composer={
              failed ? (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[14px] text-ink-2">Trying again starts the same request as a new build.</p>
                  <Button type="button" variant="signal" size="sm" onClick={retry} disabled={pending} data-haptic="tap">
                    Try again
                  </Button>
                </div>
              ) : launchKit ? (
                active ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-[14px] text-ink-2">Launch Kit works from the repository as it is now.</p>
                    <Button type="button" variant="outline" size="sm" onClick={stop} disabled={pending} data-haptic="tap">
                      Stop
                    </Button>
                  </div>
                ) : undefined
              ) : (
                <AgentComposer
                  value={draft}
                  onValueChange={setDraft}
                  onSubmit={edit}
                  onStop={stop}
                  running={active}
                  disabled={pending}
                  placeholder={active ? "Changes wait until it finishes" : "Ask for a change"}
                  submitLabel="Send"
                  suggestions={state.status === "done" ? EDIT_SUGGESTIONS : undefined}
                />
              )
            }
          />
        )}
      </div>

      {launchKit ? <LaunchKitResults runId={runId} repo={launchKit.repo} artifacts={shown.artifacts} readme={launchKit.readme} prUrl={launchKit.prUrl} done={state.status === "done"} /> : null}

      {portfolio ? <PortfolioResults artifacts={shown.artifacts} target={portfolio.target} /> : null}

      {state.status === "done" && !results ? (
        <div className="mx-4 flex flex-wrap items-center justify-between gap-4 rounded-md border border-rule p-4 sm:mx-6 sm:p-5">
          <div className="grid gap-1">
            <p className="type-display text-[1.25rem] leading-tight text-ink">{entryId ? "Published as a project" : "Share it with the network"}</p>
            <p className="max-w-[52ch] text-[14px] leading-relaxed text-ink-2">
              {entryId
                ? "The project page shows the live app and lets other members remix it."
                : remixOf
                  ? "Publish your remix as a project. It is named after the original and credits it, and you can change all of that first."
                  : "Publish the app as a project. The title, a summary and the live link are filled in, and you can change all of it first."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {liveUrl ? (
              <Button asChild variant="outline" size="sm">
                <a href={liveUrl} target="_blank" rel="noopener noreferrer">
                  Open the app
                  <ArrowUpRightIcon />
                </a>
              </Button>
            ) : null}
            <Button asChild variant="signal" size="sm">
              {entryId ? <Link href={`/e/${entryId}`}>View the project</Link> : <Link href={`/new?kind=project&fromRun=${runId}`}>Publish as a project</Link>}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
