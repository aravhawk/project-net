import { shouldCheckForUpdate } from "./install";

/**
 * Registers /sw.js (production only) and reports when a newer worker is waiting. The worker never replaces a running
 * one on its own: the page asks (the "Refresh" toast calls `apply`), the new worker takes over, and the page reloads
 * once. Pages that were never controlled (the very first visit) are not reloaded.
 */

const SCRIPT = "/sw.js";

export type RegisterOptions = {
  /** A new version is installed and waiting. `apply` switches to it and reloads. */
  onUpdateReady: (apply: () => void) => void;
};

/** Development: a worker left behind by a production build on the same origin would serve stale, unhashed chunks. Remove it. */
function removeStaleWorker() {
  navigator.serviceWorker
    .getRegistrations()
    .then((registrations) => {
      for (const registration of registrations) {
        const worker = registration.active ?? registration.waiting ?? registration.installing;
        if (worker?.scriptURL.endsWith(SCRIPT)) void registration.unregister();
      }
    })
    .catch(() => {});
  if ("caches" in window) {
    caches
      .keys()
      .then((names) => names.filter((name) => name.startsWith("pn-")).forEach((name) => void caches.delete(name)))
      .catch(() => {});
  }
}

export function setupServiceWorker({ onUpdateReady }: RegisterOptions): () => void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return () => {};
  if (process.env.NODE_ENV !== "production") {
    removeStaleWorker();
    return () => {};
  }

  const container = navigator.serviceWorker;
  let refreshRequested = false;
  let lastCheck = Date.now();
  let registration: ServiceWorkerRegistration | null = null;
  let disposed = false;

  const offer = (worker: ServiceWorker) =>
    onUpdateReady(() => {
      refreshRequested = true;
      worker.postMessage({ type: "SKIP_WAITING" });
    });

  const onControllerChange = () => {
    if (refreshRequested) window.location.reload();
  };
  container.addEventListener("controllerchange", onControllerChange);

  const onVisible = () => {
    if (document.visibilityState !== "visible" || !registration || !shouldCheckForUpdate(lastCheck, Date.now())) return;
    lastCheck = Date.now();
    registration.update().catch(() => {});
  };
  document.addEventListener("visibilitychange", onVisible);

  const register = () => {
    container
      .register(SCRIPT, { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        if (disposed) return;
        registration = reg;
        // Only an already controlled page has something to update. A first install is claimed silently.
        if (reg.waiting && container.controller) offer(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          installing?.addEventListener("statechange", () => {
            if (installing.state === "installed" && container.controller) offer(installing);
          });
        });
      })
      .catch(() => {
        /* The app works without a worker: no offline page, no install criteria on some browsers. */
      });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });

  return () => {
    disposed = true;
    container.removeEventListener("controllerchange", onControllerChange);
    document.removeEventListener("visibilitychange", onVisible);
    window.removeEventListener("load", register);
  };
}
