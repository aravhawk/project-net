"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ArrowUpIcon } from "@phosphor-icons/react";
import { startPortfolioAction } from "@/app/actions/agents";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { formatPercentRange } from "@/lib/agents/format";
import { FORMAT_INFO, MAX_PORTFOLIO_ENTRIES, MAX_TARGET_CHARS, PORTFOLIO_FORMATS, type PortfolioFormat } from "@/lib/agents/portfolio";
import { cn } from "@/lib/utils";

export type EntryOption = { id: string; kind: "project" | "research"; title: string; summary: string | null; published: string };

/** Picks the projects, the format and what it is for, then starts the draft. */
export function PortfolioForm({ entries, estimate }: { entries: EntryOption[]; estimate: { lowPct: number; highPct: number } }) {
  const router = useRouter();
  const [chosen, setChosen] = useState<string[]>([]);
  const [format, setFormat] = useState<PortfolioFormat>("common_app");
  const [target, setTarget] = useState("");
  const [pending, start] = useTransition();
  const targetId = useId();
  const full = chosen.length >= MAX_PORTFOLIO_ENTRIES;

  const toggle = (id: string) => setChosen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : prev.length >= MAX_PORTFOLIO_ENTRIES ? prev : [...prev, id]));

  const submit = () =>
    start(async () => {
      const result = await startPortfolioAction({ format, entryIds: chosen, target });
      if (!result.ok) return void toast.error(result.error);
      router.push("/build/" + result.data.runId);
    });

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen.length > 0 && !pending) submit();
      }}
      className="grid gap-8"
    >
      <fieldset className="grid gap-3">
        <legend className="mb-1 flex w-full items-baseline justify-between gap-3 text-[15px] font-medium text-ink">
          <span>Projects</span>
          <span className="type-meta font-normal">{chosen.length} of {MAX_PORTFOLIO_ENTRIES} chosen</span>
        </legend>
        <div className="divide-y divide-rule overflow-hidden rounded-md border border-rule">
          {entries.map((e) => {
            const checked = chosen.includes(e.id);
            const blocked = !checked && full;
            return (
              <label
                key={e.id}
                className={cn(
                  "flex items-start gap-3 px-4 py-3 transition-colors has-[:checked]:bg-signal-wash/40",
                  blocked ? "cursor-not-allowed" : "cursor-pointer hover:bg-paper-2/60",
                )}
              >
                <input type="checkbox" checked={checked} disabled={blocked} onChange={() => toggle(e.id)} className="mt-1 size-3.5 accent-(--signal)" />
                <span className={cn("grid min-w-0 gap-0.5", blocked && "text-ink-3")}>
                  <span className="text-[14px] text-ink">{e.title}</span>
                  {e.summary ? <span className="line-clamp-1 text-[13px] text-ink-2">{e.summary}</span> : null}
                  <span className="type-meta">{e.kind === "research" ? "Research" : "Project"}, {e.published}</span>
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="grid gap-3">
        <legend className="mb-1 text-[15px] font-medium text-ink">Format</legend>
        <div className="grid gap-3">
          {PORTFOLIO_FORMATS.map((f) => (
            <label key={f} className="flex cursor-pointer items-start gap-3">
              <input type="radio" name="format" value={f} checked={format === f} onChange={() => setFormat(f)} className="mt-1 size-3.5 accent-(--signal)" />
              <span className="grid gap-0.5">
                <span className="text-[14px] text-ink">{FORMAT_INFO[f].label}</span>
                <span className="text-[13px] text-ink-3">{FORMAT_INFO[f].hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <Field label="What it is for" optional htmlFor={targetId} hint="A program, a role or a competition. It only changes what the draft leads with.">
        <Input id={targetId} value={target} maxLength={MAX_TARGET_CHARS} onChange={(e) => setTarget(e.target.value)} placeholder="Robotics engineering programs" />
      </Field>

      <div className="grid gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button type="submit" variant="signal" disabled={chosen.length === 0 || pending} data-haptic="tap">
            <ArrowUpIcon aria-hidden />
            Draft it
          </Button>
          <p className="type-meta">Usually uses {formatPercentRange(estimate.lowPct, estimate.highPct)} of your month.</p>
        </div>
        <p className="max-w-[62ch] text-[13px] leading-relaxed text-ink-3">
          The text of the projects you choose, their updates, and the messages of recent commits in a public repository you linked and connected go to the model makers. Every line of the draft names the source it came from, and a number the sources do not contain is refused.
        </p>
      </div>
    </form>
  );
}
