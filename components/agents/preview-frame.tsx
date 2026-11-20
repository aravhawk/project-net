"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowClockwiseIcon, ArrowSquareOutIcon, CopyIcon, DesktopIcon, DeviceMobileIcon, DeviceTabletIcon, type Icon } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DrawCheck } from "./check-mark";

export type PreviewDevice = "phone" | "tablet" | "desktop";
export type PreviewState = "booting" | "live" | "reloading" | "error";

const DEVICES: { id: PreviewDevice; label: string; icon: Icon; width: string }[] = [
  { id: "phone", label: "Phone width", icon: DeviceMobileIcon, width: "390px" },
  { id: "tablet", label: "Tablet width", icon: DeviceTabletIcon, width: "768px" },
  { id: "desktop", label: "Desktop width", icon: DesktopIcon, width: "100%" },
];

const STATUS_TEXT: Record<PreviewState, string> = { booting: "Starting", live: "Preview", reloading: "Updating", error: "Unavailable" };

function shortUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

type Layer = { key: string; loaded: boolean };

/**
 * The member's app in a browser frame: refresh, the live URL with a copy button, open in a new tab, and a phone,
 * tablet or desktop width. A skeleton shimmers while the dev server boots; when the app reloads after an edit the new
 * page loads on top of the old one and crossfades in once it has painted, so the frame never flashes blank. A signal
 * "Live" dot shows once the app is deployed. `src` (or `srcDoc`) is what the frame loads and defaults to `url`; bump
 * `reloadKey` to reload it.
 */
