import { pushStatusAction, subscribePushAction, unsubscribePushAction } from "@/app/actions/push";

/**
 * Browser side of push notifications (Settings > Preferences, and sign out). The subscription belongs to the service
 * worker registration (public/sw.js), which is registered in production only, so in development push is never offered.
 */

export type PushSupport = "supported" | "install-first" | "unsupported";

function isIos() {
  const ua = navigator.userAgent;
  // iPadOS reports itself as a Mac; touch support tells them apart.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

/** iPhone and iPad offer push only to the app added to the Home Screen, so there the answer is "install-first". */
export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  const apis = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  if (isIos() && !isStandalone()) return "install-first";
  return apis ? "supported" : "unsupported";
}

/** The active service worker registration, or null if none is running within `waitMs` (development, or blocked). */
async function registration(waitMs = 4000): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

export type PushState = "on" | "off" | "blocked" | "unavailable";

/** Whether this browser receives the signed-in member's notifications. */
export async function readPushState(): Promise<PushState> {
  const reg = await registration();
  if (!reg) return "unavailable";
  if (Notification.permission === "denied") return "blocked";
  const sub = await reg.pushManager.getSubscription();
  if (!sub || Notification.permission !== "granted") return "off";
  const res = await pushStatusAction(sub.endpoint);
  return res.ok && res.data.mine ? "on" : "off";
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

/**
 * Whether the running service worker shows push notifications. An installed app can still run a worker from before push
 * was added while the update waits for the member's Refresh (lib/pwa/register.ts); that worker never answers.
 */
async function workerHandlesPush(reg: ServiceWorkerRegistration, waitMs = 1500): Promise<boolean> {
  const worker = reg.active;
  if (!worker) return false;
  return new Promise<boolean>((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), waitMs);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(Boolean(event.data?.push));
    };
    worker.postMessage({ type: "CAPABILITIES" }, [channel.port2]);
  });
}

/** Must run from a tap or click: browsers only show the permission prompt for a user gesture. */
export async function enablePush(publicKey: string): Promise<{ ok: true } | { ok: false; state?: PushState; error: string }> {
  const reg = await registration();
  if (!reg) return { ok: false, state: "unavailable", error: "Push notifications are not available in this browser." };
  if (!(await workerHandlesPush(reg))) {
    // Fetch the new version now, so the Refresh prompt appears.
    await reg.update().catch(() => undefined);
    return { ok: false, state: "off", error: "A newer version of the app is needed. Refresh when asked, then turn push notifications on." };
  }
  const permission = await Notification.requestPermission();
  if (permission === "denied") return { ok: false, state: "blocked", error: "Notifications are blocked for this site in your browser settings." };
  if (permission !== "granted") return { ok: false, state: "off", error: "Push notifications stay off until you allow them." };

  let sub = await reg.pushManager.getSubscription();
  const key = keyBytes(publicKey);
  // A subscription made with an older server key can no longer be delivered to: replace it.
  const existing = sub?.options.applicationServerKey;
  if (sub && existing && !sameBytes(new Uint8Array(existing), key)) {
    await sub.unsubscribe().catch(() => false);
    sub = null;
  }
  try {
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  } catch {
    return { ok: false, state: "off", error: "This browser could not turn on push notifications. Try again." };
  }
  const res = await subscribePushAction(sub.toJSON());
  if (!res.ok) {
    await sub.unsubscribe().catch(() => false);
    return { ok: false, state: "off", error: res.error };
  }
  return { ok: true };
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Stop push on this browser, from Settings. The server forgets the device first, and a failure throws, so the toggle
 * stays On and the member can try again. Once the server has forgotten it nothing is sent to it, whatever the browser
 * does next.
 */
export async function disablePush(): Promise<void> {
  const reg = await registration(1500);
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  const res = await unsubscribePushAction(sub.endpoint);
  if (!res.ok) throw new Error(res.error);
  await sub.unsubscribe().catch(() => false);
}

/**
 * Before signing out: the next person on this browser must not receive this member's notifications. The browser drops
 * its subscription straight away, alongside the server request, so a slow server cannot leave it in place. Sign
 * out waits at most two seconds for both.
 */
export async function forgetPushOnSignOut(): Promise<void> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
  const work = (async () => {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager?.getSubscription();
    // Both at once: a slow server must not hold back the browser side. Once the browser drops the subscription the
    // push service refuses anything sent to it, and the server deletes the device on its next attempt.
    if (sub) await Promise.allSettled([sub.unsubscribe(), unsubscribePushAction(sub.endpoint)]);
  })().catch(() => undefined);
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2000))]);
}
