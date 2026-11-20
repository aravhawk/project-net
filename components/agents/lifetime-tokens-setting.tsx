"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { setLifetimeTokensHiddenAction } from "@/app/actions/agents";
import { RadioRow } from "@/components/settings/preferences";

/** Public or private: whether the profile shows the lifetime token count. */
export function LifetimeTokensSetting({ hidden: initial }: { hidden: boolean }) {
  const [hidden, setHidden] = useState(initial);
  const [pending, start] = useTransition();
  const choose = (next: boolean) => () => {
    const previous = hidden;
    setHidden(next);
    start(async () => {
      const result = await setLifetimeTokensHiddenAction(next);
      if (!result.ok) {
        setHidden(previous);
        toast.error(result.error);
      }
    });
  };
  return (
    <fieldset disabled={pending}>
      <legend className="sr-only">Lifetime tokens on your profile</legend>
      <div className="divide-y divide-rule border-y border-rule">
        <RadioRow name="lifetime-tokens" value="shown" checked={!hidden} onChange={choose(false)} title="Show on my profile" description="Anyone who opens your profile sees the total." />
        <RadioRow name="lifetime-tokens" value="hidden" checked={hidden} onChange={choose(true)} title="Only I see it" description="Your profile leaves the number out." />
      </div>
    </fieldset>
  );
}
