"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { RadioRow } from "@/components/settings/preferences";
import { SettingsSection } from "@/components/settings/section";
import { disablePush, enablePush, pushSupport, readPushState, type PushState } from "@/lib/push/client";

const noop = () => () => {};

/**
 * Settings > Preferences > Push notifications. Per browser: each device is turned on separately. `publicKey` is the
 * VAPID public key from the server, null when push is not configured, in which case the section is absent.
 */
export function PushSetting({ publicKey }: { publicKey: string | null }) {
  const support = useSyncExternalStore(noop, pushSupport, () => "unsupported" as const);
  const [state, setState] = useState<PushState | "loading">("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!publicKey || support !== "supported") return;
    let live = true;
    readPushState()
      .then((s) => live && setState(s))
      .catch(() => live && setState("unavailable"));
    return () => {
      live = false;
    };
  }, [publicKey, support]);

  if (!publicKey || support === "unsupported") return null;

  const description = "The same sentence and link you see in the app, shown by this device. Each device is turned on separately.";

  if (support === "install-first") {
    return (
      <SettingsSection title="Push notifications" description={description}>
        <p className="text-[14px] leading-relaxed text-ink-2">
          On iPhone and iPad, add the network to your Home Screen first (Install app, above), then open it from there and turn
          push notifications on.
        </p>
      </SettingsSection>
    );
  }

  if (state === "loading" || state === "unavailable") return null;

  const turnOn = async () => {
    setBusy(true);
    const res = await enablePush(publicKey).catch(() => ({ ok: false as const, error: "Something went wrong. Try again." }));
    setBusy(false);
    if (res.ok) {
      setState("on");
      toast.success("Push notifications are on for this device.");
    } else {
      if ("state" in res && res.state) setState(res.state);
      toast.error(res.error);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await disablePush();
      setState("off");
    } catch {
      toast.error("We couldn’t turn push notifications off. Try again.");
      setState(await readPushState().catch(() => "off" as const));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection title="Push notifications" description={description}>
      {state === "blocked" ? (
        <p className="text-[14px] leading-relaxed text-ink-2">
          Notifications are blocked for this site. Allow them in your browser’s site settings, then come back here.
        </p>
      ) : (
        <fieldset disabled={busy} aria-busy={busy}>
          <legend className="sr-only">Push notifications</legend>
          <div className="divide-y divide-rule border-y border-rule">
            <RadioRow
              name="push"
              value="on"
              checked={state === "on"}
              onChange={() => void turnOn()}
              title="On"
              description="Each new notification on this device as it arrives. Nothing from members you muted or blocked."
            />
            <RadioRow name="push" value="off" checked={state === "off"} onChange={() => void turnOff()} title="Off" description="Notifications stay in the app and the email digest." />
          </div>
        </fieldset>
      )}
    </SettingsSection>
  );
}
