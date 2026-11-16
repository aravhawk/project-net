import { installMode, isIosDevice, isStandalone, type InstallMode } from "./install";
import { INSTALLED_KEY, readNumber, writeNumber } from "./storage";

/**
 * Install state for the whole page, shared through useSyncExternalStore (components/pwa/install-controls.tsx).
 * The browser fires `beforeinstallprompt` once and expects the page to keep the event, so it is held here and
 * replayed when the member asks to install. Nothing is shown unprompted.
 */

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type PwaSnapshot = { mode: InstallMode };

const SERVER_SNAPSHOT: PwaSnapshot = { mode: null };

let snapshot: PwaSnapshot = SERVER_SNAPSHOT;
let deferred: BeforeInstallPromptEvent | null = null;
let installed = false;
let started = false;
const listeners = new Set<() => void>();

const displayQuery = () => window.matchMedia("(display-mode: standalone)");

function recompute() {
  const mode = installMode({
    standalone: isStandalone(displayQuery().matches, (navigator as Navigator & { standalone?: boolean }).standalone),
    installed,
    hasPrompt: deferred !== null,
    ios: isIosDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
  });
  if (mode === snapshot.mode) return;
  snapshot = { mode };
  listeners.forEach((listener) => listener());
}

/** Idempotent. Called once from the always mounted <PwaRuntime />. */
export function startPwaStore(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  installed = readNumber(INSTALLED_KEY) !== null;
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault(); // keep the event for our own button instead of the browser's mini infobar
    deferred = event as BeforeInstallPromptEvent;
    recompute();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installed = true;
    writeNumber(INSTALLED_KEY, Date.now());
    recompute();
  });
  displayQuery().addEventListener("change", recompute);
  recompute();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const getSnapshot = (): PwaSnapshot => snapshot;
export const getServerSnapshot = (): PwaSnapshot => SERVER_SNAPSHOT;

/** Opens the browser's install dialog. The event can be used once, so the offer goes away afterwards either way. */
export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  const event = deferred;
  if (!event) return "unavailable";
  deferred = null;
  try {
    await event.prompt();
    const { outcome } = await event.userChoice;
    if (outcome === "accepted") {
      installed = true;
      writeNumber(INSTALLED_KEY, Date.now());
    }
    return outcome;
  } catch {
    return "unavailable";
  } finally {
    recompute();
  }
}
