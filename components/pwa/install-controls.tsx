"use client";

import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { DownloadSimpleIcon, ExportIcon, PlusSquareIcon } from "@phosphor-icons/react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/section";
import { getServerSnapshot, getSnapshot, promptInstall, subscribe } from "@/lib/pwa/store";

/** Both entry points render nothing unless the app can be installed here and is not installed yet. */
function useInstallMode() {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot).mode;
}

async function install() {
  const outcome = await promptInstall();
  if (outcome === "accepted") toast.success("The app is installed.");
}

/** The iPhone and iPad steps. There is no prompt API there, so the member does it from the share sheet. */
function IosSteps({ className }: { className?: string }) {
  return (
    <ol className={className ?? "grid gap-2.5 text-[14px] leading-relaxed text-ink-2"}>
      <li className="flex items-start gap-2.5">
        <ExportIcon aria-hidden className="mt-0.5 size-[18px] shrink-0 text-ink" />
        <span>
          Tap the <strong className="font-medium text-ink">Share</strong> icon in the browser toolbar.
        </span>
      </li>
      <li className="flex items-start gap-2.5">
        <PlusSquareIcon aria-hidden className="mt-0.5 size-[18px] shrink-0 text-ink" />
        <span>
          Choose <strong className="font-medium text-ink">Add to Home Screen</strong>, then tap Add.
        </span>
      </li>
    </ol>
  );
}

/** Account menu entry. */
export function InstallMenuItem() {
  const mode = useInstallMode();
  if (!mode) return null;
  if (mode === "prompt") {
    return (
      <DropdownMenuItem onSelect={install}>
        <DownloadSimpleIcon /> Install app
      </DropdownMenuItem>
    );
  }
  return (
    <DropdownMenuItem
      onSelect={() =>
        toast("Add to Home Screen", {
          description: <IosSteps />,
          duration: 14_000,
        })
      }
    >
      <ExportIcon /> Add to Home Screen
    </DropdownMenuItem>
  );
}

/** Settings > Preferences section. */
export function InstallSection() {
  const mode = useInstallMode();
  if (!mode) return null;
  return (
    <SettingsSection title="Install app" description="Open the network from your home screen, in a window of its own.">
      {mode === "prompt" ? (
        <div className="grid justify-items-start gap-4">
          <p className="max-w-[46ch] text-[14px] leading-relaxed text-ink-2">
            Adds an icon to this device and opens without the browser bars. Your account and everything you write stay on the network.
          </p>
          <Button variant="outline" onClick={install}>
            <DownloadSimpleIcon /> Install app
          </Button>
        </div>
      ) : (
        <div className="grid gap-4">
          <p className="max-w-[46ch] text-[14px] leading-relaxed text-ink-2">On iPhone and iPad, add it from the share sheet.</p>
          <IosSteps />
        </div>
      )}
    </SettingsSection>
  );
}
