"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowUpIcon } from "@phosphor-icons/react";
import { startLaunchKitAction } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";
import { LocalClock } from "@/components/ui/local-time";
import { formatPercentRange } from "@/lib/agents/format";
import { cn } from "@/lib/utils";

export type RepoOption = { fullName: string; description: string | null; pushedAt: string | null; reason: string | null };

const OUTPUTS = [
  { key: "readme", label: "A new README", hint: "Written from the files in the repository and opened as a pull request when you say so." },
  { key: "gif", label: "A demo GIF", hint: "Recorded from the running app. Skipped for projects that are not web apps." },
  { key: "cover", label: "Cover images", hint: "Screenshots of the app, and a chart of commits when the history is long enough." },
  { key: "posts", label: "Launch posts", hint: "Drafts for Project Network, X and LinkedIn." },
] as const;

type Outputs = Record<(typeof OUTPUTS)[number]["key"], boolean>;

/** Picks the repository and what to make, then starts the run. Repositories Launch Kit cannot use stay in the list with the reason. */
export function LaunchKitForm({ repos, estimate, peakUntil }: { repos: RepoOption[]; estimate: { lowPct: number; highPct: number }; peakUntil: string | null }) {
  const router = useRouter();
  const [repo, setRepo] = useState(repos.find((r) => !r.reason)?.fullName ?? "");
  const [outputs, setOutputs] = useState<Outputs>({ readme: true, gif: true, cover: true, posts: true });
  const [waitOffPeak, setWaitOffPeak] = useState(false);
  const [pending, start] = useTransition();
  const checkId = useId();
  const chosen = Object.values(outputs).some(Boolean);

  const submit = () =>
    start(async () => {
      const result = await startLaunchKitAction({ repo, outputs, offPeak: waitOffPeak });
      if (!result.ok) return void toast.error(result.error);
      router.push(`/build/${result.data.runId}`);
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (repo && chosen && !pending) submit();
      }}
      className="grid gap-8"
    >
      <fieldset className="grid gap-3">
        <legend className="mb-1 text-[15px] font-medium text-ink">Repository</legend>
        <div className="divide-y divide-rule overflow-hidden rounded-md border border-rule">
          {repos.map((r) => (
            <label
              key={r.fullName}
              className={cn(
                "flex items-start gap-3 px-4 py-3 transition-colors has-[:checked]:bg-signal-wash/40",
                r.reason ? "cursor-not-allowed" : "cursor-pointer hover:bg-paper-2/60",
              )}
            >
              <input
                type="radio"
                name="repo"
                value={r.fullName}
                checked={repo === r.fullName}
                disabled={Boolean(r.reason)}
                onChange={() => setRepo(r.fullName)}
                className="mt-1 size-3.5 accent-(--signal)"
              />
              <span className={cn("grid min-w-0 gap-0.5", r.reason && "text-ink-3")}>
                <span className="truncate font-mono text-[13px] text-ink">{r.fullName}</span>
                {r.description ? <span className="line-clamp-1 text-[13px] text-ink-2">{r.description}</span> : null}
                {r.reason ? <span className="text-[13px] text-ink-3">{r.reason}</span> : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-[15px] font-medium text-ink">What to make</legend>
        <div className="grid gap-3">
          {OUTPUTS.map((o) => (
            <label key={o.key} className="flex cursor-pointer items-start gap-3">
              <input
                type="checkbox"
                checked={outputs[o.key]}
                onChange={(e) => setOutputs((prev) => ({ ...prev, [o.key]: e.target.checked }))}
                className="mt-1 size-3.5 accent-(--signal)"
              />
              <span className="grid gap-0.5">
                <span className="text-[14px] text-ink">{o.label}</span>
                <span className="text-[13px] text-ink-3">{o.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" variant="signal" disabled={!repo || !chosen || pending} data-haptic="tap">
            <ArrowUpIcon aria-hidden />
            Make the launch kit
          </Button>
          <p className="type-meta">Usually uses {formatPercentRange(estimate.lowPct, estimate.highPct)} of your month.</p>
          {peakUntil ? (
            <label htmlFor={checkId} className="type-meta inline-flex cursor-pointer items-center gap-2">
              <input id={checkId} type="checkbox" checked={waitOffPeak} onChange={(e) => setWaitOffPeak(e.target.checked)} className="size-3.5 accent-(--signal)" />
              <span>
                Wait until off-peak, about <LocalClock date={peakUntil} />
              </span>
            </label>
          ) : null}
        </div>
        <p className="max-w-[62ch] text-[13px] leading-relaxed text-ink-3">
          The agent reads the code in the repository, which goes to the model makers like any other build. Nothing is written to GitHub until you open the pull request yourself.
        </p>
      </div>
    </form>
  );
}