export function PreviewFrame({
  url,
  src,
  srcDoc,
  state,
  deployed = false,
  reloadKey = 0,
  device: deviceProp,
  onDeviceChange,
  onRefresh,
  title = "App preview",
  className,
  stageClassName,
}: {
  url: string | null;
  src?: string;
  srcDoc?: string;
  state: PreviewState;
  deployed?: boolean;
  reloadKey?: number;
  device?: PreviewDevice;
  onDeviceChange?: (device: PreviewDevice) => void;
  onRefresh?: () => void;
  title?: string;
  className?: string;
  stageClassName?: string;
}) {
  const [deviceState, setDeviceState] = useState<PreviewDevice>("desktop");
  const device = deviceProp ?? deviceState;
  const [manual, setManual] = useState(0);
  const key = `${reloadKey}:${manual}`;
  const [layers, setLayers] = useState<Layer[]>([{ key, loaded: false }]);
  const [lastKey, setLastKey] = useState(key);
  if (key !== lastKey) {
    setLastKey(key);
    setLayers((l) => [...l, { key, loaded: false }]);
  }
  const newest = layers[layers.length - 1];

  useEffect(() => {
    if (!newest.loaded || layers.length < 2) return;
    const timer = setTimeout(() => setLayers((l) => l.slice(-1)), 260);
    return () => clearTimeout(timer);
  }, [newest.loaded, layers.length]);

  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  const copy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      return;
    }
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1600);
  };

  const refresh = () => {
    setManual((m) => m + 1);
    onRefresh?.();
  };

  const target = src ?? url ?? undefined;
  const width = DEVICES.find((d) => d.id === device)?.width ?? "100%";
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  const showFrame = mounted && (state === "live" || state === "reloading") && (target || srcDoc !== undefined);
  const statusText = deployed && state === "live" ? "Live" : STATUS_TEXT[state];

  return (
    <div className={cn("overflow-hidden rounded-md border border-rule bg-paper", className)}>
      <div className="relative flex items-center gap-1 border-b border-rule px-2 py-1.5">
        <Button type="button" variant="ghost" size="icon-xs" aria-label="Reload the preview" onClick={refresh} disabled={state === "booting"} data-haptic="selection">
          <ArrowClockwiseIcon />
        </Button>
        <div className="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md bg-paper-2 pr-0.5 pl-2.5 max-sm:h-10">
          <span
            title={statusText}
            className={cn(
              "relative size-1.5 shrink-0 rounded-full",
              deployed && state === "live" ? "pn-ping bg-signal text-signal" : state === "error" ? "bg-danger" : state === "live" ? "bg-ink-3" : "bg-rule-strong",
            )}
          />
          <span className="sr-only">{statusText}</span>
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2" aria-live="polite">
            {url ? shortUrl(url) : "Starting the preview"}
          </span>
          {deployed && state === "live" ? <span className="shrink-0 pr-1 font-mono text-[11px] text-signal max-sm:hidden">Live</span> : null}
          <Button type="button" variant="ghost" size="icon-xs" aria-label={copied ? "Link copied" : "Copy the link"} onClick={copy} disabled={!url} data-haptic="success">
            {copied ? <DrawCheck className="size-3.5 text-signal" /> : <CopyIcon />}
          </Button>
        </div>
        {url ? (
          <Button asChild variant="ghost" size="icon-xs">
            <a href={url} target="_blank" rel="noopener noreferrer" aria-label="Open in a new tab">
              <ArrowSquareOutIcon />
            </a>
          </Button>
        ) : (
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Open in a new tab" disabled>
            <ArrowSquareOutIcon />
          </Button>
        )}
        <div role="group" aria-label="Preview width" className="ml-1 hidden items-center gap-0.5 rounded-md bg-paper-2 p-0.5 sm:flex">
          {DEVICES.map(({ id, label, icon: DeviceIcon }) => (
            <Button
              key={id}
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={label}
              aria-pressed={device === id}
              data-haptic="selection"
              onClick={() => (onDeviceChange ? onDeviceChange(id) : setDeviceState(id))}
              className={cn("size-6 rounded-[8px]", device === id && "bg-paper text-ink")}
            >
              <DeviceIcon />
            </Button>
          ))}
        </div>
        {state === "reloading" ? (
          <div aria-hidden className="absolute inset-x-0 bottom-0 h-px overflow-hidden">
            <div className="pn-travel h-full w-1/3 bg-signal" />
          </div>
        ) : null}
      </div>

      <div className={cn("flex h-[26rem] justify-center bg-paper-2 p-2 sm:p-3", stageClassName)}>
        <div style={{ width, maxWidth: "100%" }} className="relative h-full overflow-hidden rounded-md border border-rule bg-paper">
          {showFrame ? (
            layers.map((layer) => (
              <iframe
                key={layer.key}
                title={title}
                src={srcDoc === undefined ? target : undefined}
                srcDoc={srcDoc}
                sandbox={srcDoc === undefined ? "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox" : "allow-scripts allow-forms"}
                referrerPolicy="no-referrer"
                onLoad={() => setLayers((l) => l.map((x) => (x.key === layer.key ? { ...x, loaded: true } : x)))}
                style={{ colorScheme: "light", background: "Canvas" }}
                className={cn("absolute inset-0 size-full border-0 transition-opacity duration-[240ms]", layer.loaded ? "opacity-100" : "opacity-0")}
              />
            ))
          ) : null}
          {state === "booting" ? <BootSkeleton /> : null}
          {state === "error" ? (
            <div className="grid h-full place-content-center justify-items-center gap-3 px-6 text-center">
              <p className="text-sm text-ink">The preview did not load.</p>
              <p className="max-w-xs text-[13px] text-ink-3">The app stopped answering. Reload it, or ask the agent to check the build.</p>
              <Button type="button" variant="outline" size="sm" onClick={refresh}>
                Try again
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BootSkeleton() {
  return (
    <div role="status" aria-busy="true" className="grid h-full content-start gap-4 p-6">
      <span className="sr-only">Starting the preview</span>
      <div className="pn-skeleton h-7 w-2/5 rounded-md" />
      <div className="grid gap-2">
        <div className="pn-skeleton h-3.5 w-full rounded-sm" />
        <div className="pn-skeleton h-3.5 w-11/12 rounded-sm" />
        <div className="pn-skeleton h-3.5 w-3/5 rounded-sm" />
      </div>
      <div className="pn-skeleton h-24 w-full rounded-md" />
      <div className="pn-skeleton h-9 w-28 rounded-md" />
    </div>
  );
}
