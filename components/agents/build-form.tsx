"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { startShipItAction } from "@/app/actions/agents";
import { LocalClock } from "@/components/ui/local-time";
import { formatPercentRange } from "@/lib/agents/format";
import { PROMPT_MAX_CHARS } from "@/lib/agents/limits";
import { AgentComposer } from "./agent-composer";
import { AppAddressFields, useAppAddress } from "./app-address-fields";

const SUGGESTIONS = [
  "A habit tracker for my robotics team",
  "Flashcards for AP Biology",
  "A study timer that roasts me",
  "A weekly reading plan",
] as const;

/** The first prompt of a build: the composer with ideas, the estimate and, in peak hours, the choice to wait for off-peak. */
export function BuildForm({ estimate, peakUntil, addressFormat }: { estimate: { lowPct: number; highPct: number }; peakUntil: string | null; addressFormat: { prefix: string; suffix: string } }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [waitOffPeak, setWaitOffPeak] = useState(false);
  const [pending, start] = useTransition();
  const checkId = useId();
  const address = useAppAddress({ seed: value });

  const submit = () =>
    start(async () => {
      const result = await startShipItAction({ prompt: value, name: address.name, slug: address.slug, offPeak: waitOffPeak });
      if (!result.ok) return void toast.error(result.error);
      router.push(`/build/${result.data.runId}`);
    });

  return (
    <div className="grid gap-5">
      <AppAddressFields address={address} format={addressFormat} disabled={pending} nameLabel="Name of your app" />
      <AgentComposer
        canSubmit={address.ready}
        value={value}
        onValueChange={(v) => setValue(v.slice(0, PROMPT_MAX_CHARS))}
        onSubmit={submit}
        disabled={pending}
        placeholder="What should it do?"
        submitLabel="Build it"
        suggestions={SUGGESTIONS}
        estimate={`Usually uses ${formatPercentRange(estimate.lowPct, estimate.highPct)} of your month.`}
        offPeak={
          peakUntil ? (
            <label htmlFor={checkId} className="inline-flex cursor-pointer items-center gap-2">
              <input id={checkId} type="checkbox" checked={waitOffPeak} onChange={(e) => setWaitOffPeak(e.target.checked)} className="size-3.5 accent-(--signal)" />
              <span>
                Wait until off-peak, about <LocalClock date={peakUntil} />
              </span>
            </label>
          ) : undefined
        }
      />
    </div>
  );
}
