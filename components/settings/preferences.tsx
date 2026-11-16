"use client";

import { useActionState, useState, useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { DesktopIcon, MoonIcon, SunIcon } from "@phosphor-icons/react";
import { setDigestAction } from "@/app/actions/settings";
import { FormMessage } from "@/components/forms/form-message";
import { SubmitButton } from "@/components/forms/submit-button";
import { useFormHaptics } from "@/components/haptics/use-form-haptics";
import { cn } from "@/lib/utils";

export function RadioRow({
  name,
  value,
  checked,
  onChange,
  title,
  description,
  icon,
}: {
  name: string;
  value: string;
  checked: boolean;
  onChange?: () => void;
  title: string;
  description?: string;
  icon?: React.ReactNode;
}) {
  return (
    <label
      className={cn(
        "flex cursor-pointer items-start gap-3.5 px-1 py-3.5 transition-colors hover:bg-paper-2/60 sm:px-3",
        checked && "bg-signal-wash/40",
      )}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={onChange} readOnly={!onChange} data-haptic="selection" className="peer sr-only" />
      <span
        aria-hidden
        className={cn(
          "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-signal",
          checked ? "border-signal" : "border-rule-strong bg-card",
        )}
      >
        {checked ? <span className="size-2.5 rounded-full bg-signal" /> : null}
      </span>
      {icon ? <span aria-hidden className="mt-0.5 text-ink-2 [&_svg]:size-5">{icon}</span> : null}
      <span className="grid min-w-0 gap-0.5">
        <span className="text-[15px] font-medium text-ink">{title}</span>
        {description ? <span className="text-[14px] leading-relaxed text-ink-2">{description}</span> : null}
      </span>
    </label>
  );
}

/** Appearance. Stored by next-themes in this browser. */
export function ThemeChoice() {
  const { theme, setTheme } = useTheme();
  // next-themes only knows the stored theme on the client; render nothing selected until then to avoid a mismatch.
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const current = mounted ? (theme ?? "system") : "";
  const options = [
    { value: "system", title: "Match my device", description: "Follows your system setting.", icon: <DesktopIcon /> },
    { value: "light", title: "Light", description: "Warm paper and dark ink.", icon: <SunIcon /> },
    { value: "dark", title: "Dark", description: "Deep ink with soft paper text.", icon: <MoonIcon /> },
  ];
  return (
    <fieldset>
      <legend className="sr-only">Appearance</legend>
      <div className="divide-y divide-rule border-y border-rule">
        {options.map((o) => (
          <RadioRow key={o.value} name="theme" checked={current === o.value} onChange={() => setTheme(o.value)} {...o} />
        ))}
      </div>
    </fieldset>
  );
}

const DIGESTS = [
  { value: "daily", title: "Daily", description: "One email a day, only when something new happened." },
  { value: "weekly", title: "Weekly", description: "One email a week with what you missed." },
  { value: "off", title: "Off", description: "No email. Notifications stay in the app." },
];

/** Email digest of unread notifications. */
export function DigestForm({ value }: { value: "off" | "daily" | "weekly" }) {
  const [state, action] = useActionState(setDigestAction, null);
  useFormHaptics(state);
  const [choice, setChoice] = useState<string>(value);
  return (
    <form action={action} className="grid gap-5">
      <fieldset>
        <legend className="sr-only">Email digest</legend>
        <div className="divide-y divide-rule border-y border-rule">
          {DIGESTS.map((o) => (
            <RadioRow key={o.value} name="digest" checked={choice === o.value} onChange={() => setChoice(o.value)} {...o} />
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-4">
        <SubmitButton variant="outline" size="default" pendingLabel="Saving" className="h-10 px-5">
          Save
        </SubmitButton>
        <FormMessage state={state} />
      </div>
    </form>
  );
}
