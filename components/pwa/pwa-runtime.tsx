"use client";

import { useEffect } from "react";
import { toast } from "sonner";
import { shouldShowUpdatePrompt } from "@/lib/pwa/install";
import { setupServiceWorker } from "@/lib/pwa/register";
import { UPDATE_DISMISSED_KEY, readNumber, writeNumber } from "@/lib/pwa/storage";
import { startPwaStore } from "@/lib/pwa/store";

/**
 * Mounted once in the root providers. Registers the service worker (production only), starts listening for the
 * browser's install prompt, and offers a quiet "Refresh" when a newer version of the app is waiting. Renders nothing.
 */
export function PwaRuntime() {
  useEffect(() => {
    startPwaStore();
    return setupServiceWorker({
      onUpdateReady: (apply) => {
        if (!shouldShowUpdatePrompt(readNumber(UPDATE_DISMISSED_KEY), Date.now())) return;
        toast("A new version is ready", {
          id: "pwa-update",
          description: "Refresh to use the latest version.",
          duration: Infinity,
          action: { label: "Refresh", onClick: apply },
          cancel: { label: "Later", onClick: () => writeNumber(UPDATE_DISMISSED_KEY, Date.now()) },
        });
      },
    });
  }, []);
  return null;
}
