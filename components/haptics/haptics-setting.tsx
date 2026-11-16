"use client";

import { useReducedMotion } from "@/lib/use-reduced-motion";
import { SettingsSection } from "@/components/settings/section";
import { RadioRow } from "@/components/settings/preferences";
import { useHaptics } from "./use-haptics";

/**
 * Settings > Preferences > Haptic feedback. Per device (localStorage), so it is not part of the member's profile.
 * The whole section is absent on devices that cannot vibrate.
 */
export function HapticsSetting() {
  const { supported, enabled, setEnabled, haptic } = useHaptics();
  const reduceMotion = useReducedMotion();
  if (!supported) return null;
  return (
    <SettingsSection
      title="Haptic feedback"
      description={
        reduceMotion
          ? "Paused while your device asks for reduced motion. This choice only applies to this device."
          : "Light vibration for taps and confirmations. This choice only applies to this device."
      }
    >
      <fieldset>
        <legend className="sr-only">Haptic feedback</legend>
        <div className="divide-y divide-rule border-y border-rule">
          <RadioRow
            name="haptics"
            value="on"
            checked={enabled}
            onChange={() => {
              setEnabled(true);
              haptic("selection");
            }}
            title="On"
            description="A small tick when you signal, save, switch tabs or finish something."
          />
          <RadioRow name="haptics" value="off" checked={!enabled} onChange={() => setEnabled(false)} title="Off" description="No vibration." />
        </div>
      </fieldset>
    </SettingsSection>
  );
}
