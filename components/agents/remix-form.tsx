"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { startRemixAction } from "@/app/actions/agents";
import { LocalClock } from "@/components/ui/local-time";
import { formatPercentRange } from "@/lib/agents/format";
import { PROMPT_MAX_CHARS } from "@/lib/agents/limits";
import { AgentComposer } from "./agent-composer";
import { AppAddressFields, useAppAddress } from "./app-address-fields";

const SUGGESTIONS = ["Make it dark", "Use my school's colors", "Add a way to save things in the browser", "Make the buttons bigger for phones"] as const;

/** What should change in the copy: the composer with ideas, the estimate and, in peak hours, the choice to wait for off-peak. */
export function RemixForm({
  entryId,
  defaultName,
  estimate,
  peakUntil,
  addressFormat,
}: {
  entryId: string;
  defaultName: string;
  estimate: { lowPct: number; highPct: number };
  peakUntil: string | null;
  addressFormat: { prefix: string; suffix: string };
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [waitOffPeak, setWaitOffPeak] = useState(false);
  const [pending, start] = useTransition();
  const checkId = useId();
  const address = useAppAddress({ seed: defaultName, defaultName });

  const submit = () =>
    start(async () => {
      const result = await startRemixAction({ entryId, prompt: value, name: address.name, slug: address.slug, offPeak: waitOffPeak });
      if (!result.ok) return void toast.error(result.error);
      router.push(`/build/${result.data.runId}`);
    });

  return (
    <div className="grid gap-5">
      <AppAddressFields address={address} format={addressFormat} disabled={pending} nameLabel="Name of your copy" />
      <AgentComposer
        canSubmit={address.ready}
        value={value}
        onValueChange={(v) => setValue(v.slice(0, PROMPT_MAX_CHARS))}
        onSubmit={submit}
        disabled={pending}
        placeholder="What should change?"
        submitLabel="Remix it"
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
